#!/usr/bin/env python3
"""A06. Compare rent payment and refusal on copies of the same four stand states."""
import argparse
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile

from routing import address, balance, currencies, internal, number


def read(path):
    return json.loads(path.read_bytes())


def account(journal, image):
    assert image["status"] == journal["status"] == "ok"
    row, = [r for r in journal["accounts"] if r["address"] == image["address"]]
    assert row["account_hash"] == image["account_hash"]
    return row


def payment(dest, value, reserve, handler):
    return bytes([handler]) + dest + value.to_bytes(16, "little") + reserve.to_bytes(16, "little")


def variants(stage, base):
    meta = account(read(base / "journal.json"), read(base / "receiver.json"))
    assert meta["storage_unpaid_tx_count"] == stage
    timestamp = 1_800_001_001 + stage
    due = (int(meta["storage_due_payment"])
           + meta["canonical_byte_length"] * (timestamp - meta["storage_last_paid"]))
    threshold = due - balance(read(base / "receiver.json"))
    assert threshold > 6
    for reserve in (0, 1, 3, 8):
        for value in (0, 1, 2, 3, 4, 5, threshold - 1, threshold, threshold + 1):
            for handler in (False, True):
                yield f"case-{stage}-{reserve}-{value}-{int(handler)}", timestamp, value, reserve, handler


def payment_collector(root, base, stand, profile):
    sender = read(base / "sender-0.json")["address"]
    local = read(base / "local-0.json")

    def call(state, label, timestamp, value, reserve, handler, *, peer=local, rejected=False):
        dest = root / label
        dest.mkdir()

        def run(name, command, *args, expected=0, **kwargs):
            with (dest / name).open("wb") as stream:
                result = subprocess.run([stand, command, "--state", state, "--wasmtime-profile", profile, *args],
                                        stdout=stream, timeout=30, **kwargs)
            if result.returncode != expected:
                raise ValueError(f"{label} {command} exited {result.returncode}, expected {expected}")
            return result.returncode

        payload = payment(address(peer), value, reserve, handler)
        code = run("call.json", "call", "--address", sender, "--method", "route.pay",
                   "--args-json", json.dumps("0x" + payload.hex()), "--identity", "developer",
                   "--extra-currencies", "", "--fuel-fee-shells", "1000", "--block-time", str(timestamp),
                   "--created-at", str(timestamp), "--expire-at", "1800003600",
                   expected=2 if rejected else 0, stderr=subprocess.PIPE,
                   env=dict(os.environ, AVM_COMBINED_EXECUTION_PATH=str(dest / "messages.tsv"),
                            AVM_MEMORY_REPORT=str(dest / "memory.jsonl")))
        run("receiver.json", "inspect", "--account", peer["address"])
        run("sender.json", "inspect", "--account", sender)
        run("journal.json", "inspect")
        run("replay.json", "replay")
        return code

    return call


def collect(root, stand, profile):
    call = payment_collector(root, root, stand, profile)
    state = Path.cwd() / "state"
    for stage in range(4):
        label = f"base-{stage}"
        call(state, label, 1_800_001_000 + stage if stage else 1_800_000_000, 5, 0, stage > 0)
        for case in variants(stage, root / label):
            with tempfile.TemporaryDirectory() as work:
                copy = Path(work) / "state"
                (shutil.copytree if state.is_dir() else shutil.copyfile)(state, copy)
                call(copy, *case)


def execution_status(row):
    """A trap sets vm_status. A contract can return failure with vm_status zero."""
    status = int(row["vm_status"])
    assert str(status) == row["vm_status"] and 0 <= status < 2**32
    if status:
        return status
    output = bytes.fromhex(row["output"])
    assert output[:4] == b"ACMO"
    return number(output, 4, 4)


def guest_status(row, callback, *, applied):
    """Only a committed result establishes success. A rollback alone gives no error code."""
    status = execution_status(row)
    if status:
        return status
    if callback is not None and callback["status"] != 0:
        return callback["status"]
    return 0 if applied else None


def traces(case, code):
    rows = [dict(pair.split("=", 1) for pair in line.split("\t"))
            for line in (case / "messages.tsv").read_text().splitlines()]
    meter = read(case / "memory.jsonl")
    assert meter["complete"] is True and len(rows) == len(meter["runs"])
    for row, run in zip(rows, meter["runs"]):
        assert row["code_hash"] == run["code_hash"] == code
        assert row["entrypoint"] == run["entrypoint"] == "process_message"
        assert row["result"] == "ok" and run["rejected_growths"] == 0
        assert 0 < int(row["fuel_used"]) <= int(row["fuel_budget"])
    return rows


