#!/usr/bin/env python3
"""Exercise the NEAR projection on recorded receipts, including changed bytes."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DRIVER = os.environ.get("WC_DRIVER", ROOT / "target/debug/rattle-contract")


def audit(path, status):
    result = subprocess.run([DRIVER, "audit", "near-trace", "--evidence", path], capture_output=True)
    if result.returncode != status:
        raise ValueError(f"Expected {status} for {path}. {result.stderr!r}")
    return json.loads(result.stdout)


def main(source):
    steps = audit(source, 0)["findings"]["steps"]
    if steps != json.loads((ROOT / "templates/common/observations.json").read_bytes())["steps"]:
        raise ValueError("Host steps differ from the six-step example")
    peers = json.loads((source / "cut-5.json").read_bytes())["view"]["consumed_peers"]
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / "trace"
        shutil.copytree(source, path)
        for file, field, value, code in [
            ("cut-1.json", ["view", "free"], "10", 4),
            ("cut-2.json", ["view", "pending", 1, "peer"], "foreign.near", 4),
            ("cut-3.json", ["view", "completed", 0, 0], "stranger.near", 4),
            ("cut-5.json", ["view", "consumed"], [], 4),
            ("cut-5.json", ["view", "consumed_peers"], peers[::-1], 4),
            ("cut-5.json", ["view", "consumed_peers"], peers[:1], 4),
            ("cut-6.json", ["view", "free"], "11", 4),
            ("reserve-a-rpc.json", ["result", "receipts_outcome"], [], 5),
            ("reserve-b-rpc.json", ["result", "transaction", "signer_id"], "stranger.near", 5),
        ]:
            doc = json.loads((source / file).read_bytes())
            entry = doc
            for key in field[:-1]:
                entry = entry[key]
            entry[field[-1]] = value
            (path / file).write_text(json.dumps(doc))
            audit(path, code)
            shutil.copyfile(source / file, path / file)
        shutil.copyfile(source / "held-2.borsh", path / "held-1.borsh")
        audit(path, 4)
    print("Verified six host steps and ten rejected changes")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
