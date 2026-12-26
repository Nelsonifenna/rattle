#!/usr/bin/env python3
"""A06. Check both routes from the same funded accounts and signed payments."""
import argparse
from dataclasses import dataclass
from itertools import product
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from rent import (account, check_guest, envelope, execution_status, intent, payment,
                  payment_collector, read, receipt_chain, traces)
from routing import address, balance, currencies, internal, number

NOW = 1_800_000_000
CAP = 1_031_871_955
PROFILE_HASH = "45879efb998de56e97c7597be3e2589961218f2782429b6daa437f2e457fcd90"


@dataclass(frozen=True)
class Payment:
    local: bool
    reserve: int
    handler: bool
    value: int

    @property
    def label(self):
        route = "local" if self.local else "remote"
        return f"{route}-{self.reserve}-{int(self.handler)}-{self.value}"

    @property
    def rejected(self):
        return not self.local and self.reserve == 0


def cases():
    # 1,031 and 1,032 straddle the per-message FUEL cap.
    for fields in product((True, False), (0, 1, 3, 8, 1031, 1032), (False, True), (1, 5, 1000)):
        yield Payment(*fields)


def collect(root, stand, profile):
    state = Path.cwd() / "state"
    base = root / "base"
    call = payment_collector(root, base, stand, profile)
    peers = {True: read(base / "local-0.json"), False: read(base / "receiver-0.json")}
    for case in cases():
        with tempfile.TemporaryDirectory() as work:
            copy = Path(work) / "state"
            (shutil.copytree if state.is_dir() else shutil.copyfile)(state, copy)
            code = call(copy, case.label, NOW, case.value, case.reserve, case.handler,
                        peer=peers[case.local], rejected=case.rejected)
        (root / case.label / "call.exit").write_text(f"{code}\n")


def observe(folder, case, prior, sender, peer):
    now, call, paid, received = [read(folder / name) for name in
                                 ("journal.json", "call.json", "sender.json", "receiver.json")]
    for initial, final in ((sender, paid), (peer, received)):
        assert address(initial) == address(final)
        assert initial["selected_code_id"] == final["selected_code_id"] == sender["selected_code_id"]
        assert initial["abi_hash"] == final["abi_hash"] == sender["abi_hash"]
        for state, image in ((prior, initial), (now, final)):
            meta = account(state, image)
            assert meta["storage_last_paid"] == NOW and meta["storage_due_payment"] == "0"
            assert meta["storage_unpaid_tx_count"] == 0
    assert now["dapp_id"] == prior["dapp_id"]
    receipts = receipt_chain(folder, prior, now, rejected=case.rejected)
    rows = traces(folder, prior["code_blobs"][0]["hash"])
    assert len(rows) == len(receipts) == (1 if case.rejected else 2 + case.handler)
    assert now["counters"]["message_executor_calls"] - prior["counters"]["message_executor_calls"] == len(rows)
    assert all(execution_status(row) == 0 for row in rows)
    assert all(r["charged_shells"] == "0" for r in receipts[1:])
    assert int((folder / "call.exit").read_text()) == (2 if case.rejected else 0)
    fee = int(receipts[0]["charged_shells"])
    target, state = address(peer), bytearray.fromhex(sender["raw_state"])
    wire = envelope(rows[0], NOW, sender, state)
    assert number(wire, 8, 8) == 0x03b5a44a0796f22f and number(wire, 16, 16) == 1000
    assert wire[192:-64] == payment(target, case.value, case.reserve, case.handler)
    state[32] = 1
    state[33] += 1
    assert int(rows[0]["fuel_budget"]) == 1_000_000_000
    assert bytes.fromhex(rows[0]["output"]) == intent(state, target, case.value, case.reserve, case.handler)
    if case.rejected:
        assert call["status"] == "error" and call["error"] == "execution_failed"
        assert call["state_committed"] is True and call["status_code"] == 58
        assert paid["raw_state"] == sender["raw_state"] and received == peer
        assert balance(sender) - balance(paid) == fee == 1001
    else:
        assert call["status"] == "ok" and call["method"] == "route.pay" and call["events"] == []
        assert call["queue"] == {"before": 0, "after": 0} and call["raw_state"] == paid["raw_state"]
        assert call["raw_executor_output"] == rows[0]["output"]
        assert fee == 1001 + case.reserve + case.handler + (not case.local)
        assert balance(sender) - balance(paid) == fee + case.value
        request = internal(rows[1])
        assert request[1] == 4 * case.handler and request[48:176] == address(sender) + target
        assert number(request, 16, 16) == case.reserve and request[-1:] == b"\x01"
        assert currencies(request[184 if case.handler else 176:-1]) == {2: case.value}
        assert int(rows[1]["fuel_budget"]) == (CAP if case.local else min(CAP, case.reserve * 1_000_000))
        assert balance(received) - balance(peer) == case.value + case.reserve - (not case.local)
        if case.handler:
            callback = internal(rows[2])
            assert int(rows[2]["fuel_budget"]) == 1_000_000 and callback[48:176] == target + address(sender)
            assert callback[176:208].hex() == receipts[1]["message_id"] and number(callback, 272, 4) == 0
    return wire.hex(), rows, receipts


