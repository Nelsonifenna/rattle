"""Check SDK block evidence against the staged capture and raw economics bytes."""
import json
from pathlib import Path
import re
import sys


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(value):
    require(re.fullmatch("[0-9a-f]{64}", value), "Expected a 32-byte identifier")
    return bytes.fromhex(value)


def amount(value):
    require(re.fullmatch("0|[1-9][0-9]{0,38}", value), "Expected a decimal amount")
    return int(value).to_bytes(16, "little")


def economics(block):
    rows = block["economicsRecords"]
    wire = bytearray(len(rows).to_bytes(4, "little") if rows else b"")
    previous = None
    for ordinal, row in enumerate(rows):
        address = digest(row["dappId"]) + digest(row["accountId"])
        key = address, row["currencyId"], row["reason"]
        require(previous is None or previous < key, "Unordered economics keys")
        previous = key
        require(row["ordinal"] == ordinal and 1 <= row["reason"] <= 16, "Invalid economics record")
        wire += address + row["currencyId"].to_bytes(4, "little")
        for name in ("debitAmount", "creditAmount", "burnAmount"):
            wire += amount(row[name])
        wire += row["reason"].to_bytes(2, "little") + bytes(2)
    require(wire.hex() == block["economicsHex"], "Economics section differs")


def position(row):
    """Keep delivery order separate from the producer's destination slot."""
    at = row["position"]
    location = row["location"]

    def ordinal(key, bits=32):
        value = at[key]
        require(type(value) is int and 0 <= value < 2**bits, "Invalid queue ordinal")
        return value

    if location == "consumed":
        require(set(at) == {"queueSeq"}, "Missing account queue position")
        seq = at["queueSeq"]
        require(re.fullmatch("0|[1-9][0-9]{0,19}", seq) and int(seq) < 2**64, "Invalid queue sequence")
        return location, (row["destination"], seq)
    if location == "same-block":
        require(set(at) == {"producer", "output", "consumer"}, "Missing local position")
        require(ordinal("producer") < ordinal("consumer"), "Invalid execution order")
        ordinal("output")
        return location, row["messageId"]
    require(location == "produced", "Unknown queue")
    require(set(at) == {"sourceThread", "sourceBlockId", "destinationSlot", "index"},
            "Missing bundle position")
    require(re.fullmatch("[0-9a-f]{68}", at["sourceThread"]), "Invalid bundle thread")
    digest(at["sourceBlockId"])
    return location, (ordinal("destinationSlot", 16), ordinal("index"))


def messages(block, actors):
    require(re.fullmatch("[0-9a-f]{68}", block["providerThread"]), "Invalid provider thread")
    seen = set()
    for row in block["internalMessages"]:
        digest(row["messageId"])
        key = position(row)
        require(key not in seen, "Duplicate queue position")
        seen.add(key)
        src, dst = row["source"], row["destination"]
        require(src in actors or dst in actors, "Unrelated internal message")
        for address in (src, dst):
            require(re.fullmatch("[0-9a-f]{64}:[0-9a-f]{64}", address), "Invalid account")
        require(row["sameDapp"] is (src[:64] == dst[:64]), "Wrong DApp relation")
        amount(row["reserveShells"])
        last = -1
        for coin in row["value"]:
            require(last < coin["currencyId"] < 2**32, "Unordered currencies")
            last = coin["currencyId"]
            amount(coin["amount"])
        if row["callback"] is not None:
            digest(row["callback"]["cause"])
            require(re.fullmatch("[0-9a-f]{64}:[0-9a-f]{64}", row["callback"]["account"]),
                    "Invalid callback account")


def check_bases(source, previous):
    seen = set()
    for base in source.get("baseImages", []):
        require(base["anchor"] == "latest-only", "Unsupported base anchor")
        for field in ("indexSha256", "initBlock", "selectedCode"):
            digest(base[field])
        dapp, account = base["receiver"].split(":")
        key = digest(dapp), digest(account), digest(base["accountHash"])
        require(key not in seen, "Duplicate base image")
        seen.add(key)
        require(previous.get(key) is not None, "No update starts from this address and old account hash")
        require(previous[key] == base["balances"], "Base balances differ")


