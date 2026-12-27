"""Run adversarial guest inputs separately from the stand's committed journal."""
import itertools
import json
from pathlib import Path
import struct
import sys

from meter import BOUNDARIES, CASES, CLAIM, DENIED, INVALID, REFUSED, SIZE, amount, read, u32
from routing import address, internal, number


def vector(row):
    fields = dict(row)
    for name in ("fuel_budget", "output_cap", "vm_status"):
        fields[name] = int(fields[name])
    del fields["fuel_used"]
    return fields


def prestate(row):
    raw = bytes.fromhex(row["input"])
    end = len(raw) - len(internal(row, SIZE)) - 12
    return raw[end-SIZE:end]


def with_state(row, state):
    raw = bytearray.fromhex(row["input"])
    end = len(raw) - len(internal(row, SIZE)) - 12
    assert len(state) == SIZE
    raw[end-SIZE:end] = state
    return dict(vector(row), input=raw.hex())


def reject(row, status, *, field=None, state=None):
    raw = bytearray.fromhex(row["input"])
    wire = bytearray(internal(row, SIZE))
    start = len(raw) - len(wire) - 8
    if state is not None:
        raw = bytearray.fromhex(with_state(row, state)["input"])
    if field is not None:
        pos, replacement = field
        wire[pos:pos+len(replacement)] = replacement
    raw[60:124] = wire[48:112]
    raw[start-4:-8] = u32(len(wire)) + wire
    return dict(vector(row), input=raw.hex(), output=(b"ACMO" + u32(status) + bytes(17)).hex())


def cases(root):
    steps = read(root / "retry.json")["steps"]
    for side, who in enumerate(("buyer", "worker")):
        claims = [s for c, s in zip(CASES["retry"], steps, strict=True) if c == (who, CLAIM)]
        failure, success, duplicate = claims
        failed, paid = failure["runs"][4], success["runs"][4]
        refusal, receipt = internal(failed, SIZE), internal(paid, SIZE)
        assert number(refusal, 272, 4) == REFUSED and number(receipt, 272, 4) == 0
        assert number(receipt, 8, 8) == 1004 + side and receipt[-9] == side
        owed = number(receipt, len(receipt)-8, 8)
        assert number(refusal, len(refusal)-16, 16) == owed
        pending, sent = prestate(paid), prestate(duplicate["runs"][1])
        stranger = address(failure["accounts"]["other"])
        yield "refusal", vector(failed)
        yield "success", vector(paid)
        yield "another wallet", reject(failed, DENIED, field=(48, stranger))
        # These two malformed headers fail in the SDK decoder before dispatch.
        for name, pos, data in [("wrong cause address", 208, stranger), ("empty cause", 176, bytes(32))]:
            bad = reject(failed, INVALID, field=(pos, data))
            yield name, dict(bad, vm_status=43, output="")
        yield "stale attempt", reject(failed, DENIED, state=pending)
        yield "unknown failure", reject(failed, INVALID, field=(272, u32(9000)))
        yield "partial return", reject(failed, INVALID, field=(300, amount(owed-1)))
        yield "excess return", reject(failed, INVALID, field=(300, amount(owed+1)))
        native = bytearray(refusal[:-20])
        struct.pack_into("<H", native, 2, 1)
        raw = bytes.fromhex(failed["input"])
        altered = raw[:-12-len(refusal)] + u32(len(native)) + native + raw[-8:]
        yield "no credit returned", dict(reject(failed, INVALID), input=altered.hex())
        yield "wrong currency", reject(failed, INVALID, field=(296, u32(8)))
        yield "excess reserve", reject(failed, INVALID, field=(280, amount(9)))
        yield "success with refund", reject(failed, INVALID, field=(272, u32(0)))
        yield "wrong beneficiary", reject(paid, INVALID, field=(len(receipt)-9, bytes([1-side])))
        yield "wrong receipt", reject(paid, INVALID, field=(len(receipt)-8, struct.pack("<Q", owed+1)))
        yield "repeated success", reject(paid, DENIED, state=sent)
        yield "repeated refusal", reject(failed, DENIED, state=sent)
        yield "pending claim", reject(success["runs"][1], DENIED, state=pending)
        exhausted = bytearray(prestate(success["runs"][1]))
        struct.pack_into("<I", exhausted, 40+4*side, 2**32-1)
        yield "attempt overflow", reject(success["runs"][1], INVALID, state=exhausted)
        receiver = bytes.fromhex(success["accounts"][who]["raw_state"])
        yield "repeated payment", reject(success["runs"][2], DENIED, state=receiver)
        yield "unfunded receipt", reject(success["runs"][2], INVALID, field=(188, amount(owed-1)))


