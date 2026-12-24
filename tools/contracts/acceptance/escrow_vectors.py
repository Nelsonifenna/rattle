"""Negative guest vectors based on an actual payout refusal and its later retry."""
import json
from pathlib import Path
import struct
import sys

from routing import address, internal, number


def callback(root, step):
    line = (root / f"call-{step}.tsv").read_text().splitlines()[-1]
    row = dict(p.split("=", 1) for p in line.split("\t"))
    wire = internal(row, 232)
    assert wire[1] == 1 and number(wire, 8, 8) >= 1001
    for name in ("fuel_budget", "output_cap", "vm_status"):
        row[name] = int(row[name])
    del row["fuel_used"]
    return row, wire


def cases(root):
    row, refused = callback(root, 18)
    success, paid = callback(root, 22)
    assert number(refused, 272, 4) == 1702 and number(paid, 272, 4) == 0
    yield row
    yield success

    def change(original, wire, modified, status, terminal=False):
        data = bytearray.fromhex(original["input"])
        offset = len(data) - len(wire) - 8
        assert data[offset:-8] == wire
        data[60:124] = modified[48:112]
        if terminal:
            latest = json.loads((root / "vault-22.json").read_bytes())
            data[offset-236:offset-4] = bytes.fromhex(latest["raw_state"])
        data[offset-4:-8] = struct.pack("<I", len(modified)) + modified
        failure = b"ACMO" + struct.pack("<I", status) + bytes(17)
        return dict(original, input=data.hex(), output=failure.hex())

    wrong_attempt = bytearray(refused)
    struct.pack_into("<Q", wrong_attempt, 8, 1002)
    yield change(row, refused, wrong_attempt, 1701)
    wrong_wallet = bytearray(refused)
    wrong_wallet[48:112] = address(json.loads((root / "stranger-0.json").read_bytes()))
    yield change(row, refused, wrong_wallet, 1701)
    partial = bytearray(refused)
    partial[-16:] = (10).to_bytes(16, "little")
    yield change(row, refused, partial, 1700)
    wrong_currency = bytearray(refused)
    struct.pack_into("<I", wrong_currency, len(refused)-20, 8)
    yield change(row, refused, wrong_currency, 1700)
    native_only = bytearray(refused[:-20])
    struct.pack_into("<H", native_only, 2, 1)
    yield change(row, refused, native_only, 1700)
    yield change(success, paid, paid, 1701, terminal=True)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Enable Python assertions")
    for vector in cases(Path(sys.argv[1])):
        print(json.dumps(vector, separators=(",", ":")))
