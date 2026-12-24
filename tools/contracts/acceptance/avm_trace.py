#!/usr/bin/env python3
"""Check the real AVM trace and reject one independent mutation per copy."""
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
    result = subprocess.run([DRIVER, "audit", "avm-trace", "--evidence", path], capture_output=True)
    if result.returncode != status:
        raise ValueError(f"Expected {status} for {path}. {result.stderr!r}")
    return json.loads(result.stdout)


def frame(path, row, field, offset):
    lines = path.read_text().splitlines()
    fields = dict(entry.split("=", 1) for entry in lines[row].split("\t"))
    data = bytearray.fromhex(fields[field])
    data[offset] ^= 1
    fields[field] = data.hex()
    lines[row] = "\t".join(f"{key}={value}" for key, value in fields.items())
    path.write_text("\n".join(lines) + "\n")


def main(source):
    findings = audit(source, 0)["findings"]
    if findings["steps"] != json.loads((ROOT / "templates/common/observations.json").read_bytes())["steps"]:
        raise ValueError("Host steps differ from the six-step example")
    if len(findings["receipts"]) != 19 or len(findings["meter"]) != 13:
        raise ValueError("Unexpected history or guest call count")
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / "trace"
        shutil.copytree(source, path)
        for file, field, value in [
            ("journal-3.json", ["receipts", 8, "charged_shells"], "0"),
            ("journal-4.json", ["queue", "message_count"], 1),
            ("cut-1.json", ["raw_state"], "00"),
            ("q-3.json", ["selected_code_id"], "00" * 32),
            ("replay.json", ["registry_root"], "00" * 32),
            ("duplicate.json", ["state_committed"], False),
        ]:
            doc = json.loads((source / file).read_bytes())
            entry = doc
            for key in field[:-1]:
                entry = entry[key]
            entry[field[-1]] = value
            (path / file).write_text(json.dumps(doc))
            audit(path, 4)
            shutil.copyfile(source / file, path / file)
        for name, row, field, offset in [
            ("reserve-a", 0, "output", 17 + 168),  # first write
            ("reserve-b", 0, "output", 17 + 304 + 12),  # outbound peer
            ("reserve-b", 2, "input", -8 - 13 - 100),  # callback cause
            ("stale", 1, "output", 4),  # rejected handler
            ("resolve", 1, "input", 60),  # internal sender
            ("repeat", 1, "output", 17 + 168),  # second reimbursement
        ]:
            file = name + ".tsv"
            frame(path / file, row, field, offset)
            audit(path, 4)
            shutil.copyfile(source / file, path / file)
        (path / "resolve.tsv").write_text((path / "resolve.tsv").read_text().splitlines()[0] + "\n")
        audit(path, 5)
    print("Verified six host steps and thirteen rejected changes")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
