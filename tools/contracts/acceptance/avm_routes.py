#!/usr/bin/env python3
"""Check an offline route replay against the SDK queues and challenge the audit."""
import argparse
from collections import defaultdict
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import shutil
import tempfile

from jsonschema import Draft202012Validator

from avm_event_links import challenge_links, check_links, event_blocks, reindex_events
from avm_history import (ROOT, check_block_order, check_reply_blocks, check_transfers,
                         digest, index, inspect, invoke, read, require, write)


def check_cases(report, history, journal):
    routes = report["findings"]["routes"]
    calls = {c["messageId"]: c for c in report["findings"]["links"]["calls"]}
    blocks = {b["blockId"]: b for b in history["blockAssertions"]}
    parents = [(blocks[b["parentId"]], b) for b in blocks.values() if b["parentId"] in blocks]
    rows = defaultdict(list)
    for block in blocks.values():
        for row in block["queueInternal"]:
            rows[row["messageId"]].append((block, row))

    counts = routes["counts"]
    require(counts["blocks"] == len(blocks) and counts["parentLinks"] == len(parents)
            and counts["matchingStateRoots"] == sum(a["nextStateRoots"] == b["previousStateRoots"]
                                                    for a, b in parents), "Wrong parent coverage")
    require(counts["queueRecords"] == sum(map(len, rows.values())), "Queue coverage differs")
    eligible = {mid for mid, c in calls.items() if not c["deploy"] and c["source"] != c["destination"]
                and c["source"][:64] == c["destination"][:64]}
    delivered = {mid for mid in eligible if calls[mid]["delivery"] in {"same-block", "produced-consumed"}}
    require([c["messageId"] for c in routes["cases"]] == sorted(delivered), "Expected all delivered calls once")
    require([c["messageId"] for c in routes["unpaired"]] == sorted(eligible - delivered), "Wrong gaps")
    total = local = different = 0
    for case, replay in zip(routes["cases"], journal["calls"], strict=True):
        mid = case["messageId"]
        call = calls[mid]
        matches = {r["location"]: (b, r) for b, r in rows[mid]}
        require(len(matches) == len(rows[mid]), "Repeated occurrence")
        if call["delivery"] == "same-block":
            require(matches.keys() == {"same-block"}, "Missing local delivery")
            origin, row = matches["same-block"]
            destination = origin
            local += 1
        else:
            require(matches.keys() == {"produced", "consumed"}, "Missing queue pair")
            origin, row = matches["produced"]
            destination, consumed = matches["consumed"]
            require(row["wireHex"] == consumed["wireHex"], "Delivery changed the message")
        crosses = origin["providerThread"] != destination["providerThread"]
        different += int(crosses)
        require(not (row["callback"] or row["deploy"] or row["vmCredit"])
                and case["originBlock"] == origin["blockId"] and case["deliveryBlock"] == destination["blockId"]
                and case["differentProviderThreads"] == crosses, "Wrong route endpoints")
        wire = bytes.fromhex(row["wireHex"])
        require(row["wireHex"] == case["wireHex"]
                and hashlib.sha256(wire).hexdigest() == replay["wireSha256"] == case["wireSha256"]
                and wire[48:112].hex() == row["source"].replace(":", "")
                and wire[112:176].hex() == row["destination"].replace(":", "")
                and hashlib.sha256(wire[len(wire) - row["bodyBytes"]:]).hexdigest() == row["bodySha256"],
                "Wire projection differs")
        for field in ("messageId", "source", "destination", "method", "value", "handler",
                      "reserveShells", "bodyBytes", "bodySha256"):
            require(replay[field] == call[field] == row[field], f"Different {field} in replay")
        reserve = int(row["reserveShells"])
        total += reserve
        cap = 1_031_871_955
        require(int(replay["local"]["fuelBudget"]) == cap and replay["local"]["localFree"]
                and int(replay["split"]["fuelBudget"]) == min(cap, 1_000_000 * reserve)
                and not replay["split"]["localFree"], "Budget or route differs")
    require(total == int(routes["reserveShells"]) and counts["differentProviderThreads"] == different
            and counts["sameBlock"] == local and counts["paired"] == len(delivered) - local
            and counts["replayable"] == len(delivered) and counts["unpaired"] == len(eligible - delivered),
            "Wrong route totals")


def block_copies(root):
    """Prefer a shared block even when the overlap starts on a later page."""
    copies = defaultdict(list)
    for page in sorted((root / "captures").glob("*/rpc/*.response.json")):
        edges = read(page)["data"]["blockchain"]["blocks"]["edges"]
        for pos, edge in enumerate(edges):
            copies[edge["node"]["block_id"]].append((page.relative_to(root), pos))
    return max(copies.values(), key=len)