def receipt_chain(case, prior, now, *, rejected=False):
    replay = read(case / "replay.json")
    assert replay["status"] == "ok" and replay["receipt_count"] == len(now["receipts"])
    for key in ("account_state_root", "registry_root", "cumulative_fee_shells", "accepted_input_count"):
        assert replay[key] == now[key], (case, key)
    assert now["queue"] == {"message_count": 0, "byte_count": 0} and prior["config_hash"] == now["config_hash"]
    assert prior["local_config"] == now["local_config"] and prior["code_blobs"] == now["code_blobs"]
    assert prior["abi_blobs"] == now["abi_blobs"] and prior["identities"] == now["identities"]
    first = len(prior["receipts"])
    assert now["receipts"][:first] == prior["receipts"]
    receipts = now["receipts"][first:]
    assert len(receipts) in ((1,) if rejected else (2, 3))
    assert receipts[0] == read(case / "call.json")["receipt"]
    assert len({r["message_id"] for r in now["receipts"]}) == now["height"] == now["accepted_input_count"]
    total = int(prior["cumulative_fee_shells"])
    for height, receipt in enumerate(receipts, first + 1):
        total += int(receipt["charged_shells"])
        assert receipt["height"] == height and receipt["cumulative_fee_shells"] == str(total)
    for key in ("account_state_root", "registry_root", "cumulative_fee_shells", "height"):
        assert now[key] == receipts[-1][key]
    if len(receipts) == 3:
        assert receipts[2]["charged_shells"] == "0"
    return receipts


def envelope(row, timestamp, actor, state):
    raw = bytes.fromhex(row["input"])
    assert raw[:4] == b"ACMI" and number(raw, 12, 4) == timestamp
    assert raw[156:220] == address(actor) and raw[220:252].hex() == actor["selected_code_id"]
    offset = 262 + 20 * number(raw, 260, 2)
    assert number(raw, offset, 4) == len(state) == 48 and raw[offset+4:offset+52] == state
    size = number(raw, offset+52, 4)
    assert raw[offset+56+size:] == struct.pack("<II", 4, 0)
    return raw[offset+56:offset+56+size]


def replacement(state):
    return b"ACMO" + struct.pack("<IB4xI", 0, 1, 48) + state


def intent(state, dest, value, reserve, handler):
    # ACMO. Exactly one outbound intent with currency 2 and no event or upgrade.
    raw = replacement(state)
    raw += struct.pack("<III", 0, 1, 0) + dest + reserve.to_bytes(16, "little")
    raw += struct.pack("<HI", 1, 2) + value.to_bytes(16, "little") + struct.pack("<QIBI", 1, 1, 1, handler)
    return raw + (struct.pack("<IQ", 0, 2) if handler else b"") + bytes(4)


