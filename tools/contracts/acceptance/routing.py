#!/usr/bin/env python3
"""A06. Check separate balances, metering and callback causality on the stand."""
import json
from pathlib import Path
import struct
import sys


def number(data, offset, width):
    assert len(data) >= offset + width
    return int.from_bytes(data[offset:offset+width], "little")


def currencies(data):
    assert len(data) % 20 == 0
    pairs = [(number(data, i, 4), number(data, i+4, 16)) for i in range(0, len(data), 20)]
    assert [k for k, _ in pairs] == sorted(set(k for k, _ in pairs))
    return dict(pairs)


def internal(row, state_size=48):
    # ACMI context and caller, then the balance vector, data and message
    data = bytes.fromhex(row["input"])
    assert data[:4] == b"ACMI"
    offset = 262 + 20 * number(data, 260, 2)
    assert number(data, offset, 4) == state_size
    offset += 4 + state_size
    length = number(data, offset, 4)
    wire = data[offset+4:offset+4+length]
    assert data[offset+4+length:] == struct.pack("<II", 4, 0)
    assert wire[0] == 0 and data[156:220] == wire[112:176]
    return wire


def address(record):
    return bytes.fromhex(record["address"].replace(":", ""))


def balance(record, currency=2):
    return int(record["balances"].get(str(currency), "0"))


