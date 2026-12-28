#!/usr/bin/env python3
"""Replay the SDK probe on the local router and optionally check audited Shellnet observations."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from avm_probe import payments, require, schedule
from partition_candidates import audit, candidates
from probe_stand import check, frame, read, trace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "adapters/acki/stand"))
from check import check_execution, check_images


def capture(root, cases):
    journal = read(root, "initial-journal")
    meta = {a["address"]: a for a in journal["accounts"]}
    actors = {}
    for name in ("sender", "local", "remote"):
        snap = read(root, "prior-" + name)
        row = meta[snap["address"]]
        actors[snap["address"].replace(":", "")] = dict(
            balances={k: int(v) for k, v in snap["balances"].items()}, state=snap["raw_state"],
            transaction_lt=row["transaction_lt"], last_paid=row["storage_last_paid"])
    return dict(time=1800000000, height=journal["height"], last_nonce=2,
                lt=max(a["transaction_lt"] for a in meta.values()), accounts=actors,
                selection=read(root, "prior-sender")["selected_code_id"],
                external=[frame(trace(root, c["case"])[0])[2].hex() for c in cases])


def compare(root, stand, plan, history=None):
    sdk = check(root, boundaries=plan["schema"] == "wc/avm-probe/2")
    cases = sdk["cases"]
    wasm = root / "contract.wasm"
    expected = payments(plan, wasm.read_bytes())
    raw = json.dumps(expected, indent=2) + "\n"
    if history is not None:
        observed = history["findings"]["payments"]
        require(observed["expectationsSha256"] == hashlib.sha256(raw.encode()).hexdigest()
                and observed["matchedPrefix"] == len(cases)
                and all(c["result"] == "matched" for c in observed["checked"]),
                "Audited observations differ from the selected public trial")
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / "case.json"
        path.write_text(json.dumps(capture(root, cases)))
        result = subprocess.check_output([stand, wasm, path, "probe"], timeout=90)
        model = json.loads(result)
    require(model["canonical"] is False and model["mode"] == "probe", "Unexpected model scope")
    verified = []
    for i, (case, call, want, args) in enumerate(zip(
            cases, model["calls"], expected["calls"], schedule(plan["schema"]), strict=True)):
        name = case["case"]
        peer, _, reserve = args
        journal = read(root, name + "-journal")
        memory = json.loads(
            (root / f"{name}-memory.jsonl").read_bytes())["runs"]
        check_execution(trace(root, name), memory, call["guests"], journal["receipts"][-3:], name)
        check_images(call, journal, [read(root, name + suffix) for suffix in ("-sender", "-peer")], name)
        settled = call["settlement"]
        refund = want["callback"]["value"]
        returned = int(refund[0]["amount"]) if refund else 0
        beneficiary = settled["sender" if settled["status"] else "receiver"]
        require(settled["beneficiary"] == beneficiary and settled["charged"] == int(peer == "remote")
                and settled["unused"] == reserve - int(peer == "remote")
                and settled["free"] == (peer == "local") and settled["reserve"] == reserve
                and settled["status"] == case["paymentStatus"] == want["callback"]["remoteStatus"]
                and settled["callback_status"] == case["handlerStatus"]
                and settled["returned"] == ({"2": returned} if returned else {})
                and int(case["refundShells"]) == returned,
                f"{name}: settlement differs")
        if history is not None:
            row = observed["checked"][i]
            require(row["messageId"] == want["messageId"] and row["changes"] == want["changes"],
                    f"{name}: observed account change differs")
        verified.append({"case": name, "reserve": reserve, "remoteStatus": settled["status"],
                         "refund": returned, "sdkHandlerStatus": case["handlerStatus"],
                         "sdkReceiverFuel": call["guests"][1]["fuel_used"]})
    return {"schema": "wc/avm-probe-comparison/1", "cases": verified, "guestExecutions": 3 * len(cases),
            "provider": candidates(history) if history is not None else None,
            "networkHandlerStatus": "unknown", "networkFuel": "unknown", "targetSplit": "unobserved"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--sdk-run", type=Path, required=True)
    parser.add_argument("--stand", type=Path, required=True)
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--evidence", type=Path)
    parser.add_argument("--index-sha256")
    args = parser.parse_args()
    if bool(args.evidence) != bool(args.index_sha256):
        parser.error("Pass --evidence and --index-sha256 together")
    try:
        history = audit(args.evidence, args.index_sha256) if args.evidence else None
        print(json.dumps(compare(args.sdk_run, args.stand, json.loads(args.plan.read_bytes()), history), indent=2))
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"probe_compare: {error}")
