#!/usr/bin/env python3
"""Validate WC acceptance matrix IDs and that cited test evidence is tracked."""
import argparse
import json
import os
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--require-complete", action="store_true", help="Exit 5 for open matrix entries")
    args = parser.parse_args()
    matrix = json.loads(MATRIX.read_text())
    rows = matrix.get("rows", [])
    ids = [row.get("id") for row in rows]
    if ids != EXPECTED:
        return fail(f"matrix IDs/order differ; expected 36, found {len(ids)}")
    projected = os.environ.get("RATTLE_TRACKED_FILES")
    tracked = (set(json.loads(projected)) if projected is not None else
               set(subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0")))
    errors = []
    pending = []
    spec_ref = matrix.get("spec", "")
    spec_path, sep, selector = spec_ref.partition("#")
    if not sep or spec_path not in tracked or not (ROOT / spec_path).is_file():
        errors.append(f"matrix specification is not a tracked file: {spec_ref}")
    elif selector:
        text = (ROOT / spec_path).read_text(errors="replace")
        anchors = set(re.findall(r'<a\s+name=["\']([^"\']+)["\']', text, re.IGNORECASE))
        anchors.update(re.sub(r"[^a-z0-9 _-]", "", heading.lower()).strip().replace(" ", "-")
                       for heading in re.findall(r"^#{1,6}\s+(.+?)\s*#*\s*$", text, re.MULTILINE))
        if selector not in anchors:
            errors.append(f"matrix specification anchor missing: {spec_ref}")
    for row in rows:
        gate = row.get("gate_status")
        if gate != "verified":
            pending.append(row["id"])
        if not row.get("scope") or not row.get("requirement"):
            errors.append(f"{row['id']} needs a requirement and a scope")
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
    print(f"Checked evidence links for {len(rows)} gates. No host checks ran")
    if pending:
        print("Open gates", ", ".join(pending))
        if args.require_complete:
            return 5
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
