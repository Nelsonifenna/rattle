#!/usr/bin/env python3
"""Check public schemas against the installed starter and real host bundles."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from jsonschema import Draft202012Validator

from rent import guest_status

ROOT = Path(__file__).resolve().parents[1]


def read(path):
    return json.loads(path.read_bytes())


def invalid(validator, record):
    if validator.is_valid(record):
        raise ValueError(f"Unexpected acceptance for {record.get('schema')}")


def check_inventory(bin_dir, validator, bundle):
    target = read(bundle / "manifest.json")["target"]
    native = bundle / "native"
    wasm = native / ("wasm/vault.wasm" if target == "near-wasm-v1" else "vault/contract.wasm")

    def inspect(status, *args, module=wasm):
        p = subprocess.run([bin_dir / "rattle-contract", "inspect", "--target", target,
                            "--wasm", module, *args], capture_output=True)
        if p.returncode != status:
            raise ValueError((args, p.returncode, p.stderr))
        record = json.loads(p.stdout)
        validator.validate(record)
        if record["exit"] != status:
            raise ValueError(record)
        return record

    raw = inspect(0)

    def rejected(status, code, *args):
        record = inspect(status, *args)
        if record["error"]["code"] != code:
            raise ValueError(record)
        for key in ("inventory", "profile", "size", "sha256", "codeBinding", "interfaceBinding"):
            if record[key] != raw[key]:
                raise ValueError(f"{code} changed {key}")
        invalid(validator, {**record, "exit": 0})
        invalid(validator, {**record, "profile": None})
        return record

    invalid(validator, {**raw, "error": {"code": "x", "message": "x"}})
    if target == "near-wasm-v1":
        rejected(2, "INVALID_SELECTION", "--acab", wasm)
        return

    acab = wasm.with_suffix(".acab")
    descriptor = wasm.with_suffix(".descriptor")
    companions = ["--acab", acab, "--descriptor", descriptor]
    build = bundle / "host/build.json"
    bound = inspect(0, *companions, "--build-report", build)
    if bound["triple"]["buildActor"] != "vault":
        raise ValueError("Wrong actor for the saved AVM artifacts")
    for field in ("buildActor", "buildReportSha256"):
        changed = deepcopy(bound)
        del changed["triple"][field]
        invalid(validator, changed)
    missing = rejected(5, "MISSING_COMPANION", "--acab", acab)
    invalid(validator, {**missing, "triple": bound["triple"]})
    with tempfile.TemporaryDirectory() as work:
        renamed = Path(work) / "renamed.wasm"
        renamed.write_bytes(wasm.read_bytes().replace(b"process_message", b"missing_message"))
        conflict = inspect(5, "--acab", acab, module=renamed)
        if conflict["interfaceBinding"] != "conflict" or conflict["error"]["code"] != "MISSING_COMPANION":
            raise ValueError("A missing companion hid the interface conflict")
        invalid(validator, {**conflict, "interfaceBinding": "raw-only"})
        changed = Path(work) / "changed.acab"
        changed.write_bytes(acab.read_bytes()[:4])
        rejected(5, "ARTIFACT_BINDING", "--acab", changed, "--descriptor", descriptor)
        data = bytearray(acab.read_bytes())
        data[8] ^= 1
        changed.write_bytes(data)
        rejected(2, "ACAB_SCHEMA_MISMATCH", "--acab", changed, "--descriptor", descriptor)
        report = read(build)
        report["actors"] = [actor for actor in report["actors"] if actor["actor"] != "vault"]
        other = Path(work) / "worker.json"
        other.write_text(json.dumps(report))
        rejected(2, "ARTIFACT_MISMATCH", *companions, "--build-report", other)


def main(bin_dir, bundles):
    schema = read(ROOT / "schemas/wc.json")
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema)
    rent = read(ROOT / "tests/fixtures/avm/frozen-rent.json")
    validator.validate(rent)
    for changed in ({"prepaid": 0}, {"value": "03"}, {"callbackRequested": True}, {"senderFees": {}},
                    {"callback": {"status": 12, "shells": "0"}}, {"guest": {"fuel": "0", "status": 0}}):
        invalid(validator, {**rent, **changed})
    # SDK 0.7.7. A successful ACMO header can precede a refusal by the stand.
    success = "41434d4f00000000"
    refused = {"status": 56, "shells": "0"}
    for vm, output, callback, expected in (
        ("30", "", None, 30),
        ("0", "41434d4fa40600000000000000000000000000000000000000", None, 1700),
        ("0", success, refused, 56),
        ("0", success, None, None),
    ):
        status = guest_status({"vm_status": vm, "output": output}, callback, applied=False)
        if status != expected:
            raise ValueError(f"Expected guest status {expected}, got {status}")
        invalid(validator, {**rent, "guest": {"fuel": "1", "status": status}})
    invalid(validator, {**rent, "guest": {"fuel": "1", "status": 0},
                        "callbackRequested": True, "callback": refused})
    split = read(ROOT / "tests/fixtures/avm/router-fee.json")
    validator.validate(split)
    for bad in ([], [{}], [dict(split["routing"]["routerRules"][0], mask="ff")]):
        invalid(validator, {**split, "routing": {**split["routing"], "routerRules": bad}})
    inspect_schema = read(ROOT / "schemas/inspect.json")
    Draft202012Validator.check_schema(inspect_schema)
    inspect_validator = Draft202012Validator(inspect_schema)
    corpus = read(ROOT / "templates/common/interleaved.json")
    observations = read(ROOT / "templates/common/observations.json")
    validator.validate(observations)
    observations["steps"][4]["credited"] = {"mallory": "4"}
    invalid(validator, observations)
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
        check_inventory(bin_dir, inspect_validator, bundle)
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
    print(f"Verified both templates, twelve oracle exchanges and {len(bundles)} bundles with inventories")


if __name__ == "__main__":
    main(Path(sys.argv[1]), list(map(Path, sys.argv[2:])))
