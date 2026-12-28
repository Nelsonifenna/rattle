#!/usr/bin/env python3
"""Compare payment expectations to AVM queues and account changes. Replay each result."""
import argparse
import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


DRIVER = os.environ.get("WC_DRIVER", "rattle-contract")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(command, path, expected=0):
    result = subprocess.run([DRIVER, *map(str, command)], capture_output=True, timeout=300)
    path.write_bytes(result.stdout)
    allowed = expected if isinstance(expected, tuple) else (expected,)
    require(result.returncode in allowed,
            f"{path} returned {result.returncode}, expected {expected}. {result.stderr[-300:].decode(errors='replace')}")
    report = json.loads(result.stdout)
    if isinstance(expected, tuple):
        require(report["exit"] == result.returncode, "Driver exit differs from report")
    return report


def capture(path, plan, endpoint, before, count):
    require(0 < before < 2**32 and 1 <= count <= 256, "Expected a u32 timestamp and 1 to 256 blocks")
    info = run(["capture", "--target", "acki-avm-v2", "--network", plan["network"],
                "--genesis", plan["genesis"], "--endpoint", endpoint, "--block-count", count,
                "--before", before, "--out", path], path.with_suffix(".json"))
    return path, info["indexSha256"]


def history_args(captures, minters):
    require(1 <= len(captures) <= 16, "Expected 1 to 16 captures")
    args = ["history", "--target", "acki-avm-v2", "--routes", "--system-minters", minters]
    for i, (path, sha) in enumerate(captures):
        require(digest(path / "index.json") == sha, f"Unexpected capture index at {path}")
        args += ["--peer", path, sha] if i else ["--snapshot", path, "--index-sha256", sha]
    return args


def other(n):
    return str(int(n) ^ 1)


def controls(data):
    """Change one input per case. Check paths in the independent observation."""
    calls = data["calls"]
    for i in sorted({min(1, len(calls) - 1), len(calls) - 1}):
        changed = copy.deepcopy(data)
        value = changed["calls"][i]["value"]
        if value:
            value[0]["amount"] = other(value[0]["amount"])
        else:
            value.append({"currencyId": 2, "amount": "1"})
        yield f"value-{i}", changed, i, "value"
    i = len(calls) - 1
    changed = copy.deepcopy(data)
    changed["calls"][i]["reserveShells"] = other(calls[i]["reserveShells"])
    yield "reserve", changed, i, "reserveShells"
    for i, call in enumerate(calls):
        if call["callback"] is not None:
            changed = copy.deepcopy(data)
            changed["calls"][i]["callback"]["remoteStatus"] ^= 1
            yield "callback", changed, i, "callback/remoteStatus"
            break
    for i, call in enumerate(calls):
        if "changes" in call:
            changed = copy.deepcopy(data)
            coins = changed["calls"][i]["changes"]["receiver"]["nextBalances"]
            if coins:
                coins[0]["amount"] = other(coins[0]["amount"])
            else:
                coins.append({"currencyId": 2, "amount": "1"})
            yield "balance", changed, i, "changes/receiver/nextBalances"
            break


def exercise(out, request, captures, minters):
    raw = request.read_bytes()
    data = json.loads(raw)
    ids = [row["messageId"] for row in data["calls"]]
    require(ids and len(ids) == len(set(ids)), "Expected distinct payment IDs")
    base = history_args(captures, minters)
    summary = []

    def case(name, code, payload, *flags):
        folder = out / name
        folder.mkdir()
        bundle = folder / "bundle"
        expect = folder / "payments.json"
        expect.write_bytes(payload)
        report = run([*base, "--expect-payments", expect, *flags, "--out", bundle],
                     folder / "history-result.json", code)
        sha = digest(bundle / "index.json")
        require(report == dict(json.loads((bundle / "report.json").read_bytes()), indexSha256=sha),
                f"{name} saved a different report")
        replay = run(["audit", "avm-history", "--evidence", bundle, "--index-sha256", sha],
                     folder / "audit-result.json", code)
        require(replay == dict(report, operation="audit") and report["exit"] == code,
                f"{name} returned a different audit")
        payments = report["findings"]["payments"]
        require(payments["expectationsSha256"] == digest(expect)
                and [r["messageId"] for r in payments["checked"]] == ids,
                f"{name} changed the selected payments")
        require(report["settlement"] == "unknown" and not report["historicalEligible"],
                f"{name} promoted a provider observation")
        summary.append({"case": name, "exit": code, "indexSha256": sha})
        return report["firstMismatch"], payments

    for name, code, flags in [("match", 0, ()), ("require-settlement", 5, ("--require-settlement",))]:
        diff, observed = case(name, code, raw, *flags)
        require(diff is None and observed["matchedPrefix"] == len(ids), f"{name} incomplete payments")
        for actual, expected in zip(observed["checked"], data["calls"], strict=True):
            require(actual["result"] == "matched" and expected.get("changes") == actual.get("changes"),
                    f"{name} missing account changes")
    for name, changed, i, field in controls(data):
        diff, found = case(name, 4, json.dumps(changed).encode())
        path = (f"payments/checked/{i}" if field.startswith("changes/")
                else f"links/calls/{observed['checked'][i]['call']}")
        require(diff and diff["kind"] == "payment" and diff["messageId"] == ids[i]
                and diff["path"] == f"/findings/{path}/{field}" and diff["expectation"] == i
                and found["matchedPrefix"] == i and found["checked"][i]["result"] == "different",
                f"{name} missed the first payment difference")
    return {"network": data["network"], "genesis": data["genesis"], "cases": summary}


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    p.add_argument("--expect", type=Path, required=True)
    p.add_argument("--system-minters", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    source = p.add_mutually_exclusive_group(required=True)
    source.add_argument("--snapshot", type=Path)
    source.add_argument("--endpoint")
    p.add_argument("--index-sha256")
    p.add_argument("--peer", nargs=2, action="append", metavar=("PATH", "INDEX_SHA256"), default=[])
    p.add_argument("--before", type=int)
    p.add_argument("--block-count", type=int)
    p.add_argument("--window", nargs=2, type=int, action="append", metavar=("BEFORE", "COUNT"), default=[])
    args = p.parse_args()
    if args.snapshot:
        if not args.index_sha256 or args.before is not None or args.block_count is not None or args.window:
            p.error("--snapshot requires --index-sha256 and does not take live capture options")
        inputs = [(args.snapshot, args.index_sha256), *((Path(d), h) for d, h in args.peer)]
        args.out.mkdir(parents=True)
    else:
        if args.index_sha256 or args.peer or args.before is None or args.block_count is None:
            p.error("--endpoint uses --before, --block-count and optional --window")
        require(len(args.window) < 16, "At most 15 additional windows")
        plan = json.loads(args.expect.read_bytes())
        windows = [(args.before, args.block_count), *args.window]
        args.out.mkdir(parents=True)
        inputs = [capture(args.out / f"capture-{i}", plan, args.endpoint, before, n)
                  for i, (before, n) in enumerate(windows)]
    print(json.dumps(exercise(args.out, args.expect, inputs, args.system_minters)))


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, TypeError, ValueError, subprocess.TimeoutExpired) as error:
        sys.exit(f"avm_payments: {error}")