def change_block(root, copies, name):
    request = read(root / "request.json")
    leaves = {}
    for page, pos in copies:
        response = root / page
        cap = response.parents[1]
        doc = read(response)
        edge = doc["data"]["blockchain"]["blocks"]["edges"][pos]
        if name == "cursor":
            cursor = edge["cursor"]
            edge["cursor"] = cursor[:-1] + f"{int(cursor[-1], 16) ^ 1:x}"
        else:
            field, offset = ("block_merkle_tree_leaves", 9) if name == "leaf" else ("proof_block_refs", 0)
            words = edge["node"][field]
            words[offset] = f"{int(words[offset], 16) ^ 1:064x}"
            if name == "leaf":
                leaves[edge["node"]["block_id"]] = words[offset]
        # Keep the page compact so the mutation fits the original input budget.
        response.write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False))
        (cap / "index.json").write_bytes(index(cap))
        request["captures"][int(cap.name)] = digest(cap / "index.json")
    if leaves and "eventSources" in request:
        # All copies must agree before the SDK gets to check the commitment.
        for path, block_id in event_blocks(root):
            if block_id in leaves:
                data = read(path)
                data["data"]["blockchain"]["block"]["block_merkle_tree_leaves"][9] = leaves[block_id]
                path.write_text(json.dumps(data, separators=(",", ":")))
        reindex_events(root, request)
    write(root / "request.json", request)


def challenge(root, expected, journal, window, tmp):
    def audit(path, status, code):
        invoke(status, "audit", "avm-history", "--evidence", root, "--index-sha256", expected,
               "--route-journal", path, code=code)

    for name in ("message", "budget", "rule", "coverage", "claim"):
        changed = deepcopy(journal)
        first = changed["calls"][0]
        if name == "message":
            first["wireSha256"] = "0" * 64
        elif name == "budget":
            first["split"]["fuelBudget"] = str(int(first["split"]["fuelBudget"]) + 1)
        elif name == "rule":
            first["split"]["view"]["rules"].reverse()
        elif name == "coverage":
            changed["calls"].pop()
        else:
            changed["canonical"] = True
        path = tmp / f"{name}.json"
        write(path, changed)
        if name in {"coverage", "claim"}:
            audit(path, 5, "INVALID_INPUT")
        else:
            audit(path, 4, "ROUTE_MISMATCH")

    changes = {"wire": []}
    if window:
        copies = block_copies(root)
        # Staging compares copies before the SDK checks the parent and leaf.
        changes.update(cursor=copies[:1], parent=copies, leaf=copies)
        if len(copies) > 1:
            changes["conflict"] = copies[:1]
    for name, locations in changes.items():
        changed = tmp / f"changed-{name}"
        shutil.copytree(root, changed)
        code = "HISTORY_REPLAY_MISMATCH"
        if name == "wire":
            report = read(changed / "report.json")
            report["findings"]["routes"]["cases"][0]["wireHex"] += "00"
            write(changed / "report.json", report)
        else:
            change_block(changed, locations, name)
            code = "HISTORY_WORKER_FAILED" if name in {"parent", "leaf"} else "INVALID_INPUT"
        (changed / "index.json").write_bytes(index(changed))
        result = invoke(5, "audit", "avm-history", "--evidence", changed, "--index-sha256",
                        digest(changed / "index.json"), code=code)
        if name == "conflict":
            require(result["error"]["message"] == "Conflicting observations of the same block",
                    "Expected the two observations to disagree at staging")


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("history", type=Path)
    parser.add_argument("index_sha256")
    parser.add_argument("journal", type=Path)
    args = parser.parse_args()
    root = args.history
    audit = ("audit", "avm-history", "--evidence", root, "--index-sha256", args.index_sha256)
    report = invoke(0, *audit)
    checked = invoke(0, *audit, "--route-journal", args.journal)
    inspect(root, args.index_sha256)
    validator = Draft202012Validator(read(ROOT / "schemas/avm-history.json"))
    for doc in (read(root / "request.json"), read(root / "report.json"), report, checked):
        validator.validate(doc)
    require(checked["journalSha256"] == digest(args.journal)
            and checked["counts"] == report["findings"]["routes"]["counts"], "Different journal")
    history = read(root / "history.json")
    journal = read(args.journal)
    check_block_order(report, history)
    check_reply_blocks(report, history)
    check_transfers(report, history, [])
    check_cases(report, history, journal)
    with tempfile.TemporaryDirectory() as tmp:
        if "eventSources" in read(root / "request.json"):
            check_links(root, report, history)
            challenge_links(root, Path(tmp))
        challenge(root, args.index_sha256, journal, history["source"]["source"] == "block-window", Path(tmp))
    inspect(root, args.index_sha256)
    summary = {"indexSha256": args.index_sha256, "counts": checked["counts"],
               "ledger": report["findings"]["ledger"]["counts"]}
    if "eventLinks" in report["findings"]:
        summary["events"] = report["coverage"]["events"]
        summary["eventLinks"] = report["findings"]["eventLinks"]["counts"]
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