def controls(root):
    _, (prior, sender, local) = check_guest(root / "base")
    remote = read(root / "base/receiver-0.json")
    assert address(local)[:32] == address(sender)[:32] != address(remote)[:32]
    assert address(local)[32:] == address(remote)[32:] != address(sender)[32:]
    assert {p.name for p in root.iterdir() if p.name.startswith(("local-", "remote-"))} == {
        case.label for case in cases()}
    return [observe(root / case.label, case, prior, sender, local if case.local else remote)
            for case in cases()]


def vector(case, receiver):
    """Keep the original guest input and expected output. Change only the budget and payment."""
    payment_info = dict(route="paid", reserve_shells=str(case.reserve),
                        remainder="callback" if case.handler else "burn")
    return dict(receiver, output_cap=int(receiver["output_cap"]), vm_status=int(receiver["vm_status"]),
                fuel_budget=min(CAP, case.reserve * 1_000_000), memory_payment=payment_info)


def previews(root, captured, commands=None):
    # Keep expected preflight failures apart from executions, including their process exits.
    for funded, name, size in [(True, "paid", 30), (False, "zero", 6)]:
        rows = [vector(c, trace[1]) for c, (_, trace, _) in zip(cases(), captured, strict=True)
                if c.local and bool(c.reserve) == funded]
        assert len(rows) == size
        vectors, result, status = (root / f"{name}.{suffix}" for suffix in ("jsonl", "json", "exit"))
        if commands:
            stand, profile, manifest = commands
            vectors.write_text("".join(json.dumps(row) + "\n" for row in rows))
            with result.open("wb") as stream:
                run = subprocess.run([stand, "check-contract-tests", "--wasm", root / "base/contract.wasm",
                                      "--tests", vectors, "--manifest-path", manifest,
                                      "--wasmtime-profile", profile, "--memory-payment"],
                                     stdout=stream, timeout=120)
            status.write_text(f"{run.returncode}\n")
        assert int(status.read_text()) == (0 if funded else 2)
        assert [json.loads(line) for line in vectors.read_text().splitlines()] == rows
        data = read(result)
        assert data["passed"] is funded and data["test_calls"] == size
        assert data["failed"] == data["rejected_growths"] == 0 and data["failures"] == []
        preview = data["memory_payment_preview"]
        assert preview["canonical_effects_committed"] is False
        assert preview["wasmtime_profile_hash"] == PROFILE_HASH
        assert preview["payment_failed"] == (0 if funded else size)
        for i, (row, receipt) in enumerate(zip(rows, preview["receipts"], strict=True)):
            assert receipt["case"] == i and receipt["entrypoint"] == row["entrypoint"]
            assert receipt["compute_fuel_budget"] == row["fuel_budget"]
            terms, pay = row["memory_payment"], receipt["memory_payment"]
            assert pay["route"] == "paid" and pay["reserve_shells"] == terms["reserve_shells"]
            assert pay["remaining_reserve_to"] == terms["remainder"]
            assert pay["preflight_passed"] is pay["payment_sufficient"] is pay["guest_effects_allowed"] is funded
            assert pay["initial_pages"] == 1 and pay["memory_page_price"] == 1753
            assert pay["fuel_per_shell"] == 1_000_000
            assert pay["vm_status"] == (0 if funded else 56)
            assert pay["guest_vm_status"] == (0 if funded else None)
            assert pay["compute_fuel_used"] == (int(row["fuel_used"]) if funded else 0)
            assert pay["pages_at_end"] == (2 if funded else None)
            assert pay["memory_fee_units"] == ("3506" if funded else None)
            assert int(pay["total_charged_shells"]) == int(funded)
            assert int(pay["remaining_reserve_shells"]) == int(terms["reserve_shells"]) - int(funded)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--collect", nargs=3, metavar=("STAND", "PROFILE", "MANIFEST"))
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Run with Python assertions enabled")
    root = args.evidence.resolve()
    if args.collect:
        collect(root, *args.collect[:2])
    captured = controls(root)
    previews(root, captured, args.collect)
    print(f"Checked {len(captured)} payments, 30 paid guest replays and six preflight failures")


if __name__ == "__main__":
    main()
