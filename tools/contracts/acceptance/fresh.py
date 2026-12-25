#!/usr/bin/env python3
"""C01. Independently check a strict run, a repeat and reindexed substitutions."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def read(path):
    return json.loads(path.read_bytes())


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inspect(path, index):
    manifest = path / "index.json"
    require(sha(manifest) == index, "Index differs from the external digest")
    entries = read(manifest)["files"]
    actual = sorted(p.relative_to(path).as_posix() for p in path.rglob("*")
                    if p.is_file() and p != manifest)
    require(actual == [e["path"] for e in entries], "Missing or extra files")
    for e in entries:
        item = path / e["path"]
        require(item.stat().st_size == e["size"] and sha(item) == e["sha256"], e["path"])
    report = read(path / "report.json")
    require(report["pass"] and report["exit"] == 0 and not report["diagnostics"], "Open obligation")
    require(report["runtimeAdmission"] == "executed" and report["coverage"] == "complete", "No execution")
    require(report["claim"] == "local" and report["implementationEquivalence"] == "not-proved", "Claim")
    require(report["sourceBinding"] == "exact-bytes" and report["codeBinding"] == "local-only", "Identity")
    require(report["requiredSchedules"] == report["observedSchedules"] == 1, "Host scope")
    require(read(path / "scope.json")["approved"], "Unreviewed assumptions")
    checker = read(path / "proof/checker.json")
    for prop in report["obligations"]:
        names = [entry["name"] for entry in checker["dependencies"][prop["propertyId"]]]
        require(prop["proof"] == "checked" and names == prop["theorems"] + prop["definitions"], "Dependency")
        for entry in checker["dependencies"][prop["propertyId"]]:
            record = entry["compiled"]
            kind = "sealed" if entry["name"] in prop["theorems"] else "def"
            require(record["kernel"][kind] == "Rattle-program-specs." + entry["name"], "Kernel name")
            require(len(record["whole"]) == len(record["itemsSha256"]) == 64, "Declaration hashes")
            if entry["name"] == "handler_history":
                require("Rattle-program-specs.failed_handler" in record["transitiveNeeds"], "Handler dependency")
    require(len(report["obligations"]) == 6 and len(report["negativeControls"]) == 8, "Controls")
    stale = report["negativeControls"]["stale-resolution"]
    require(stale["refusal"]["pending"] == {"A": "4"}, "Stale resolution consumed A")
    require([c["decision"] for c in stale["prefix"]] ==
            ["refused", "accepted", "uncommitted", "refused", "accepted", "refused"], "Handler phases")
    require([c["input"]["version"] for c in stale["prefix"]] == ["1", "1", "1", "0", "1", "1"],
            "A failed handler has the admitted version")
    tests = read(path / "proof/exercises.json")
    orders = {tuple(run["order"]) for run in tests["schedules"] if len(run["rows"]) == 6}
    require(len(orders) == 15 and not tests["omitted"], "Missing model order")
    for order in orders:
        require(sorted(order) == [1, 2, 3, 4, 5, 6], "Duplicate command")
        require(order.index(1) < order.index(4) < order.index(5) < order.index(6)
                and order.index(2) < order.index(3), "Causal order")
    expected = read(ROOT / "templates/common/observations.json")["steps"]
    require(read(path / "actual.json") == read(path / "expected.json") == expected, "Unexpected ledger")
    return report


def mutate(driver, original, scratch, name, field, value):
    path = scratch / name.replace("/", "-")
    shutil.copytree(original, path)
    doc = read(path / name)
    obj = doc
    for part in field[:-1]:
        obj = obj[part]
    obj[field[-1]] = value
    file = path / name
    file.write_text(json.dumps(doc))
    manifest = path / "index.json"
    data = read(manifest)
    entry, = [e for e in data["files"] if e["path"] == name]
    entry.update(sha256=sha(file), size=file.stat().st_size)
    manifest.write_text(json.dumps(data, separators=(",", ":"), sort_keys=True))
    result = subprocess.run([driver, "replay", "--bundle", path, "--index-sha256", sha(manifest)],
                            capture_output=True, timeout=60)
    reply = json.loads(result.stdout)
    require(result.returncode == 5 and reply["error"]["code"] in
            {"INVALID_INPUT", "REPLAY_DIVERGENCE", "REPLAY_TOOL_MISMATCH", "REPLAY_INPUT_MISMATCH"},
            f"Wrong refusal for {name} {reply.get('error')}")


def main(root):
    report = read(root / "report.json")
    original = root / "bundle"
    first = inspect(original, report["indexSha256"])
    replay = read(root / "replay.json")
    require(replay["exit"] == 0 and replay["traceCheck"] == "matched" and "pass" not in replay
            and replay["runtimeAdmission"] == "recorded", "Replay overstated execution")
    second = read(root / "again/comparison.json")
    require(second["originalIndexSha256"] == report["indexSha256"] and second["sameProjection"]
            and second["sameBuild"] and not second["historical"] and second["exit"] == 0, "Rerun")
    repeated = inspect(root / "again/evidence", second["indexSha256"])
    require(first["actors"] != repeated["actors"], "Reused host identities")
    for field in ("path", "original", "new"):
        require(len({row[field] for row in second["mapping"]}) == len(second["mapping"]), "Alias")
    driver = Path(os.environ.get("WC_DRIVER", ROOT / "target/debug/rattle-contract")).resolve()
    require(sha(driver) == read(original / "lock.json")["driver"], "Use the same driver")
    with tempfile.TemporaryDirectory() as work:
        for name, field, value in [
            ("tools.json", ["helpers", "/usr/bin/bwrap"], "0" * 64),
            ("interface.json", ["gas"], {}),
            ("host/run.json", ["runtime", "hostSha256"], "0" * 64),
            ("host/build.json", ["actors", 0, "comparison", "contract.wasm", "identical"], False),
            ("proof/exercises.json", ["schedules"], []),
            ("proof/checker.json", ["dependencies", "ownership"], []),
            ("report.json", ["pass"], False),
        ]:
            mutate(driver, original, Path(work), name, field, value)
    print(f"{first['target']} verified two host runs, 15 model orders and seven rejected substitutions")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