def observation(case, previous, timestamp, value, reserve, handler):
    prior, sender, peer = previous
    now, new_sender, new_peer = [read(case / name) for name in ("journal.json", "sender.json", "receiver.json")]
    before, after = account(prior, peer), account(now, new_peer)
    payer, paid = account(prior, sender), account(now, new_sender)
    assert paid["storage_last_paid"] == timestamp
    assert all(p["storage_due_payment"] == "0" and p["storage_unpaid_tx_count"] == 0 for p in (payer, paid))
    source, dest = address(sender), address(peer)
    assert source == address(new_sender) and dest == address(new_peer)
    assert source != dest and source[:32] == dest[:32]
    call = read(case / "call.json")
    assert call["status"] == "ok" and call["method"] == "route.pay" and call["events"] == []
    assert call["queue"] == {"before": 0, "after": 0} and call["raw_state"] == new_sender["raw_state"]
    for key in ("selected_code_id", "abi_hash"):
        assert len({a[key] for a in (sender, peer, new_sender, new_peer, call)}) == 1
    receipts = receipt_chain(case, prior, now)
    sender_rent = payer["canonical_byte_length"] * (timestamp - payer["storage_last_paid"])
    assert int(receipts[0]["charged_shells"]) == sender_rent + 1001 + reserve + int(handler)
    rows = traces(case, now["code_blobs"][0]["hash"])
    assert now["counters"]["message_executor_calls"] - prior["counters"]["message_executor_calls"] == len(rows)
    assert len(rows) in (1 + handler, 2 + handler)
    assert execution_status(rows[0]) == 0
    sent = bytearray.fromhex(sender["raw_state"])
    external = envelope(rows[0], timestamp, sender, sent)
    assert external[:8] == struct.pack("<BBHI", 1, 1, 0, 97)
    assert number(external, 8, 8) == int(call["method_id"], 16) and number(external, 16, 16) == 1000
    assert number(external, 40, 4) == timestamp and external[48:112] == source and external[112:144] == sent[:32]
    assert external[192:-64] == payment(dest, value, reserve, handler)
    sent[32] = 1
    sent[33] += 1
    assert int(rows[0]["fuel_budget"]) == 1_000_000_000
    assert rows[0]["output"] == call["raw_executor_output"]
    assert bytes.fromhex(rows[0]["output"]) == intent(sent, dest, value, reserve, handler)
    received = bytearray.fromhex(peer["raw_state"])
    guest = callback = None
    ran = len(rows) == 2 + handler
    if ran:
        row = rows[1]
        request = internal(row)
        assert request == envelope(row, timestamp, peer, received)
        assert request[1] == (4 if handler else 0) and number(request, 8, 8) == 1
        assert number(request, 2, 2) == number(request, 4, 4) == 1
        assert request[48:112] == source and request[112:176] == dest
        assert number(request, 16, 16) == reserve and request[-1:] == b"\x01"
        if handler:
            assert number(request, 176, 8) == 2
        assert currencies(request[184 if handler else 176:-1]) == {2: value}
        assert int(row["fuel_budget"]) == 1_031_871_955
        received[34] += 1
    if handler:
        assert len(receipts) == 3 and int(rows[-1]["fuel_budget"]) == 1_000_000
        assert execution_status(rows[-1]) == 0
        reply = internal(rows[-1])
        assert reply == envelope(rows[-1], timestamp, sender, sent) and number(reply, 16, 16) == 1
        assert reply[1] == 1 and number(reply, 8, 8) == 2
        assert reply[48:112] == dest and reply[112:176] == source
        assert reply[176:208].hex() == receipts[1]["message_id"] and reply[208:272] == source
        assert number(reply, 4, 4) == 0 and number(reply, 2, 2) * 20 == len(reply) - 276
        returned = currencies(reply[276:])
        assert set(returned) <= {2}
        callback = {"status": number(reply, 272, 4), "shells": str(returned[2]) if returned else None}
        sent[35] += 1
        sent[36:40] = reply[272:276]
        assert bytes.fromhex(rows[-1]["output"]) == replacement(sent) + bytes(16)
    assert sent == bytes.fromhex(new_sender["raw_state"])
    committed = bytes.fromhex(new_peer["raw_state"])
    if ran:
        # This receiver increments its counter on every successful delivery.
        status = guest_status(rows[1], callback, applied=committed == received)
        assert status == 0, (case, status)
        assert bytes.fromhex(rows[1]["output"]) == replacement(received) + bytes(16)
        guest = {"status": status, "fuel": rows[1]["fuel_used"]}
    else:
        assert committed == received
    if before["storage_unpaid_tx_count"] == 3 and guest is None:
        assert before == after and peer == new_peer
        returned = balance(new_sender) - balance(sender) + int(receipts[0]["charged_shells"]) + value
        assert len(receipts) == 2 + int(handler or returned > 0)
    else:
        assert after["storage_last_paid"] == timestamp
        assert len(receipts) == 2 + int(handler or guest is None)

    def totals(old, new, receipt):
        assert {k: v for k, v in old["balances"].items() if k != "2"} == {
            k: v for k, v in new["balances"].items() if k != "2"}
        return {"address": address(old).hex(), "before": str(balance(old)),
                "after": str(balance(new)), "charged": receipt["charged_shells"]}

    evidence = {
        "schema": "wc/stand-rent/1", "profile": "avm-local-stand-0.7.7",
        "sender": totals(sender, new_sender, receipts[0]),
        "senderFees": {"external": str(number(external, 16, 16)),
                       "billableBytes": str(payer["canonical_byte_length"]),
                       "elapsedSeconds": str(timestamp - payer["storage_last_paid"])},
        "receiver": totals(peer, new_peer, receipts[1]),
        "value": str(value), "prepaid": str(reserve), "callbackRequested": handler,
        "storage": {"debtBefore": before["storage_due_payment"], "debtAfter": after["storage_due_payment"],
                    "unpaidBefore": before["storage_unpaid_tx_count"], "unpaidAfter": after["storage_unpaid_tx_count"],
                    "billableBytes": str(before["canonical_byte_length"]),
                    "elapsedSeconds": str(timestamp - before["storage_last_paid"])},
        "guest": guest, "callback": callback,
    }
    return evidence, (now, new_sender, new_peer)


