#!/usr/bin/env python3
"""Collect public probe blocks and check a submitted trial. This phase only reads Shellnet."""
import argparse
import copy
import json
import os
from pathlib import Path
import subprocess
import sys

from avm_payments import capture, exercise, history_args, run
from avm_probe import payments, require

BM = "https://shellnet.ackinacki.org"


def read(path):
    return json.loads(path.read_bytes())


def block_times(snapshots):
    times = {}
    for folder in snapshots:
        for path in sorted((folder / "rpc").glob("*.response.json")):
            for edge in read(path)["data"]["blockchain"]["blocks"]["edges"]:
                node = edge["node"]
                key, stamp = node["block_id"], node["gen_utime"]
                require(type(stamp) is int and times.setdefault(key, stamp) == stamp,
                        f"Conflicting generation times for {key}")
    require(times, "No captured block times")
    return times


def derive(plan, history, snapshots):
    """Use only the request ID and block times from the validated history and raw RPC."""
    doc = copy.deepcopy(plan)
    blocks = read(history / "history.json")["blockAssertions"]
    times = block_times(snapshots)
    sender = doc["actors"]["sender"]["address"]

    def delivery(key, address, kind):
        found = [block for block in blocks for m in block["incoming"]
                 if m["messageId"] == key and m["kind"] == kind and m["destination"] == address]
        require(len(found) == 1, f"Expected one delivery of {key}")
        return found[0]

    def emitted(block, source, destination, cause=None):
        keys = [m["messageId"] for m in block["queueInternal"]
                if m["source"] == source and m["destination"] == destination
                and m["location"] in ("produced", "same-block") and not m["deploy"]
                and not m["vmCredit"] and (m["callback"] or {}).get("cause") == cause]
        require(len(keys) == 1, f"Expected one emission in {block['blockId']}")
        return keys[0]

    for call in doc["calls"]:
        target = doc["actors"][call["peer"]]["address"]
        origin = delivery(call["originId"], sender, "external")
        request = emitted(origin, sender, target)
        receive = delivery(request, target, "internal")
        callback = delivery(emitted(receive, target, sender, request), sender, "internal")
        call.update(messageId=request, times=[times[b["blockId"]] for b in (origin, receive, callback)])
    return doc


def collect(trial, out, plan):
    # Overlap the last second of each page. Several blocks can share it.
    start = read(trial / "mint-sender.json")["nonce"] // 1000 - 5
    before = max(r["storage_last_paid"] for r in read(trial / "pay-remote-4-reads.json")) + 1
    return collect_blocks(out, plan, start, before)


def collect_blocks(out, plan, start, before):
    inputs = []
    for i in range(16):
        path = out / f"capture-{i}"
        inputs.append(capture(path, plan, BM, before, 256))
        oldest = min(block_times([path]).values())
        if oldest <= start:
            return inputs
        require(oldest + 1 < before, "Block pagination made no progress")
        before = oldest + 1
    raise ValueError("Trial exceeds the 16-capture limit")


def compare_reads(trial, plan, predicted):
    # Latest provider reads cross-check endpoint values. They are separate
    # observations, never a proof of a shared block or intermediate balance.
    prior = read(trial / "initial.json")
    for call, expected in zip(plan["calls"], predicted["calls"], strict=True):
        peer = call["peer"]
        fresh = read(trial / f"pay-{peer}-{call['mode']}-reads.json")
        changes = expected["changes"]
        for role, row, phase in zip(("sender", peer), fresh, ("sender", "receiver"), strict=True):
            first = changes[phase]
            last = (changes["callback"] or first) if role == "sender" else first
            for account, image, key, balances in [(prior[role], first, "oldHash", "previousBalances"),
                                                   (row, last, "newHash", "nextBalances")]:
                require(account["code_hash"] == plan["codeHash"]
                        and account["account_hash"] == image[key]
                        and account["balances"] == {"2": image[balances][0]["amount"]},
                        f"{role} read differs for {expected['messageId']}")
            prior[role] = row


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--trial", required=True, type=Path)
    parser.add_argument("--wasm", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    minters = Path(os.environ["SDK_SOURCE"]) / "host/verification-tests/fixtures/shellnet/system-minters.txt"
    trial = read(args.trial / "trial.json")
    require(trial["schema"] in ("wc/avm-probe/1", "wc/avm-probe/2") and trial["network"] == "shellnet"
            and len(trial["calls"]) == 8, "Expected a complete Shellnet trial")
    out = args.out
    out.mkdir(parents=True)
    inputs = collect(args.trial, out, trial)
    history = out / "window"
    run([*history_args(inputs, minters), "--out", history], out / "window.json")
    plan = derive(trial, history, [path for path, _ in inputs])
    (out / "plan.json").write_text(json.dumps(plan, indent=2) + "\n")
    predicted = payments(plan, args.wasm.read_bytes())
    request = out / "payments.json"
    request.write_text(json.dumps(predicted, indent=2) + "\n")
    summary = exercise(out, request, inputs, minters)
    compare_reads(args.trial, plan, predicted)
    print(json.dumps(summary))


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, TypeError, ValueError, subprocess.TimeoutExpired) as error:
        sys.exit(f"probe_window: {error}")
