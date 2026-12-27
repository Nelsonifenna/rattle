#!/usr/bin/env python3
"""Replay real captures offline, then mutate copies. Keep original indexes out of the bundle."""
import argparse
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]
DRIVER = os.environ.get("WC_DRIVER", "rattle-contract")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(path, data):
    path.write_text(json.dumps(data, indent=2, sort_keys=True, ensure_ascii=False) + "\n")


def index(root):
    files = []
    for path in sorted(root.rglob("*"), key=lambda p: p.relative_to(root).as_posix()):
        if path.is_file() and path != root / "index.json":
            files.append({"path": path.relative_to(root).as_posix(),
                          "sha256": digest(path), "size": path.stat().st_size})
    return json.dumps({"files": files, "schema": "wc/bundle-index/1"},
                      sort_keys=True, separators=(",", ":")).encode()


def inspect(root, expected):
    require(digest(root / "index.json") == expected, "External digest differs")
    require((root / "index.json").read_bytes() == index(root), "Index or payload differs")


def payload(row):
    return {k: v for k, v in row.items() if k not in ("location", "position")}


def check_pair(report, history, message_id):
    """Find both ends of a known request directly in the SDK queues."""
    links = report["findings"]["links"]
    calls = [c for c in links["calls"] if c["messageId"] == message_id]
    require(len(calls) == 1 and calls[0]["delivery"] == "produced-consumed"
            and links["counts"]["paired"] > 0, "Missing cross-block call")
    rows = [(block["blockId"], index, row)
            for block in history["blockAssertions"]
            for index, row in enumerate(block["queueInternal"])
            if row["messageId"] == message_id]
    require(len(rows) == 2 and rows[0][0] != rows[1][0]
            and {r["location"] for _, _, r in rows} == {"produced", "consumed"},
            "Expected one send and one delivery in different blocks")
    require(payload(rows[0][2]) == payload(rows[1][2]), "Different messages at the two queue positions")
    evidence = calls[0]["evidence"]
    require(len(evidence) == 2, "Missing queue evidence")
    for block, index, row in rows:
        require(any(e["block"] == block and e["queueIndex"] == index
                    and e["location"] == row["location"] and e["position"] == row["position"]
                    for e in evidence), "Wrong queue position")