def check(report, source, staged):
    require(report["historicalEligible"] is False and report["settlement"] == "unknown"
            and report["finality"] == report["anchor"] == report["attestation"] == "unverified",
            "Unsupported history claim")
    require(report["inclusion"] == "relative-to-supplied-block-id"
            and report["networkConfig"] == "hash-from-block-part" and report["chainOrder"] == "provider"
            and report["state"] == "unknown", "Unsupported block trust")
    sdk = digest(report["sdkConfigHash"])
    events = report["checked"]
    expected = [(e["block_id"], e["src_dapp_id"], e["src_account"], e["tx_hash"],
                 e["lt"], e["seq"], e["event_name"]) for e in source]
    actual = [(e["block"], *e["source"], e["eventTxHash"], e["lt"], e["seq"], e["event"])
              for e in events]
    require(expected and sorted(actual) == sorted(expected), "Events differ from the staged capture")
    blocks = report["blockAssertions"]
    by_id = {b["blockId"]: b for b in blocks}
    require(len(by_id) == len(blocks) and set(by_id) == {e["block"] for e in events},
            "Missing or duplicate block")
    require(report["missingMessageLinks"] == sum(e["messageMatched"] is False for e in events),
            "Wrong message coverage")
    for event in events:
        block = by_id[event["block"]]
        require(event["leaf9"] == block["leaf9"] and event["routingView"] == block["routingViewId"]
                and event["configHash"] == block["configHash"], "Block commitment, view or config differs")
    if report["source"]["source"] == "SDK Shellnet fixtures":
        init, = (e for e in events if e["event"] == "avm.account.init")
        block = by_id[init["block"]]
        require(block["queueInternal"] == [] and block["incoming"] == [{
            "kind": "external", "location": "consumed", "position": {"queueSeq": "1"},
            "messageId": init["eventTxHash"], "destination": ":".join(init["source"]),
        }], "SDK external delivery differs")
        wallet, = (e for e in events if e["event"] == "wallet.callback")
        request, reply = by_id[wallet["block"]]["internalMessages"]
        require(request["location"] == reply["location"] == "same-block"
                and request["position"]["consumer"] == reply["position"]["producer"]
                and reply["messageId"] == wallet["eventTxHash"]
                and reply["callback"]["cause"] == request["messageId"]
                and reply["method"] == request["handler"]
                and reply["callback"]["status"] == 0, "SDK wallet callback differs")
    images, previous = {}, {}
    for block in blocks:
        for name in ("blockId", "leaf9", "routingViewId"):
            digest(block[name])
        matches = digest(block["configHash"]) == sdk
        require(block["matchesSdkConfig"] is matches, "Wrong SDK config comparison")
        path = staged / f'block-{block["blockId"]}.json'
        raw = json.loads(path.read_bytes())["data"]["blockchain"]["block"]
        require(raw["block_id"] == block["blockId"] and raw["thread_id"] == block["providerThread"]
                and raw["block_merkle_tree_leaves"][9] == block["leaf9"], "Block differs from capture")
        for name in ("previousStateRoots", "nextStateRoots"):
            for root in ("accountStateRoot", "codeRegistryRoot", "internalEventRingRoot"):
                digest(block[name][root])
        economics(block)
        messages(block, {":".join(e["source"]) for e in events if e["block"] == block["blockId"]})
        for update in block["accountUpdates"]:
            body = update["body"]
            if body is None:
                continue
            for field, balances in (("oldHash", "previousBalances"), ("newHash", "nextBalances")):
                key = digest(update["dappId"]), digest(update["accountId"]), digest(body[field])
                entries = body[balances]
                require(images.setdefault(key, entries) == entries, "Conflicting account images")
                if field == "oldHash":
                    previous[key] = entries
                if entries is not None:
                    last = -1
                    for entry in entries:
                        require(last < entry["currencyId"] < 2**32, "Unordered balance keys")
                        last = entry["currencyId"]
                        amount(entry["amount"])
            if body["encoding"] == "FullImage":
                require(body["nextBalances"] is not None, "Missing full image")
    check_bases(report["source"], previous)


def sdk_controls(report):
    """Mutate the SDK blocks only after the unchanged corpus passes."""
    init, = (e for e in report["checked"] if e["event"] == "avm.account.init")
    external, = (b for b in report["blockAssertions"] if b["blockId"] == init["block"])
    event, = (e for e in report["checked"] if e["event"] == "wallet.callback")
    block, = (b for b in report["blockAssertions"] if b["blockId"] == event["block"])
    request, reply = block["internalMessages"]
    return (
        (external, "incoming", [], "SDK external delivery differs"),
        (external["incoming"][0], "destination", ":".join(["00" * 32] * 2), "SDK external delivery differs"),
        (report, "inclusion", "finalized", "Unsupported block trust"),
        (report, "networkConfig", "verified", "Unsupported block trust"),
        (event, "configHash", "00" * 32, "Block commitment, view or config differs"),
        (block, "matchesSdkConfig", not block["matchesSdkConfig"], "Wrong SDK config comparison"),
        (block, "providerThread", "ff" * 34, "Block differs from capture"),
        (request["position"], "producer", request["position"]["consumer"], "Invalid execution order"),
        (reply["position"], "producer", request["position"]["producer"], "SDK wallet callback differs"),
    )


def base_controls(source):
    bases = source["baseImages"]
    first = bases[0]
    return (
        (first, "anchor", "finalized", "Unsupported base anchor"),
        (source, "baseImages", bases + [first], "Duplicate base image"),
        (first, "accountHash", "00" * 32, "No update starts from this address and old account hash"),
        (first, "balances", None, "Base balances differ"),
    )


def reject_changes(report, source, staged, changes):
    for obj, field, changed, expected in changes:
        original = obj[field]
        obj[field] = changed
        try:
            check(report, source, staged)
        except ValueError as error:
            if str(error) != expected:
                raise
        else:
            raise ValueError(f"Accepted changed {field}")
        finally:
            obj[field] = original


if __name__ == "__main__":
    events = Path(sys.argv[2])
    report = json.loads(Path(sys.argv[1]).read_bytes())
    source = json.loads(events.read_bytes())
    check(report, source, events.parent)
    if report["source"]["source"] == "SDK Shellnet fixtures":
        reject_changes(report, source, events.parent, sdk_controls(report))
    if report["source"].get("baseImages"):
        reject_changes(report, source, events.parent, base_controls(report["source"]))
