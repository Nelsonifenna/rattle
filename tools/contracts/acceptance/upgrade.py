#!/usr/bin/env python3
"""Bind a local migration to the recorded package, selected code and raw intent."""
import json
import os
from pathlib import Path
import struct
import subprocess
import sys


def check(root):
    driver = os.environ.get("WC_DRIVER", Path(__file__).resolve().parents[1] / "target/debug/rattle-contract")

    def read(name):
        return json.loads((root / (name + ".json")).read_bytes())

    actors = [read(f"inspect-v{i}") for i in (1, 2)]
    old, new = (a["selected_code_id"] for a in actors)
    assert old != new
    default = read("set-default")
    package = default["package_id"]
    owner = read("init")["identities"]["package_owner"]
    published = read("published")
    active = read("inspect-default")
    last = read("final")
    assert published["registry_root"] == default["registry_root_before"]
    assert active["registry_root"] == default["registry_root_after"]
    journals = (published, active, last)
    for i, actor in enumerate(actors, 1):
        files = root / f"contract-a-v{i}"
        wasm = files / "contract.wasm"
        descriptor = files / "contract.descriptor"
        command = [driver, "inspect", "--target", "acki-avm-v2", "--wasm", wasm,
                   "--acab", files / "contract.acab", "--descriptor", descriptor]
        triple = json.loads(subprocess.check_output(command))["triple"]
        code = triple["wasmBlake3"]
        selection = actor["selected_code_id"]
        assert triple["acabAvmAbiBlake3"] == actor["abi_hash"]
        record = selection + package + code + triple["descriptorBlake3"] + descriptor.read_bytes().hex() + "00"
        for journal in journals:
            rows = {r["key"]: r["value"] for r in journal["registry_entries"]}
            assert len(rows) == len(journal["registry_entries"])
            assert rows["02" + selection] == record
            assert {"hash":code,"byte_length":wasm.stat().st_size} in journal["code_blobs"]
            if i == 1:
                default_id = old if journal is published else new
                assert rows["01" + package] == package + code + "01" + owner + default_id
    before = read("inspect-before-upgrade")
    after = read("inspect-after-upgrade")
    assert actors[0]["address"] == before["address"] == after["address"]
    assert before["selected_code_id"] == old and after["selected_code_id"] == new
    # The forward count exceeds the callback count by one. Check the original
    # outbound and handler bytes instead of inferring an intent from the count.
    forward = read("forward")
    counters = struct.pack("<QQ", 1, 0)
    state = counters + bytes(56) + bytes.fromhex(owner)
    assert state.hex() == forward["raw_state"] == before["raw_state"]
    destination = bytes.fromhex(actors[1]["address"].replace(":", ""))
    def amount(n):
        return n.to_bytes(16, "little")
    expected = (b"ACMO" + bytes(4) + b"\x01" + struct.pack("<II", 0, len(state)) + state
                + struct.pack("<III", 0, 1, 0) + destination + amount(1)
                + struct.pack("<HI", 2, 0) + amount(37) + struct.pack("<I", 7) + amount(11)
                + struct.pack("<QI", 1, 16) + b"B" * 16 + struct.pack("<IIQI", 1, 0, 2, 0))
    assert bytes.fromhex(forward["raw_executor_output"]) == expected
    payload = b"avm-a-v2-migrate-state!!"
    migrated = counters + b"V1MG" + struct.pack("<I", len(payload)) + payload * 2 + bytes.fromhex(owner)
    assert migrated.hex() == after["raw_state"]
    assert read("version-v2")["raw_state"] == (counters + b"\x02" + migrated[17:]).hex()
    print("Verified both registry selections, forward intent and migrated pending state")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable assertions")
    check(Path(sys.argv[1]))
