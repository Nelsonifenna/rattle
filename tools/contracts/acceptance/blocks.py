"""Cross-check SDK output against the raw economics section for each block."""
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


def messages(block, actors):
    require(re.fullmatch("[0-9a-f]{68}", block["providerThread"]), "Invalid provider thread")
    for row in block["internalMessages"]:
        digest(row["messageId"])
        require(row["location"] in {"consumed", "same-block", "produced"}, "Unknown queue")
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


def check(report, source):
    require(report["historicalEligible"] is False and report["settlement"] == "unknown"
            and report["finality"] == report["anchor"] == report["attestation"] == "unverified",
            "Unsupported history claim")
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
        require(event["leaf9"] == block["leaf9"] and event["routingView"] == block["routingViewId"],
                "Block commitment or routing view differs")
    if report["source"]["source"] == "SDK Shellnet fixtures":
        wallet, = (e for e in events if e["event"] == "wallet.callback")
        request, reply = by_id[wallet["block"]]["internalMessages"]
        require(request["location"] == reply["location"] == "same-block"
                and reply["messageId"] == wallet["eventTxHash"]
                and reply["callback"]["cause"] == request["messageId"]
                and reply["method"] == request["handler"]
                and reply["callback"]["status"] == 0, "SDK wallet callback differs")
    images = {}
    for block in blocks:
        for name in ("blockId", "leaf9", "routingViewId"):
            digest(block[name])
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
                if entries is not None:
                    last = -1
                    for entry in entries:
                        require(last < entry["currencyId"] < 2**32, "Unordered balance keys")
                        last = entry["currencyId"]
                        amount(entry["amount"])
            if body["encoding"] == "FullImage":
                require(body["nextBalances"] is not None, "Missing full image")


if __name__ == "__main__":
    check(json.loads(Path(sys.argv[1]).read_bytes()), json.loads(Path(sys.argv[2]).read_bytes()))