def compare(obs, result):
    """Reconstruct transfers and rent independently from both stand balances."""
    sender, receiver, storage = obs["sender"], obs["receiver"], obs["storage"]
    value, reserve = int(obs["value"]), int(obs["prepaid"])
    due = int(storage["debtBefore"]) + int(storage["billableBytes"]) * int(storage["elapsedSeconds"])
    returned = int(sender["after"]) - int(sender["before"]) + int(sender["charged"]) + value
    available = int(receiver["before"]) + value
    ran = obs["guest"] is not None
    frozen = storage["unpaidAfter"] == 3
    assert ran == (available >= due)
    assert int(result["rentDue"]) == due and result["frozen"] is frozen
    assert int(result["receiverFuel"]) == (int(obs["guest"]["fuel"]) if ran else 0)
    assert result["expectedStatus"] == (0 if ran else 12 if frozen else 56)
    assert result["callbackStatus"] == (obs["callback"]["status"] if obs["callback"] else None)
    assert int(result["senderRent"]) == int(sender["charged"]) - reserve - 1001 - int(obs["callbackRequested"])
    assert result["deliveryFee"] == "1" and result["callbackFee"] == str(int(obs["callbackRequested"]))
    assert result["externalFee"] == obs["senderFees"]["external"] == "1000"
    assert int(result["returned"]) == returned
    if ran:
        assert int(receiver["after"]) == available + reserve - due
        assert int(result["rentPaid"]) == due and returned == 0
    elif storage["unpaidBefore"] == 3:
        fee = min(value + reserve, 3)
        assert int(result["rejectionFee"]) == fee and int(result["rentPaid"]) == 0
        assert returned + fee + int(result["burnedReserve"]) == value + reserve
    else:
        assert int(result["rentPaid"]) == available == due - int(storage["debtAfter"])
        assert returned + int(result["burnedReserve"]) == reserve


def check_guest(root):
    driver = os.environ.get("WC_DRIVER", Path(__file__).resolve().parents[1] / "target/debug/rattle-contract")
    previous = [read(root / name) for name in ("journal-0.json", "sender-0.json", "local-0.json")]
    config = previous[0]["local_config"]
    assert config["max_message_execution_fuel"] == 1_031_871_955
    assert config["storage_price_per_byte_second"] == "1" and config["fuel_per_shell"] == 1_000_000
    assert config["storage_unpaid_tx_freeze_threshold"] == 3 and config["storage_unfreeze_requires_full_due_payment"]
    inspected = subprocess.check_output([driver, "inspect", "--target", "acki-avm-v2",
                                         "--wasm", root / "contract.wasm", "--acab", root / "contract.acab",
                                         "--descriptor", root / "contract.descriptor"], timeout=30)
    triple = json.loads(inspected)["triple"]
    journal, sender, _ = previous
    assert triple["executionMode"] == 0 and triple["acabAvmAbiBlake3"] == sender["abi_hash"]
    assert triple["wasmBlake3"] == journal["code_blobs"][0]["hash"]
    selection, = [r["value"] for r in journal["registry_entries"] if r["key"] == "02" + sender["selected_code_id"]]
    assert selection[128:256] == triple["wasmBlake3"] + triple["descriptorBlake3"]
    return driver, previous


def check(root, fresh):
    driver, previous = check_guest(root)

    def audit(case, obs):
        if fresh:
            (case / "rent.json").write_text(json.dumps(obs, indent=2) + "\n")
        else:
            assert read(case / "rent.json") == obs
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "rent.json"
            path.write_text(json.dumps(obs))
            result = subprocess.run([driver, "audit", "resources", "--evidence", path], capture_output=True, timeout=30)
        reply = json.loads(result.stdout)
        assert result.returncode == reply["exit"] == 0, (case, reply)
        assert reply["runtimeAdmission"] == "not-run" and reply["implementationEquivalence"] == "not-proved"
        findings = reply["findings"]
        assert findings["resource_execution"] == "not-established"
        compare(obs, findings)
        return findings

    count = 0
    for stage in range(4):
        base = root / f"base-{stage}"
        baseline, previous = observation(base, previous, 1_800_001_000 + stage if stage else 1_800_000_000, 5, 0, stage > 0)
        assert audit(base, baseline)["expectedStatus"] == (0, 56, 56, 12)[stage]
        for label, timestamp, value, reserve, handler in variants(stage, base):
            case = root / label
            obs, _ = observation(case, previous, timestamp, value, reserve, handler)
            audit(case, obs)
            count += 1
    assert count == len(list(root.glob("case-*"))) == 288
    print(f"Checked {count} local deliveries and four setup calls")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--collect", nargs=2, metavar=("STAND", "PROFILE"))
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Run with Python assertions enabled")
    root = args.evidence.resolve()
    if args.collect:
        collect(root, *args.collect)
    check(root, bool(args.collect))


if __name__ == "__main__":
    main()
