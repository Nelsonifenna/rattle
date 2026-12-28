#!/usr/bin/env python3
"""Check six cross-DApp payments against public blocks. Send no messages."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

from avm_payments import digest, history_args, run
from avm_probe import require, shells
from probe_limits import CODE, SELECTION, STATUS, REFUNDS, RESERVES
from probe_window import collect_blocks, derive, read


def expectations(plan):
    empty = hashlib.sha256(b"").hexdigest()
    calls = []
    for row, reserve, status, refund in zip(plan["calls"], RESERVES, STATUS, REFUNDS, strict=True):
        require(row["reserve"] == reserve and row["peer"] == "remote", "Unexpected reserve or peer")
        calls.append({"source": plan["addresses"]["sender"], "destination": plan["addresses"]["remote"],
                      "messageId": row["messageId"], "method": "1", "bodySha256": empty,
                      "value": shells(5), "reserveShells": str(reserve),
                      "callback": {"method": "2", "remoteStatus": status, "bodySha256": empty,
                                   "reserveShells": "1", "value": shells(refund) if refund else []}})
    return {"schema": "wc/avm-payments/1", "network": plan["network"],
            "genesis": plan["genesis"], "calls": calls}


def history(args, out, name):
    bundle = out / name
    result = run([*args, "--out", bundle], out / f"{name}.json", (0, 5))
    # A cross-DApp-only window has no local route for the split model.
    require(result["gaps"] == ([{"code": "NO_REPLAYABLE_ROUTE"}] if result["exit"] else []),
            f"Missing evidence in {name}")
    pin = digest(bundle / "index.json")
    replay = run(["audit", "avm-history", "--evidence", bundle, "--index-sha256", pin],
                 out / f"{name}-audit.json", result["exit"])
    require(replay == dict(result, operation="audit"), "Offline audit differs")
    return result


def verify_receiver(plan, report, history_path, trial=None):
    """Check the actual receiver update in the block consuming each request."""
    blocks = {b["blockId"]: b for b in read(history_path)["blockAssertions"]}
    findings = report["findings"]
    previous = None
    frozen = None
    for i, (row, status) in enumerate(zip(findings["payments"]["checked"], STATUS, strict=True), 1):
        call = findings["links"]["calls"][row["call"]]
        address = plan["addresses"]["remote"]
        require(call["messageId"] == row["messageId"] and row["result"] == "matched",
                f"Wrong payment at {i}")
        at, = (r for r in call["evidence"] if r["location"] == "consumed")
        block = blocks[at["block"]]
        incoming = [m["messageId"] for m in block["incoming"] if m["destination"] == address]
        require(incoming == [row["messageId"]], f"Busy receiver at {i}")
        changes = [r for r in block["accountUpdates"] if r["dappId"] + ":" + r["accountId"] == address]
        if i == 6:
            require(not changes, "Frozen rejection modified the receiver")
        else:
            change, = changes
            require(change["operation"] == ("Freeze" if i == 5 else "Set"), f"Wrong operation at {i}")
            if i == 5:
                frozen = at["block"]
            if previous is not None:
                require(change["body"]["oldHash"] == previous, f"Disconnected receiver at {i}")
            previous = change["body"]["newHash"]
        if trial:
            sender, peer = read(trial / f"limit-{i}-reads.json")
            data = bytes.fromhex(sender["data"])
            require(data[32] == i and int.from_bytes(data[36:40], "little") == status,
                    f"Unexpected callback at {i}")
            require(bytes.fromhex(peer["data"])[33] == int(i > 1)
                    and peer["state"] == ("frozen" if i >= 5 else "active")
                    and peer["account_hash"] == previous, f"Unexpected receiver state at {i}")
            if i == 6:
                require(peer == read(trial / "limit-5-reads.json")[1], "Frozen read changed")
    return frozen


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--trial", type=Path)
    source.add_argument("--plan", type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    plan = read(args.trial / "trial.json" if args.trial else args.plan)
    if args.trial:
        plan["start"] = read(args.trial / "limit-1.json")["nonce"] // 1000 - 5
        plan["before"] = read(args.trial / "limit-6-reads.json")[0]["storage_last_paid"] + 1
    require(plan["schema"] == "wc/avm-limits/1" and plan["network"] == "shellnet"
            and plan["genesis"] == "shellnet-avm-" + "22" * 32 and len(plan["calls"]) == 6, "Expected a complete Shellnet limits trial")
    require(plan["codeHash"] == CODE and plan["selectedCodeId"] == SELECTION,
            "Expected the published limits fixture")
    out = args.out
    out.mkdir(parents=True)
    inputs = collect_blocks(out, plan, plan["start"], plan["before"])
    minters = Path(os.environ["SDK_SOURCE"]) / "host/verification-tests/fixtures/shellnet/system-minters.txt"
    base = history_args(inputs, minters)
    history(base, out, "window")
    plan["actors"] = {key: {"address": value} for key, value in plan["addresses"].items()}
    public = derive(plan, out / "window", [path for path, _ in inputs])
    if args.plan:
        require(plan == public, "Published request IDs or delivery times differ")
    del public["actors"]
    (out / "plan.json").write_text(json.dumps(public, indent=2) + "\n")
    expected = out / "payments.json"
    expected.write_text(json.dumps(expectations(public), indent=2) + "\n")
    result = history([*base, "--expect-payments", expected], out, "checked")
    require(result["findings"]["payments"]["matchedPrefix"] == 6, "Missing payments")
    frozen = verify_receiver(public, result, out / "checked/history.json", args.trial)
    print(json.dumps({"historyExit": result["exit"], "indexSha256": result["indexSha256"],
                      "payments": 6, "freezeBlock": frozen, "settlement": result["settlement"]}))
    return result["exit"]


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, KeyError, TypeError, ValueError, subprocess.TimeoutExpired) as error:
        sys.exit(f"limits_window: {error}")
