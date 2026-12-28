#!/usr/bin/env python3
"""Find same-DApp messages observed on different provider threads."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys


def audit(evidence, pin):
    run = subprocess.run([os.environ.get("WC_DRIVER", "rattle-contract"), "audit",
                          "avm-history", "--evidence", evidence, "--index-sha256", pin],
                         capture_output=True, timeout=300)
    if run.returncode:
        raise ValueError(f"History audit failed ({run.returncode}) {run.stderr[-300:].decode(errors='replace')}")
    result = json.loads(run.stdout)
    if result["indexSha256"] != pin or result["exit"] != 0 or result["operation"] != "audit":
        raise ValueError("Unexpected history audit")
    return result


def candidates(report):
    # Use only the audit output. Never reopen unverified files after the audit.
    findings = report["findings"]
    routes = findings["routes"]
    calls = {call["messageId"]: call for call in findings["links"]["calls"]}
    found = []
    same = 0
    for route in routes["cases"]:
        call = calls[route["messageId"]]
        rows = call["evidence"]
        origin, = (r for r in rows if r["location"] in ("same-block", "produced"))
        delivery, = (r for r in rows if r["location"] in ("same-block", "consumed"))
        changed = origin["providerThread"] != delivery["providerThread"]
        if (not call["sameDapp"] or call["deploy"] or not origin["providerThread"]
                or not delivery["providerThread"] or origin["block"] != route["originBlock"]
                or delivery["block"] != route["deliveryBlock"]
                or changed != route["differentProviderThreads"]):
            raise ValueError(f"Inconsistent audit for {route['messageId']}")
        if changed:
            found.append({**route, "source": call["source"], "destination": call["destination"],
                          "origin": origin, "delivery": delivery, "callback": call["callback"],
                          "reserveShells": call["reserveShells"], "value": call["value"]})
        else:
            same += 1
    return {"schema": "wc/avm-partition-candidates/1", "indexSha256": report["indexSha256"],
            "network": report["network"], "genesis": report["genesis"],
            "candidates": found, "sameThread": same, "unpaired": routes["unpaired"],
            "activePartitions": "unknown", "settlement": "unknown", "targetSplit": "unobserved"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--index-sha256", required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(candidates(audit(args.evidence, args.index_sha256)), indent=2))
    except (OSError, KeyError, TypeError, ValueError, subprocess.TimeoutExpired) as error:
        sys.exit(f"partition_candidates: {error}")
