#!/usr/bin/env python3
"""Check public schemas against the installed starter and real host bundles."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parents[1]


def read(path):
    return json.loads(path.read_bytes())


def invalid(validator, record):
    if validator.is_valid(record):
        raise ValueError(f"Unexpected acceptance for {record.get('schema')}")


def main(bin_dir, bundles):
    schema = read(ROOT / "schemas/wc.json")
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema)
    corpus = read(ROOT / "templates/common/interleaved.json")
    validator.validate(read(ROOT / "templates/common/observations.json"))
    with tempfile.TemporaryDirectory() as work:
        for target in ("near-wasm-v1", "acki-avm-v2"):
            root = Path(work) / target
            for argv in (["init", "--target", target, "--reference", "--out", root],
                         ["lock", "--update", "--project", root]):
                subprocess.run([bin_dir / "rattle-contract", *argv], stdout=subprocess.DEVNULL, check=True)
            validator.validate(read(root / "rattle-contract.json"))
            validator.validate(read(root / "rattle-contract.lock.json"))
            validator.validate(read(root / "verification/interface.json"))
            state = corpus["initial"]
            for command in corpus["commands"]:
                req = dict(schema="wc/step/1", profile=target, modelState=state, command=command)
                validator.validate(req)
                reply = json.loads(subprocess.run([bin_dir / "wc-oracle"], input=json.dumps(req).encode(),
                                                  capture_output=True, check=True).stdout)
                validator.validate(reply)
                state = reply["nextState"]
                invalid(validator, dict(req, observed=reply))
    for bundle in bundles:
        for name in ("manifest", "lock", "interface", "index", "report", "raw/observations"):
            validator.validate(read(bundle / f"{name}.json"))
        report = read(bundle / "report.json")
        for field, value in (("coverage", "partial"), ("operation", "compare"), ("modelProof", "unproved"),
                             ("runtimeAdmission", "recorded"), ("implementationEquivalence", "proved")):
            invalid(validator, {**report, "pass": True, field: value})
        index = read(bundle / "index.json")
        for name in ("../outside", "/absolute", "index.json", "a/../b"):
            changed = deepcopy(index)
            changed["files"][0]["path"] = name
            invalid(validator, changed)
    print(f"Verified both templates, twelve oracle exchanges and {len(bundles)} bundles")


if __name__ == "__main__":
    main(Path(sys.argv[1]), list(map(Path, sys.argv[2:])))
