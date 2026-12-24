#!/usr/bin/env python3
"""Validate WC acceptance matrix IDs and that cited test evidence is tracked."""
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
MATRIX = Path(__file__).with_name("matrix.json")
EXPECTED = [f"C{i:02}" for i in range(1, 13)] + [f"A{i:02}" for i in range(1, 13)] + [f"N{i:02}" for i in range(1, 13)]


def fail(message):
    print(f"FAIL: {message}", file=sys.stderr)
    return 1


def main():
    matrix = json.loads(MATRIX.read_text())
    rows = matrix.get("rows", [])
    ids = [row.get("id") for row in rows]
    if ids != EXPECTED:
        return fail(f"matrix IDs/order differ; expected 36, found {len(ids)}")
    tracked = set(subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0"))
    errors = []
    for row in rows:
        gate = row.get("gate_status", "blocked")
        if gate not in {"blocked", "partial", "verified"}:
            errors.append(f"{row['id']}: invalid gate_status {gate!r}")
        evidence = row.get("evidence", [])
        if gate != "blocked" and not evidence:
            errors.append(f"{row['id']}: {gate} without evidence")
        for ref in evidence:
            path, sep, selector = ref.partition("#")
            if not sep or path not in tracked or not (ROOT / path).is_file():
                errors.append(f"{row['id']}: evidence path is not a tracked file: {ref}")
                continue
            content = (ROOT / path).read_text(errors="replace")
            if selector and selector not in content:
                errors.append(f"{row['id']}: evidence selector missing: {ref}")
    if errors:
        return fail("\n".join(errors))
    print(f"OK: {len(rows)} IDs; evidence paths tracked; non-blocked rows have references")
    print("NOTE: evidence links are inventory references, not proof that future gates passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
