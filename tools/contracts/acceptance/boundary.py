#!/usr/bin/env python3
"""Check A05 against the recorded AVM guest ABI and cumulative journal."""
import json
from pathlib import Path
import struct
import sys


def check(root):
    def read(name):
        return json.loads((root / (name + ".json")).read_bytes())

    key = bytes.fromhex(read("init")["identities"]["developer"])
    assert len(key) == 32
    state = key + b"\xa5" * (65_535 - 59 - 32)
    assert bytes.fromhex(read("state-0")["raw_state"]) == state
    writes = 0
    sizes = []
    for i in range(1, 6):
        prior = read(f"journal-{i-1}")
        total = prior["counters"]["account_write_bytes"]
        # The stand counts the entire committed image, even for one changed byte.
        size = total - writes
        writes = total
        sizes.append(size)
        assert size == len(state) + 59
        assert prior["height"] == i
        line, = (root / f"call-{i}.tsv").read_text().splitlines()
        row = dict(field.split("=", 1) for field in line.split("\t"))
        assert row["entrypoint"] == "process_message" and row["result"] == "ok"
        guest = bytes.fromhex(row["input"])
        # ACMI plus context, external caller, destination and selected code ID.
        assert guest[:4] == b"ACMI"
        assert guest[252:260] == bytes([size > 65_536]) + bytes(7)
        assert struct.unpack_from("<HI", guest, 260) == (1, 2)
        assert struct.unpack_from("<I", guest, 282)[0] == len(state)
        assert guest[286:286+len(state)] == state
        call = read(f"call-{i}")
        output = bytes.fromhex(row["output"])
        code = int((root / f"call-{i}.exit").read_text())
        if i <= 3:
            assert code == 0 and call["status"] == "ok" and row["vm_status"] == "0"
            header = b"ACMO" + bytes(4) + b"\x01"
            if i < 3:
                state += bytes([i])
                expected = bytes(4) + struct.pack("<I", len(state)) + state
            else:
                expected = struct.pack("<IIIII", 1, 1, len(state) - 1, 1, 1) + b"\x5a"
                state = state[:-1] + b"\x5a"
            assert output == header + expected + bytes(16)
            assert bytes.fromhex(call["raw_state"]) == state
        else:
            # The SDK refuses both outputs before emitting any ABI bytes.
            assert code == 2 and row["vm_status"] == "43" and not output
            assert call["status_code"] == 43 and call["state_committed"] is True
        assert bytes.fromhex(read(f"state-{i}")["raw_state"]) == state
        assert call["receipt"]["height"] == i + 1
        assert int(call["receipt"]["charged_shells"]) > 0
    assert sizes == [65_535, 65_536, 65_537, 65_537, 65_537]
    replay = read("replay")
    assert replay["status"] == "ok" and replay["receipt_count"] == 6
    for field in ("account_state_root", "registry_root", "cumulative_fee_shells"):
        assert replay[field] == read("journal-5")[field] == call["receipt"][field]
    print("Verified 65535 full, 65536 full, 65537 patch and two invalid outputs")


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable assertions")
    check(Path(sys.argv[1]))