def check(root):
    def read(name):
        return json.loads((root / (name + ".json")).read_bytes())

    actors = ("sender", "local", "receiver")
    previous = [read(f"{actor}-0") for actor in actors]
    sender, local, remote = map(address, previous)
    assert sender[:32] == local[:32] != remote[:32]
    assert sender != local and local[32:] == remote[32:]
    key = bytes.fromhex(read("init")["identities"]["developer"])
    selection, = set(r["selected_code_id"] for r in previous)
    previous_journal = read("journal-0")
    results = []
    for i, status in enumerate([0, 0, 1601, 0, 1601, 56, 56, 12, 12], 1):
        next_state = [read(f"{actor}-{i}") for actor in actors]
        for old, new in zip(previous, next_state):
            assert address(old) == address(new)
            assert new["selected_code_id"] == selection
            assert bytes.fromhex(new["raw_state"])[:32] == key
        journal = read(f"journal-{i}")
        receipts = journal["receipts"][-3:]
        assert journal["receipts"][:-3] == previous_journal["receipts"]
        assert journal["queue"]["message_count"] == 0
        assert receipts[0] == read(f"call-{i}")["receipt"]
        rows = [dict(p.split("=", 1) for p in line.split("\t"))
                for line in (root / f"call-{i}.tsv").read_text().splitlines()]
        memory = json.loads((root / f"mem-{i}.jsonl").read_bytes())
        assert memory["complete"] is True and len(rows) == len(memory["runs"])
        assert len(rows) == (3 if i <= 5 else 2)
        assert [int(r["fuel_budget"]) for r in rows] == (
            [1_000_000_000] + ([1_031_871_955] if i == 1 else [8_000_000] if i <= 5 else []) + [1_000_000])
        for r, run in zip(rows, memory["runs"]):
            assert 0 < int(r["fuel_used"]) <= int(r["fuel_budget"])
            assert r["result"] == "ok" and run["code_hash"] == r["code_hash"]
            assert run["rejected_growths"] == 0
            assert bytes.fromhex(r["output"])[:4] == b"ACMO"
        receiver = local if i == 1 else remote
        callback = internal(rows[-1])
        assert callback[1] == 1 and number(callback, 8, 8) == 2
        assert callback[48:112] == receiver and callback[112:176] == sender
        assert callback[176:208].hex() == receipts[1]["message_id"]
        assert callback[208:272] == sender and number(callback, 272, 4) == status
        assert number(callback, 4, 4) == 0 and number(callback, 2, 2) * 20 == len(callback) - 276
        returned = currencies(callback[276:])
        assert returned == ({} if status == 0 else {2:12 if status == 1601 else 10 if i == 9 else 8, 7:11})
        failed_handler = i in (4, 5)
        assert number(bytes.fromhex(rows[-1]["output"]), 4, 4) == (1602 if failed_handler else 0)
        expected = bytearray.fromhex(previous[0]["raw_state"])
        expected[32] = {3:2, 4:3, 5:4}.get(i, 1)
        expected[33] += 1
        if not failed_handler:
            expected[35] += 1
            struct.pack_into("<I", expected, 36, status)
        assert bytes.fromhex(next_state[0]["raw_state"]) == expected
        if i <= 5:
            request = internal(rows[1])
            assert request[1] == 4 and number(request, 8, 8) == 1
            assert request[48:112] == sender and request[112:176] == receiver
            assert number(request, 16, 16) == 8 and number(request, 176, 8) == 2
            assert currencies(request[184:-1]) == {2:5, 7:11} and request[-1] == expected[32]
            assert number(bytes.fromhex(rows[1]["output"]), 4, 4) == status
            meter = int(rows[1]["fuel_used"])
            pages = memory["runs"][1]["peak_bytes"] // 65536
            charge = 0 if i == 1 else (meter + 1753 * pages + 999_999) // 1_000_000
            assert charge == int(i != 1)
            if i == 1:
                local_input = rows[1]
            for k in (1, 2):
                succeeded = status == 0 and k == (1 if i == 1 else 2)
                assert balance(next_state[k]) - balance(previous[k]) == (5 + 8 - charge if succeeded else 0)
                data = bytearray.fromhex(previous[k]["raw_state"])
                data[34] += int(succeeded)
                assert data == bytes.fromhex(next_state[k]["raw_state"])
        else:
            meter = 0
            assert next_state[2]["raw_state"] == previous[2]["raw_state"]
            metadata, = (r for r in journal["accounts"] if r["address"] == next_state[2]["address"])
            assert metadata["storage_unpaid_tx_count"] == min(i - 5, 3)
            assert int(metadata["storage_due_payment"]) > 0 and balance(next_state[2]) == 0
            if i == 9:
                prior, = (r for r in previous_journal["accounts"] if r["address"] == metadata["address"])
                assert metadata == prior and receipts[1]["charged_shells"] == "3"
        # Debit the reserve and transferred SHELL once. Fixed fees and rent
        # stay separate. Callback value survives even when the handler fails.
        fixed_and_rent = int(receipts[0]["charged_shells"]) - 8
        assert balance(previous[0]) - balance(next_state[0]) == fixed_and_rent + 8 + 5 - returned.get(2, 0)
        assert receipts[2]["charged_shells"] == "0"
        assert balance(next_state[0], 7) == balance(previous[0], 7) - 11 + returned.get(7, 0)
        assert sum(balance(r, 7) for r in next_state) == 200
        results.append({"case":i, "status":status, "receiverFuel":meter, "callbackFailed":failed_handler,
                        "returned":{str(k):str(v) for k,v in returned.items()}})
        previous, previous_journal = next_state, journal
    replay = read("replay")
    assert replay["receipt_count"] == 31 and replay["status"] == "ok"
    for field in ("account_state_root", "registry_root", "cumulative_fee_shells"):
        assert replay[field] == previous_journal[field]
    # The preview prices a paid call but does not choose the actual routing
    # partition, execute a split or establish a beneficiary for the remainder.
    vector = json.loads((root / "paid.jsonl").read_bytes())
    for name in ("input", "output", "code_hash", "entrypoint"):
        assert vector[name] == local_input[name]
    preview = read("paid")["memory_payment_preview"]
    assert preview["canonical_effects_committed"] is False
    payment = preview["receipts"][0]["memory_payment"]
    assert payment["route"] == "paid" and payment["vm_status"] == 0
    assert payment["compute_fuel_used"] == int(local_input["fuel_used"])
    assert payment["total_charged_shells"] == "1" and payment["remaining_reserve_shells"] == "7"
    print(json.dumps({"stand":results,"paidReplay":"counterfactual","partitionSplit":"unobserved"}))


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable assertions")
    check(Path(sys.argv[1]))
