"""Extract only initial accounts and signed external envelopes from avm-routing.sh."""
import json
from pathlib import Path
import sys


def initial_case(root):
    def read(name):
        return json.loads((root / (name + ".json")).read_bytes())

    initial = read("journal-0")
    meta = {a["address"]: a for a in initial["accounts"]}
    case = dict(time=1800000000, height=initial["height"],
                lt=max(a["transaction_lt"] for a in meta.values()), last_nonce=2,
                selection=read("sender-0")["selected_code_id"], accounts={}, external=[])
    for actor in ("sender", "local", "receiver"):
        a = read(actor + "-0")
        m = meta[a["address"]]
        case["accounts"][a["address"].replace(":", "")] = dict(
            balances={k: int(v) for k, v in a["balances"].items()}, state=a["raw_state"],
            transaction_lt=m["transaction_lt"], last_paid=m["storage_last_paid"])
    return case


def capture(root):
    case = initial_case(root)
    for i in range(1, 10):
        with (root / f"call-{i}.tsv").open() as stream:
            first = dict(field.split("=", 1) for field in stream.readline().split("\t"))
        data = bytes.fromhex(first["input"])
        pos = 262 + 20 * int.from_bytes(data[260:262], "little")
        pos += 4 + int.from_bytes(data[pos:pos + 4], "little")
        wire = data[pos + 4:-8]
        if len(wire) != int.from_bytes(data[pos:pos + 4], "little") or wire[0] != 1:
            raise ValueError("Invalid external message")
        case["external"].append(wire.hex())
    return case


if __name__ == "__main__":
    print(json.dumps(capture(Path(sys.argv[1])), indent=2))
