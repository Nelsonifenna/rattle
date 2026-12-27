"""Reconstruct AVM event links from the saved pages and SDK queues."""
from collections import defaultdict
import json
from pathlib import Path
import shutil
import tempfile

from avm_history import digest, index, inspect, invoke, read, require, write


def event_blocks(root):
    for cap in sorted((root / "events").glob("*")):
        for item in read(cap / "snapshot.json")["events"]["blocks"]:
            yield cap / item["response"], item["id"]


def reindex_events(root, request):
    for number, cap in enumerate(sorted((root / "events").glob("*"))):
        (cap / "index.json").write_bytes(index(cap))
        request["eventSources"][number] = digest(cap / "index.json")


def check_sources(root, history, sources):
    observed = {}
    for page in sorted((root / "captures").glob("*/rpc/*.response.json")):
        for edge in read(page)["data"]["blockchain"]["blocks"]["edges"]:
            node = edge["node"]
            observed[node["block_id"]] = node
    for path, block_id in event_blocks(root):
        block = read(path)["data"]["blockchain"]["block"]
        require(block_id in observed and all(block[k] == observed[block_id][k] for k in (
            "block_id", "seq_no", "thread_id", "data", "block_merkle_tree_leaves")),
            "An event source changed the window")

    events = {}
    for number, sha in enumerate(sources):
        cap = root / "events" / f"{number:03}"
        inspect(cap, sha)
        snapshot = read(cap / "snapshot.json")
        require(snapshot["anchor"] == "latest-only", "Account observation lost its scope")
        for record in snapshot["events"]["records"]:
            key = (record["block"], snapshot["receiver"], record["transaction"], record["sequence"])
            require(events.setdefault(key, record) == record, "Conflicting event rows")
    require(len(events) == len(history["checked"]), "Wrong indexed event count")
    for row in history["checked"]:
        key = (row["block"], ":".join(row["source"]), row["eventTxHash"], row["seq"])
        event = events.pop(key)
        require(row["messageMatched"] and row["event"] == event["name"] and row["lt"] == event["lt"],
                "Event input or payload differs")
    require(not events, "Missing SDK event")


def check_links(root, report, history):
    facts = report["findings"]
    request = read(root / "request.json")
    links = facts["eventLinks"]
    require(request["eventSources"] == links["sources"] ==
            [r["indexSha256"] for r in history["source"]["eventSources"]], "Event sources differ")
    check_sources(root, history, links["sources"])
    seen = defaultdict(list)
    for i, event in enumerate(history["checked"]):
        seen[event["block"], ":".join(event["source"]), event["eventTxHash"]].append(i)
    by_input = {}
    for i, row in enumerate(links["inputs"]):
        key = (row["block"], row["account"], row["inputId"])
        require(row["checkedEvents"] == seen.pop(key), "Wrong event group")
        by_input[key] = i
    require(not seen, "Missing message input")

    deliveries, execution_inputs = {}, defaultdict(list)
    for block in history["blockAssertions"]:
        for item in block["queueInternal"]:
            if item["location"] == "same-block":
                execution_inputs[block["blockId"], item["position"]["consumer"]].append(item)
            if item["location"] != "produced":
                deliveries[item["messageId"]] = (block["blockId"], item)
    balances = {(b["block"], b["account"]): i for i, b in enumerate(facts["ledger"]["balances"])}
    calls = {row["messageId"]: row for row in facts["links"]["calls"]}
    expected = []
    for case in facts["routes"]["cases"]:
        mid = case["messageId"]
        origin = case["originBlock"]
        dest, msg = deliveries[mid]
        sender, recipient = msg["source"], msg["destination"]
        producer = callback = None
        if msg["location"] == "same-block":
            candidates = execution_inputs[origin, msg["position"]["producer"]]
            if len(candidates) == 1 and candidates[0]["destination"] == sender:
                producer = by_input.get((origin, sender, candidates[0]["messageId"]))
        receiver = by_input.get((dest, recipient, mid))
        reply = calls[mid]["callback"]
        if reply and reply["bothDelivered"]:
            block, response = deliveries[reply["messageId"]]
            require(response["callback"]["cause"] == mid and response["destination"] == sender,
                    "Callback identity differs")
            callback = by_input.get((block, sender, reply["messageId"]))
        if any(value is not None for value in (producer, receiver, callback)):
            expected.append(dict(messageId=mid, producer=producer, receiver=receiver, callback=callback,
                                 senderBalance=balances.get((origin, sender)),
                                 receiverBalance=balances.get((dest, recipient))))
    require(links["calls"] == expected and expected, "Delivery links differ")
    used = {c[role] for c in expected for role in ("producer", "receiver", "callback") if c[role] is not None}
    unique = {n for i in used for n in links["inputs"][i]["checkedEvents"]}
    require(links["counts"] == dict(linkedCalls=len(expected), linkedEvents=len(unique),
                                    linkedInputs=len(used)), "Event coverage differs")
    require(links["required"] == request.get("requireEventLink", []) and
            set(links["required"]) <= {row["messageId"] for row in expected}, "Required link missing")


def challenge_links(root, tmp):
    for name in ("execution", "balance", "thread", "topic", "network"):
        with tempfile.TemporaryDirectory(dir=tmp) as path:
            copy = shutil.copytree(root, Path(path) / "history")
            request = read(copy / "request.json")
            status, code = 5, "HISTORY_REPLAY_MISMATCH"
            if name in ("execution", "balance"):
                report = read(copy / "report.json")
                links = report["findings"]["eventLinks"]
                call = links["calls"][0]
                if name == "execution":
                    role = next(k for k in ("producer", "receiver", "callback") if call[k] is not None)
                    call[role] = (call[role] + 1) % max(2, len(links["inputs"]))
                else:
                    call["receiverBalance"] = 0 if call["receiverBalance"] != 0 else None
                write(copy / "report.json", report)
            elif name == "thread":
                # Keep every event copy equal. Only the window will disagree.
                for file, _ in event_blocks(copy):
                    data = read(file)
                    b = data["data"]["blockchain"]["block"]
                    b["thread_id"] = f'{int(b["thread_id"], 16) ^ 1:068x}'
                    file.write_text(json.dumps(data, separators=(",", ":")))
                code = "INVALID_INPUT"
            elif name == "topic":
                # Reindex a well-framed change that only the SDK can reject.
                for cap in (copy / "events").iterdir():
                    pages = read(cap / "snapshot.json")["events"]["pages"]
                    for n in range(1, pages + 1):
                        page = cap / "rpc" / f"{n:03}.response.json"
                        data = read(page)
                        for edge in data["data"]["blockchain"]["avm_events"]["edges"]:
                            edge["node"]["topics"].append("00" * 32)
                        page.write_text(json.dumps(data, separators=(",", ":")))
                code = "HISTORY_WORKER_FAILED"
            else:
                for cap in (copy / "events").iterdir():
                    for file in ("request.json", "snapshot.json"):
                        obj = read(cap / file)
                        obj["genesis"] = "other" if obj["genesis"] != "other" else "changed"
                        write(cap / file, obj)
                status, code = 2, "INVALID_SELECTION"
            reindex_events(copy, request)
            write(copy / "request.json", request)
            (copy / "index.json").write_bytes(index(copy))
            issue = invoke(status, "audit", "avm-history", "--evidence", copy, "--index-sha256",
                           digest(copy / "index.json"), code=code)
            if name == "thread":
                require(issue["error"]["message"].endswith("at thread_id"), "Wrong block difference")
