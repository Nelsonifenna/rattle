#!/usr/bin/env python3
"""Exercise offline receiver imports before and after a global code change."""
import base64
import hashlib
from pathlib import Path
import sys
from bind import command, read


def require(ok, message):
    if not ok:
        raise ValueError(message)


def verify(snapshots, directory):
    receivers = {}
    for case, module, version in [("global-account", "yield", 1), ("switched", "near-codecs", 2),
                                  ("immutable", "yield", 1)]:
        snap = read(snapshots / f"{case}-result.json")
        run = read(directory / case / "report.json")
        require(run["claim"] == "fork" and run["snapshot"] == snap["snapshot"], "Wrong block")
        require(run["snapshotIndexSha256"] == snap["indexSha256"], "Wrong capture")
        require(not run["deployedEligible"] and not run["historicalEligible"], "Unsupported claim")
        actual = run["execution"]["observed"]
        require(actual["method"] == "revision" and actual["keys"] == 517, "Unexpected view")
        require(actual["stateUnchanged"] and base64.b64decode(actual["resultBase64"]) == str(version).encode(),
                "Changed state or wrong module")
        expected = (snapshots / "wasm" / f"{module}.wasm").read_bytes()
        require(hashlib.sha256(expected).hexdigest() == actual["wasmSha256"], "Different Wasm")
        original = read(snapshots / f"revision-{case}.json")["receipts"][0]
        require(original["receiver"] == actual["receiver"] and original["block"] == run["snapshot"]["block"],
                "Wrong receipt")
        require(original["success"] and actual["resultBase64"] in original["status"], "Different result")
        receivers[case] = actual["receiver"]
    require(receivers["global-account"] == receivers["switched"] != receivers["immutable"], "Receiver alias")
    print("Verified 517 keys per receiver and revisions 1, 2 and 1")


def main(snapshots, directory):
    directory.mkdir()
    project = directory / "project"
    command("init", "--target", "near-wasm-v1", "--out", project)
    command("lock", "--update", "--project", project)
    for case, module, exit_code in [("global-account", "yield", 0), ("switched", "near-codecs", 0),
                                     ("immutable", "yield", 0), ("switched", "yield", 5),
                                     ("empty", "yield", 5)]:
        out = directory / (case if not exit_code else "rejected-" + case)
        snap = read(snapshots / f"{case}-result.json")
        result = command("fork", "--project", project, "--snapshot", snapshots / case,
                         "--index-sha256", snap["indexSha256"], "--method", "revision", "--out", out,
                         "--wasm", snapshots / "wasm" / f"{module}.wasm", expected=exit_code)
        if exit_code:
            require(not out.exists() and "verified NEAR bytes" in result["error"]["message"], "Unsafe fork")
        else:
            require(result["indexSha256"] == hashlib.sha256((out / "index.json").read_bytes()).hexdigest(),
                    "Fork bundle digest differs")
    verify(snapshots, directory)


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