def check_transfers(report, history, required):
    """Rebuild the SHELL equation with Python integers and the complete SDK queues."""
    def shell(coins):
        return next((int(c["amount"]) for c in coins if c["currencyId"] == 2), None)

    def address(row):
        return row["dappId"] + ":" + row["accountId"]

    def balance(coins):
        return None if coins is None else str(shell(coins) or 0)

    ledger = report["findings"]["ledger"]
    participants = set(history["source"]["receivers"])
    window = history["source"]["source"] == "block-window"
    balances = defaultdict(dict)
    for row in ledger["balances"]:
        group = balances[row["block"]]
        require(row["account"] not in group, "Duplicate account totals")
        group[row["account"]] = row
    checked, transfers = set(), []
    for block in history["blockAssertions"]:
        key = block["blockId"]
        images = {address(r): r["body"] for r in block["accountUpdates"]}
        records, incoming, outgoing = defaultdict(list), defaultdict(dict), defaultdict(dict)
        actors = set()
        for r in block["economicsRecords"]:
            if r["currencyId"] == 2:
                records[address(r)].append(r)
        for index, m in enumerate(block["queueInternal"]):
            if (m["location"] != "produced" and m["sameDapp"] and m["source"] != m["destination"]
                    and not (m["deploy"] or m["vmCredit"] or m["callback"])
                    and (window or participants.intersection((m["source"], m["destination"])))):
                actors.add(m["destination"])
                if m["location"] == "same-block":
                    actors.add(m["source"])
            value = shell(m["value"])
            if value is None:
                continue
            if m["location"] in ("same-block", "consumed"):
                incoming[m["destination"]][index] = value
            if m["location"] in ("same-block", "produced"):
                outgoing[m["source"]][index] = value
        rows = balances.pop(key, {})
        require(rows.keys() == actors, "Balance coverage differs from the SDK queues")
        for who, row in rows.items():
            images_for_account = images.get(who) or {}
            before, after = [balance(images_for_account.get(k)) for k in ("previousBalances", "nextBalances")]
            require((row["before"], row["after"]) == (before, after), "Account images differ")
            received, sent = sum(incoming[who].values()), sum(outgoing[who].values())
            expected = {"incoming": str(received), "outgoing": str(sent),
                        "incomingQueue": list(incoming[who]), "outgoingQueue": list(outgoing[who])}
            if before is not None and after is not None and (incoming[who] or outgoing[who]):
                require(row.get("transfers") == expected, "SHELL value or queue position differs")
            else:
                require("transfers" not in row, "Invented SHELL transfer")
            debit, credit, burn = [sum(int(r[k]) for r in records[who])
                                   for k in ("debitAmount", "creditAmount", "burnAmount")]
            require(row["records"] == [r["ordinal"] for r in records[who]]
                    and [int(row[k]) for k in ("debit", "credit", "burn")]
                    == [debit, credit, burn], "Account totals differ from the SDK")
            if row["netChecked"]:
                require(records[who] and before is not None and after is not None, "Missing balance evidence")
                require(int(after) - int(before) == credit - debit + received - sent, "SHELL balance differs")
                checked.add((key, who))
        for m in block["queueInternal"]:
            if (m["messageId"] in required and m["location"] == "same-block"
                    and m["sameDapp"] and m["source"] != m["destination"]
                    and not (m["deploy"] or m["vmCredit"] or m["callback"]) and shell(m["value"])
                    and all((key, m[k]) in checked for k in ("source", "destination"))):
                pair = {"block": key, "messageId": m["messageId"], "position": m["position"]}
                if pair in ledger["paired"]:
                    transfers.append(m["messageId"])
    require(not balances and len(checked) == ledger["counts"]["checkedBalances"], "Wrong checked balance count")
    local = {c["messageId"] for c in report["findings"]["links"]["calls"] if c["delivery"] == "same-block"}
    for mid in required:
        require(mid in local and transfers.count(mid) == 1, "Expected a unique SHELL transfer with both balances checked")


def check_block_order(report, history):
    """Look for a path back to each sender using queue edges and checked parents."""
    receivers = set(history["source"]["receivers"])
    window = history["source"]["source"] == "block-window"
    rows = {}
    for block in history["blockAssertions"]:
        for index, row in enumerate(block["queueInternal"]):
            rows.setdefault(row["messageId"], []).append((block["blockId"], index, row))
    graph, pairs = {}, {}
    if history["source"].get("exportRoutes"):
        for block in history["blockAssertions"]:
            graph.setdefault(block["parentId"], set()).add(block["blockId"])
    for mid, entries in rows.items():
        ends = {row["location"]: (block, row) for block, _, row in entries}
        if len(entries) != 2 or ends.keys() != {"produced", "consumed"}:
            continue
        start, sent = ends["produced"]
        end, received = ends["consumed"]
        if start != end and payload(sent) == payload(received):
            graph.setdefault(start, set()).add(end)
            if window or receivers.intersection((sent["source"], sent["destination"])):
                pairs[mid] = (start, end)

    def reachable(block):
        seen, pending = set(), [block]
        while pending:
            node = pending.pop()
            if node not in seen:
                seen.add(node)
                pending.extend(graph.get(node, ()))
        return seen

    back = {end: reachable(end) for end in {end for _, end in pairs.values()}}
    cycles = {mid for mid, (start, end) in pairs.items() if start in back[end]}
    links = report["findings"]["links"]
    gaps = [g for g in links["gaps"] if g["code"] == "BLOCK_ORDER_CYCLE"]
    require(len(gaps) == len(cycles) and {g["messageId"] for g in gaps} == cycles,
            "Block order conflicts differ from the queues")
    for gap in gaps:
        expected = [(block, index, row["location"], row["position"])
                    for block, index, row in rows[gap["messageId"]]]
        observed = [(e["block"], e["queueIndex"], e["location"], e["position"]) for e in gap["evidence"]]
        require(observed == expected, "Block order conflict points to the wrong queue entries")
    require(links["counts"]["paired"] == sum(call["delivery"] == "produced-consumed" for call in links["calls"])
            and links["counts"]["callbacks"] == sum(call["callback"] is not None for call in links["calls"]),
            "Delivery totals differ from the reported links")
    for call in links["calls"]:
        if call["messageId"] in cycles:
            require(call["delivery"] == "ambiguous" and call["callback"] is None,
                    "Cyclic request counted as delivered")
        elif call["messageId"] in pairs:
            require(call["delivery"] == "produced-consumed", "Missing cross-block delivery")
        if call["callback"]:
            require(call["callback"]["messageId"] not in cycles, "Cyclic callback accepted")


