#!/usr/bin/env python3
"""A08. Match each SDK payment preview to the original batch and its journal."""
import json
from pathlib import Path
import struct
import sys
from routing import address, internal, number

PROFILE = "45879efb998de56e97c7597be3e2589961218f2782429b6daa437f2e457fcd90"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def calls(path):
    for line in path.read_text().splitlines():
        fields = [part.split("=", 1) for part in line.split("\t")]
        row = dict(fields)
        require(len(fields) == len(row), "Duplicate execution field")
        for key in ["fuel_budget", "output_cap", "vm_status", "fuel_used"]:
            row[key] = int(row[key])
        yield row


def decode(row, before, commands):
    data = bytes.fromhex(row["input"])
    actor = address(before)
    require(data[:4] == b"ACBI" and data[52:116] == actor, "Wrong batch destination")
    require(data[116:148].hex() == before["selected_code_id"], "Wrong batch selection")
    offset = 158 + 20 * number(data, 156, 2)
    require(number(data, offset, 4) == 48, "Unexpected batch state size")
    require(data[offset+4:offset+52].hex() == before["raw_state"], "Wrong preimage")
    offset += 52
    # Two one-byte method bodies, no attached currency or callback.
    require(data[offset:offset+16] == struct.pack("<IIII", 2, 0, 177, 354), "Wrong batch offsets")
    offset += 16
    messages = [data[offset+i:offset+i+177] for i in [0, 177]]
    require(data[offset+354:] == struct.pack("<II", 4, 0), "Trailing batch bytes")
    for msg, op in zip(messages, commands, strict=True):
        require(msg[:8] == struct.pack("<II", 0, 1) and msg[-1] == op, "Wrong internal call")
        require(msg[48:176] == actor + actor and number(msg, 16, 16) == 20, "Wrong payer or reserve")
    return messages


def price(payment, row, status, run):
    require(payment["preflight_passed"] and payment["payment_sufficient"], "Invalid charge")
    require(payment["guest_vm_status"] == payment["vm_status"] == status, "Changed batch status")
    require(payment["guest_effects_allowed"] is (status == 0), "Speculative write")
    require(payment["compute_fuel_used"] == row["fuel_used"] > 0, "Compute differs from stand")
    require(payment["page_bytes"] == 65536 and payment["memory_page_price"] == 1753, "Page profile")
    require(payment["initial_pages"] * 65536 == run["initial_bytes"], "Initial memory")
    pages = payment["pages_at_end"]
    require(pages * 65536 == run["peak_bytes"], "Ending memory")
    fee = pages * 1753
    require(payment["memory_fee_units"] == str(fee), "Pay for the batch pages once")
    require(payment["fuel_per_shell"] == 1_000_000 and payment["route"] == "paid", "Wrong price")
    reserve = 40
    require(payment["reserve_shells"] == str(reserve), "Wrong pool")
    cost = (row["fuel_used"] + fee + 999_999) // 1_000_000
    require(payment["total_required_shells"] == payment["total_charged_shells"] == str(cost), "Cost")
    to = "library-collector" if status == 0 else "fallback"
    require(payment["remaining_reserve_shells"] == str(reserve - cost), "Wrong remainder")
    require(payment["remaining_reserve_to"] == to, "Wrong remainder recipient")
    return {"fuel": row["fuel_used"], "pages": pages, "pageUnits": str(fee), "vmStatus": status,
            "charged": str(cost), "remainder": str(reserve - cost), "to": to}


def match_fallback(actual, messages, status):
    require([internal(r) for r in actual] == (messages if status else []), "Changed fallback bytes")


def check(root):
    def load(name):
        return json.loads((root / name).read_bytes())

    batch = load("batch.json")
    code = load("audit.json")["findings"]["codeHash"]
    results = []
    for pos, (op, commands, status) in enumerate([(3, [1, 2], 0), (6, [4, 5], 30)], start=1):
        parent, row, *fallback = calls(root / f"call-{op}.tsv")
        require(parent["entrypoint"] == "process_message" and parent["code_hash"] == code, "Parent")
        require(row["entrypoint"] == "process_batch" and row["code_hash"] == code, "Batch")
        require(row["vm_status"] == status and row["fuel_budget"] == 40_000_000, "Status or budget")
        messages = decode(row, batch["states"][pos - 1], commands)
        require(all(r["entrypoint"] == "process_message" and r["code_hash"] == code
                    and r["vm_status"] == 0 for r in fallback), "Invalid fallback")
        match_fallback(fallback, messages, status)
        if status:
            try:
                match_fallback(fallback[::-1], messages, status)
            except ValueError:
                pass
            else:
                raise ValueError("Accepted reordered fallback")
        vector = load(f"batch-{op}.jsonl")
        require(vector.pop("memory_payment") == {"reserve_shells": "40", "route": "paid",
                                                 "remainder": "library"}, "Wrong price request")
        require(vector == row, "Guest replay differs from the original invocation")
        report = load(f"meter-{op}.json")
        require(report["passed"] and report["test_calls"] == 1 and not report["failed"], "Guest replay")
        preview = report["memory_payment_preview"]
        require(preview["canonical_effects_committed"] is False, "Preview committed state")
        require(preview["wasmtime_profile_hash"] == PROFILE, "Wrong Wasmtime profile")
        receipt, = preview["receipts"]
        require(receipt["entrypoint"] == "process_batch"
                and receipt["compute_fuel_budget"] == row["fuel_budget"], "Budget drift")
        run = batch["calls"][pos]["memory_check"]["runs"][1]
        payment = receipt["memory_payment"]
        results.append(price(payment, row, status, run))
        for key, wrong in [("memory_fee_units", str(2 * int(payment["memory_fee_units"]))),
                           ("remaining_reserve_to", "burn"), ("guest_effects_allowed", bool(status))]:
            changed = payment.copy()
            changed[key] = wrong
            try:
                price(changed, row, status, run)
            except ValueError:
                continue
            raise ValueError(f"Accepted wrong {key}")
    return {"source": "SDK guest replay", "canonicalEffectsCommitted": False,
            "payments": results, "refusedChanges": 7}


if __name__ == "__main__":
    require(__debug__, "Use standard Python checks")
    print(json.dumps(check(Path(sys.argv[1])), indent=2))
