"""Compare independent payment executions with captured SDK receipts."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import subprocess
import sys

from capture import initial_case
from check import check_execution, check_images, check_view_change, fee_input, read, require
from reserves import CAP, cases, controls, previews
from routing import address, internal
from split import audit

PROFILE = "a695a1e5aa78576927f2c5e563202450c20e9eaee3611b6326ba3686fc49e9de"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def replay(binary, out, case):
    inputs, journal = out / "case.json", out / "payments.json"
    inputs.write_text(json.dumps(case, indent=2) + "\n")
    command = [binary, out / "contract.wasm", inputs, "reserves"]
    result = subprocess.check_output(command, timeout=120)
    journal.write_bytes(result)
    replayed = subprocess.check_output([*command, journal], timeout=120)
    require(replayed == result, "payment replay differs")
    report = read(journal)
    assert report["runtime"] == "rattle-avm-stand" and report["canonical"] is False
    assert report["mode"] == "reserves" and report["case_sha256"] == digest(inputs)
    assert report["profile_sha256"] == PROFILE and report["wasm_sha256"] == digest(out / "contract.wasm")
    return report["calls"]


def match_stand(folder, payment, control, rows, receipts):
    memory = read(folder / "memory.jsonl")["runs"]
    check_execution(rows, memory, control["guests"], receipts, payment.label)
    snapshots = [read(folder / name) for name in ("sender.json", "receiver.json")]
    check_images(control, read(folder / "journal.json"), snapshots, payment.label)
    endpoints = control if payment.rejected else control["settlement"]
    assert [endpoints["sender"], endpoints["receiver"]] == [address(a).hex() for a in snapshots]
    assert all(g["status"] == 0 and g["memory_units"] == 1753 * g["pages"] for g in control["guests"])
    assert control["sender_rent"] == 0
    assert control["fixed"] == {"external_reserve": 1000, "ingress": 1,
                                "delivery": int(not payment.local and not payment.rejected),
                                "callback": int(payment.handler and not payment.rejected)}
    if payment.rejected:
        assert control["sender_status"] == 58
        assert all(control[key] is None for key in ("enqueue", "delivery", "settlement", "callback"))
        return
    assert control["enqueue"]["view"] == control["delivery"]
    assert control["enqueue"]["wire"] == internal(rows[1]).hex()
    assert control["enqueue"]["message_id"] == receipts[1]["message_id"]
    if payment.handler:
        assert control["callback"] == {"wire": internal(rows[2]).hex(), "message_id": receipts[2]["message_id"]}
    else:
        assert control["callback"] is None


def check_fee(case, payment, call, free):
    """Recompute the debit and the route with the separate contract driver."""
    paid = call["settlement"]
    src, dst = paid["sender"], paid["receiver"]
    assert paid["free"] is free and paid["reserve"] == payment.reserve
    assert paid["status"] == 0 and paid["beneficiary"] == dst and paid["returned"] == {}
    assert paid["callback_status"] == (0 if payment.handler else None)
    assert (call["callback"] is not None) == payment.handler
    debit = case["accounts"][src]["balances"]["2"] - call["accounts"][src]["balances"]["2"]
    assert debit == sum(call["fixed"].values()) + payment.reserve + payment.value
    data = fee_input(case, call, payment.value)
    result = audit(data, 0)
    findings = result["findings"]
    assert result["implementationEquivalence"] == "not-proved" and result["runtimeAdmission"] == "not-run"
    assert findings["resource_execution"] == "not-established" and findings["route"] == "local-router-rules"
    assert findings["localFree"] is free and findings["recipient"] == "receiver"
    assert int(findings["budgetFuel"]) == call["guests"][1]["fuel_budget"]
    assert int(findings["charged"]) == paid["charged"] == (0 if free else 1)
    assert int(findings["unusedShells"]) == paid["unused"] == payment.reserve - paid["charged"]


def check_split(case, payment, left, right):
    sender, receiver = check_view_change(left, right)
    assert left["fixed"] == right["fixed"] and left["guests"][0] == right["guests"][0]
    assert left["sender_rent"] == right["sender_rent"] and left["nonce"] == right["nonce"]
    if payment.reserve == 0:
        assert right["pre_wasm"] == {"status": 56, "charged": 0, "fuel_budget": 0}
        assert len(right["guests"]) == 1 and right["callback"] is None
        assert right["settlement"] is None and "images" not in right and "accounts" not in right
        return
    assert right["settlement"]["sender"] == sender and right["settlement"]["receiver"] == receiver
    assert left["accounts"][sender] == right["accounts"][sender]
    assert left["callback"] == right["callback"]
    assert left["guests"][2:] == right["guests"][2:]
    expected = dict(left["guests"][1], fuel_budget=min(CAP, payment.reserve * 1_000_000))
    assert right["guests"][1] == expected
    check_fee(case, payment, right, False)


def reject_changes(case, reports):
    """Keep the original captures intact. Try substituting one field at a time."""
    examples = {p.label: (p, pair) for p, pair in zip(cases(), reports, strict=True)}
    funded, pair = examples["local-8-1-5"]
    empty, no_reserve = examples["local-0-1-5"]
    rejected = []
    for payment, sample, field, replacement in [
        (funded, pair, "delivery", pair["unsplit"]["delivery"]),
        (funded, pair, "enqueue", no_reserve["unsplit"]["enqueue"]),
        (funded, pair, "callback", None),
        (funded, pair, "settlement", pair["unsplit"]["settlement"]),
        (empty, no_reserve, "pre_wasm", {"status": 58, "charged": 0, "fuel_budget": 0}),
        (empty, no_reserve, "settlement", no_reserve["unsplit"]["settlement"]),
    ]:
        changed = deepcopy(sample["split"])
        changed[field] = replacement
        try:
            check_split(case, payment, sample["unsplit"], changed)
        except (ValueError, AssertionError):
            rejected.append(f"{payment.label}/{field}")
        else:
            raise ValueError(f"Accepted a changed {field} in {payment.label}")
    return rejected


def main(binary, out, ref):
    captured = controls(ref)
    previews(ref, captured)
    case = initial_case(ref / "base")
    case["external"] = [wire for wire, _, _ in captured]
    assert len(set(case["external"])) == len(captured) == 72
    assert digest(out / "contract.wasm") == digest(ref / "base/contract.wasm")
    reports = replay(binary, out, case)
    checks = splits = pending = guests = images = 0
    for payment, (_, rows, receipts), pair in zip(cases(), captured, reports, strict=True):
        left, right = pair["unsplit"], pair["split"]
        match_stand(ref / payment.label, payment, left, rows, receipts)
        guests += len(rows)
        images += len(left["images"])
        if not payment.rejected:
            check_fee(case, payment, left, payment.local)
            checks += 1
        if payment.local:
            check_split(case, payment, left, right)
            splits += 1
            pending += int(payment.reserve == 0)
            checks += int(payment.reserve != 0)
        else:
            assert right is None
    assert (checks, splits, pending, guests, images) == (96, 36, 6, 171, 216)
    rejected = reject_changes(case, reports)
    summary = {"gate": "A06", "gate_status": "partial", "observedSplitSettlement": False,
               "stand": {"payments": len(reports), "guestExecutions": guests, "accountSnapshots": images},
               "sdkPreview": {"committed": False, "guestCalls": 30, "preflightFailures": 6},
               "model": {"canonical": False, "splitPredictions": splits, "stoppedBeforeWasm": pending},
               "feeAudits": checks, "rejected": rejected, "missing": "target settlement across a same-DApp split"}
    text = json.dumps(summary, indent=2) + "\n"
    (out / "summary.json").write_text(text)
    print(text, end="")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run with Python assertions enabled")
    main(*map(Path, sys.argv[1:]))