def check_reply_blocks(report, history):
    """Verify delivered callbacks against the SDK queues, including requests with no recorded send."""
    deliveries, replies = {}, {}
    for block in history["blockAssertions"]:
        for row in block["queueInternal"]:
            if row["location"] in ("consumed", "same-block"):
                deliveries.setdefault(row["messageId"], []).append(block["blockId"])
            if row["location"] in ("produced", "same-block") and row["callback"]:
                key = (row["callback"]["cause"], row["messageId"])
                replies.setdefault(key, []).append(block["blockId"])
    for call in report["findings"]["links"]["calls"]:
        reply = call["callback"]
        if reply and reply["bothDelivered"]:
            received = deliveries.get(call["messageId"], [])
            require(len(received) == 1 and replies.get((call["messageId"], reply["messageId"])) == received,
                    "No matching reply sent by the block that consumed the request")


def invoke(status, *args, env=None, code=None):
    run = subprocess.run([DRIVER, *args], env=env, capture_output=True, timeout=180)
    report = json.loads(run.stdout)
    require(run.returncode == report["exit"] == status, (args, status, run.returncode, report.get("error")))
    require("pass" not in report, "History claimed a pass")
    if code:
        require(report["error"]["code"] == code, (code, report["error"]))
    return report


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--index-sha256", required=True)
    parser.add_argument("--peer", nargs=2, action="append", default=[])
    parser.add_argument("--base", nargs=2, action="append", default=[])
    parser.add_argument("--system-minters", type=Path)
    parser.add_argument("--require-paired-call", action="append", default=[], metavar="MESSAGE_ID")
    parser.add_argument("--require-shell-transfer", action="append", default=[], metavar="MESSAGE_ID")
    parser.add_argument("--require-callback", action="append", default=[])
    parser.add_argument("--expect-callback", nargs=3, action="append", default=[],
                        metavar=("MESSAGE_ID", "STATUS", "BODY_SHA256"))
    parser.add_argument("--project", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir()
    baseline = args.out / "baseline"
    command = ["history", "--snapshot", args.snapshot, "--index-sha256", args.index_sha256]
    command.extend(["--project", args.project] if args.project else ["--target", "acki-avm-v2"])
    for path, sha in args.peer:
        command.extend(["--peer", path, sha])
    for path, sha in args.base:
        command.extend(["--base", path, sha])
    if args.system_minters:
        command.extend(["--system-minters", args.system_minters])
    for request in args.require_callback:
        command.extend(["--require-callback", request])

    schema = read(ROOT / "schemas/avm-history.json")
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema)

    def verify(path, status, *options, expectations=None):
        chosen = args.expect_callback if expectations is None else expectations
        expected = [item for row in chosen for item in ("--expect-callback", *row)]
        result = invoke(status, *command, *expected, *options, "--out", path)
        sha = result["indexSha256"]
        inspect(path, sha)
        request = read(path / "request.json")
        validator.validate(request)
        desired = [{"messageId": mid, "remoteStatus": int(code), "bodySha256": body} for mid, code, body in chosen]
        require(request["expectCallback"] == result["expectCallback"] == desired, "Callback selection changed")
        for group, hashes in [
            ("captures", [args.index_sha256] + [h for _, h in args.peer]),
            ("bases", [h for _, h in args.base]),
        ]:
            require(request[group] == hashes, "Changed input list")
            for number, item in enumerate(hashes):
                inspect(path / group / f"{number:03}", item)
        saved = read(path / "report.json")
        require(result == dict(saved, indexSha256=sha), "Result differs from bundle")
        require(saved["historySha256"] == digest(path / "history.json"), "SDK digest differs")
        replay = invoke(status, "audit", "avm-history", "--evidence", path, "--index-sha256", sha)
        require(replay == dict(result, operation="audit"), "Offline replay differs")
        for record in [result, saved, replay]:
            validator.validate(record)
        write(args.out / f"{path.name}.json", result)
        return result

    report = verify(baseline, 0)
    history = read(baseline / "history.json")
    check_block_order(report, history)
    check_reply_blocks(report, history)
    check_transfers(report, history, args.require_shell_transfer)
    for message_id in args.require_paired_call:
        check_pair(report, history, message_id)
    require(report["matchedCallbackPrefix"] == len(args.expect_callback), "Unmatched expected callback")
    if args.expect_callback:
        # Compare against an independently supplied expectation. Change one field at a time.
        ordinal = len(args.expect_callback) - 1
        mid, code, body = args.expect_callback[ordinal]
        for field, alternate, original in (
            ("remoteStatus", [mid, str(int(code) ^ 1), body], int(code)),
            ("bodySha256", [mid, code, f"{int(body, 16) ^ 1:064x}"], body),
        ):
            mismatch = verify(args.out / field, 4, "--require-settlement",
                              expectations=[*args.expect_callback[:ordinal], alternate])
            first = mismatch["firstMismatch"]
            require(first["expectation"] == mismatch["matchedCallbackPrefix"] == ordinal
                    and first["messageId"] == mid and first["observed"] == original
                    and first["expected"] != original and first["path"].endswith("/" + field)
                    and mismatch["gaps"], "Lost callback difference")
            observed = mismatch
            for step in first["path"][1:].split("/"):
                observed = observed[int(step) if isinstance(observed, list) else step]
            require(observed == original, "Mismatch pointer differs")
            require(not validator.is_valid(dict(mismatch, exit=5)), "Schema hid a mismatch")
        alternate = [["0" * 64, code, body]]
        absent = verify(args.out / "absent", 5, expectations=alternate)
        require(absent["firstMismatch"] is None and absent["matchedCallbackPrefix"] == 0,
                "Missing delivery became a contradiction")
    audit = ["audit", "avm-history", "--evidence", baseline, "--index-sha256", report["indexSha256"]]
    settlement = verify(args.out / "settlement", 5, "--require-settlement")
    require(any(g["code"] == "PER_CALL_METER_UNAVAILABLE" for g in settlement["gaps"]), "Missing meter gap")
    missing = verify(args.out / "missing", 5, "--require-callback", "0" * 64)
    require(any(g["code"] == "REQUIRED_CALLBACK_UNOBSERVED" for g in missing["gaps"]), "Missing callback gap")

    env = os.environ.copy()
    env.pop("WC_AVM_HISTORY_RUNNER")
    invoke(5, *audit, env=env, code="HISTORY_TOOL_MISSING")
    env = dict(os.environ, WC_AVM_HISTORY_RUNNER_SHA256="0" * 64)
    invoke(5, *audit, env=env, code="HISTORY_TOOL_MISMATCH")
    invoke(5, *audit[:-1], "0" * 64, code="INDEX_DIGEST_MISMATCH")
    unexpected = args.out / "unexpected"
    for bad in (["0" * 64, "01", "0" * 64], ["0" * 64, "0", "xyz"]):
        invoke(2, *command, "--expect-callback", *bad, "--out", unexpected, code="INVALID_SELECTION")
    invoke(2, *command, "--peer", args.snapshot, args.index_sha256, "--out", unexpected,
           code="INVALID_SELECTION")
    # A fresh index can authenticate the wrong input. Check membership again with the SDK.
    with tempfile.TemporaryDirectory(dir=args.out) as temp:
        capture = Path(temp) / "changed"
        shutil.copytree(baseline / "captures/000", capture)
        item = read(capture / "snapshot.json")["events"]["blocks"][0]
        path = capture / item["response"]
        response = read(path)
        leaves = response["data"]["blockchain"]["block"]["block_merkle_tree_leaves"]
        leaves[9] = f"{int(leaves[9], 16) ^ 1:064x}"
        write(path, response)
        (capture / "index.json").write_bytes(index(capture))
        invoke(5, "history", "--target", "acki-avm-v2", "--snapshot", capture,
               "--index-sha256", digest(capture / "index.json"), "--out", unexpected,
               code="HISTORY_WORKER_FAILED")
    # Change both the recorded request and its projection. The peer must stay out of scope.
    with tempfile.TemporaryDirectory(dir=args.out) as temp:
        peer = Path(temp) / "peer"
        shutil.copytree(baseline / "captures/000", peer)
        for name in ("request.json", "snapshot.json"):
            record = read(peer / name)
            record["genesis"] = "other" if record["genesis"] != "other" else "changed"
            write(peer / name, record)
        (peer / "index.json").write_bytes(index(peer))
        invoke(2, "history", "--target", "acki-avm-v2", "--snapshot", args.snapshot,
               "--index-sha256", args.index_sha256, "--peer", peer, digest(peer / "index.json"),
               "--out", unexpected, code="INVALID_SELECTION")
    if args.project:
        with tempfile.TemporaryDirectory(dir=args.out) as temp:
            project = Path(temp) / "stale"
            project.mkdir()
            shutil.copyfile(args.project / "rattle-contract.json", project / "rattle-contract.json")
            alternate = command.copy()
            alternate[alternate.index("--project") + 1] = project
            invoke(2, *alternate, "--out", unexpected, code="LOCK_MISSING")
    require(not unexpected.exists(), "A refused request created a bundle")

    # Use canonical indexes after each change. Outer integrity alone cannot detect these forgeries.
    controls = ["claim", "sdk", "nested", "extra", "reader"]
    if any("transfers" in r for r in report["findings"]["ledger"]["balances"]):
        controls.append("transfer")
    for name in controls:
        with tempfile.TemporaryDirectory(dir=args.out) as temp:
            path = Path(temp) / name
            shutil.copytree(baseline, path)
            saved = read(path / "report.json")
            expected = "INVALID_INPUT"
            if name == "claim":
                saved["finality"] = "verified"
                require(not validator.is_valid(saved), "Schema accepted finality")
                write(path / "report.json", saved)
                expected = "HISTORY_REPLAY_MISMATCH"
            elif name == "sdk":
                sdk = read(path / "history.json")
                sdk["blockAssertions"][0]["leaf9"] = "00" * 32
                write(path / "history.json", sdk)
                saved["historySha256"] = digest(path / "history.json")
                write(path / "report.json", saved)
                expected = "HISTORY_REPLAY_MISMATCH"
            elif name == "transfer":
                flow = next(r["transfers"] for r in saved["findings"]["ledger"]["balances"] if "transfers" in r)
                direction = "incoming" if flow["incomingQueue"] else "outgoing"
                flow[direction] = str(int(flow[direction]) ^ 1)
                validator.validate(saved)
                write(path / "report.json", saved)
                expected = "HISTORY_REPLAY_MISMATCH"
            elif name == "nested":
                capture = path / "captures/000"
                (capture / "snapshot.json").write_text("{}")
                (capture / "index.json").write_bytes(index(capture))
            elif name == "extra":
                (path / "extra").write_text("extra")
            else:
                request = read(path / "request.json")
                request["parser"]["runnerSha256"] = "0" * 64
                write(path / "request.json", request)
                expected = "HISTORY_TOOL_MISMATCH"
            (path / "index.json").write_bytes(index(path))
            invoke(5, "audit", "avm-history", "--evidence", path, "--index-sha256",
                   digest(path / "index.json"), code=expected)
    inspect(baseline, report["indexSha256"])
    print(json.dumps({"indexSha256": report["indexSha256"], "coverage": report["coverage"],
                      "links": report["findings"]["links"]["counts"],
                      "ledger": report["findings"]["ledger"]["counts"]}))


if __name__ == "__main__":
    main()