def overlap(root):
    # Synthetic guest inputs only. Stand calls drain the queue, so the two
    # pending states cannot coexist in a committed journal from this fixture.
    claims = [read(root / f"order-0123-{who}.json")["steps"][4]["runs"] for who in ("buyer", "worker")]
    retry = read(root / "retry.json")["steps"]
    refused = [retry[i]["runs"][4] for i in (10, 8)]
    base = prestate(claims[0][1])
    assert base == prestate(claims[1][1]) and base[35:48] == bytes(13)
    both = bytearray(base)
    both[35:37] = bytes([1, 1])
    both[40:48] = u32(1) * 2
    for side in (0, 1):
        first = prestate(claims[1-side][4])
        request = claims[side][1]
        effect = bytearray.fromhex(request["output"])
        assert effect[17:17+SIZE] == prestate(claims[side][4])
        effect[17:17+SIZE] = both
        yield "other claim pending", dict(with_state(request, first), output=effect.hex())

    for accepted in itertools.product((False, True), repeat=2):
        for order in [(0, 1), (1, 0)]:
            state = both.copy()
            for side in order:
                row = claims[side][4] if accepted[side] else refused[side]
                case = with_state(row, state)
                state[35+side] = 2 if accepted[side] else 0
                effect = bytearray.fromhex(row["output"])
                assert effect[17+35+side] == state[35+side]
                effect[17:17+SIZE] = state
                yield (accepted, order, side), dict(case, output=effect.hex())
            assert list(state[35:37]) == [2*int(ok) for ok in accepted]


def observed(root):
    base = read(root / "base.json")
    for step in base["setup"] + base["prepare"]:
        yield from step["runs"]
    for label in [*BOUNDARIES, *CASES]:
        for step in read(root / f"{label}.json")["steps"]:
            yield from step["runs"]


def vectors(root, kind):
    if kind == "replay":
        for i, row in enumerate(observed(root)):
            yield i, vector(row), int(row["fuel_used"])
    elif kind in ("controls", "overlap"):
        for label, item in (cases if kind == "controls" else overlap)(root):
            yield label, item, None
    else:
        raise ValueError(kind)


def verify(root, kind):
    result = read(root / f"{kind}-tests.json")
    assert result["passed"] and result["failed"] == result["rejected_growths"] == 0
    assert result["peak_memory_bytes"] <= 524288
    n = 0
    with (root / f"{kind}.jsonl").open() as tests, (root / f"{kind}.tsv").open() as runs:
        for (label, expected, fuel), case, line in zip(vectors(root, kind), tests, runs, strict=True):
            assert json.loads(case) == expected, label
            row = dict(p.split("=", 1) for p in line.rstrip("\n").split("\t"))
            used = int(row["fuel_used"])
            assert 0 < used <= expected["fuel_budget"] and (fuel is None or used == fuel), label
            assert vector(row) == expected, label
            n += 1
    assert result["test_calls"] == n > 0
    return n


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Enable Python assertions")
    for _, v, _ in vectors(Path(sys.argv[1]), sys.argv[2]):
        print(json.dumps(v, separators=(",", ":")))
