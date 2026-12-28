#!/usr/bin/env python3
"""Check saved local AVM probe calls against the public payment projection."""

from pathlib import Path
import json
import struct
import sys

from blake3 import blake3
from avm_probe import Account, predict, require
from routing import address, balance

def read(root, name):
    return json.loads((root / f"{name}.json").read_bytes())

def u(data, offset, width):
    require(offset >= 0 and width > 0 and len(data) >= offset + width,
            "Truncated AVM frame integer")
    return int.from_bytes(data[offset:offset + width], "little")

def frame(row):
    """Decode the shared ACMI frame and return raw input, state and wire bytes."""
    raw = bytes.fromhex(row["input"])
    require(raw[:4] == b"ACMI", "Expected ACMI executor input")
    offset = 262 + 20 * u(raw, 260, 2)
    size = u(raw, offset, 4)
    require(size == 48, "Expected a 48-byte account state")
    state = raw[offset + 4:offset + 52]
    length = u(raw, offset + 52, 4)
    start = offset + 56
    wire = raw[start:start + length]
    require(len(wire) == length and raw[start + length:] == struct.pack("<II", 4, 0),
            "Truncated AVM frame or unexpected trailer")
    return raw, state, wire

def currencies(data):
    require(len(data) % 20 == 0, "Partial currency entry")
    pairs = [(u(data, i, 4), u(data, i + 4, 16)) for i in range(0, len(data), 20)]
    keys = [key for key, _ in pairs]
    require(keys == sorted(set(keys)), "Unordered or duplicate currency IDs")
    return dict(pairs)

def trace(root, name):
    rows = []
    for line in (root / f"{name}.tsv").read_text().splitlines():
        row = {}
        for item in line.split("\t"):
            key, sep, value = item.partition("=")
            require(sep and key and key not in row, f"Malformed {name} trace row")
            row[key] = value
        rows.append(row)
    meter = json.loads((root / f"{name}-memory.jsonl").read_bytes())
    require(meter.get("complete") is True and len(rows) == len(meter.get("runs", [])),
            f"{name}: incomplete/mismatched execution trace")
    for row, run in zip(rows, meter["runs"], strict=True):
        require(row["entrypoint"] == "process_message" and row["result"] == "ok"
                and int(row["vm_status"]) == 0 and row["trap_class"] == "none",
                f"{name}: VM execution failed")
        require(0 < int(row["fuel_used"]) <= int(row["fuel_budget"])
                and row["code_hash"] == run["code_hash"] and run["rejected_growths"] == 0,
                f"{name}: fuel or memory evidence differs")
    return rows

def replacement(state):
    return b"ACMO" + struct.pack("<IB4xI", 0, 1, 48) + state

def failed(code):
    return b"ACMO" + struct.pack("<I", code) + bytes(17)

def intent(state, destination, mode, reserve):
    raw = replacement(state)
    raw += struct.pack("<III", 0, 1, 0) + destination + reserve.to_bytes(16, "little")
    raw += struct.pack("<HI", 1, 2) + (5).to_bytes(16, "little")
    return raw + struct.pack("<QIBI", 1, 1, mode, 1) + struct.pack("<IQ", 0, 2) + bytes(4)

def actor(snapshot, journal):
    meta, = (item for item in journal["accounts"] if item["address"] == snapshot["address"])
    raw = bytes.fromhex(snapshot["raw_state"])
    require(len(raw) == 48 and set(map(int, snapshot["balances"])) <= {2},
            "Invalid initial probe actor")
    return {"address": snapshot["address"], "ownerId": raw[:32].hex(),
            "balance": str(balance(snapshot)), "lastPaid": meta["storage_last_paid"]}

def check_account(model, snapshot, selection, abi_hash, label):
    require(snapshot["address"] == model.address and snapshot["status"] == "ok"
            and snapshot["selected_code_id"] == selection
            and snapshot["abi_hash"] == abi_hash, f"{label}: account identity changed")
    raw = bytes.fromhex(snapshot["raw_state"])
    image_hash, image_balances = model.image()
    require(raw == bytes(model.state), f"{label}: projected state differs")
    require(snapshot["account_hash"] == image_hash, f"{label}: projected account hash differs")
    require(snapshot["balances"] == {"2": image_balances[0]["amount"]},
            f"{label}: projected SHELL balance differs")

def check(root: Path, boundaries: bool = False) -> dict:
    root = Path(root)
    initial = read(root, "initial-journal")
    require(initial["status"] == "ok" and initial["queue"] == {"byte_count": 0, "message_count": 0},
            "Initial journal is not clean")
    snapshots = {name: read(root, f"prior-{name}") for name in ("sender", "local", "remote")}
    selection, = {item["selected_code_id"] for item in snapshots.values()}
    abi_hash, = {item["abi_hash"] for item in snapshots.values()}
    code = blake3((root / "contract.wasm").read_bytes()).hexdigest()
    require(blake3(b"AVM_ABI" + (root / "contract.acab").read_bytes()).hexdigest() == abi_hash,
            "Probe ABI differs from the selected code")
    sender_id, local_id, remote_id = (address(snapshots[n]) for n in ("sender", "local", "remote"))
    require(sender_id[:32] == local_id[:32] != remote_id[:32] and local_id[32:] == remote_id[32:],
            "Expected same- and cross-DApp peers with one account ID")
    models = {name: Account(actor(snap, initial), bytes.fromhex(selection))
              for name, snap in snapshots.items()}
    for name in models:
        require(bytes(models[name].state) == bytes.fromhex(snapshots[name]["raw_state"]),
                f"Initial {name} state is not the projection start")
        check_account(models[name], snapshots[name], selection, abi_hash, f"prior {name}")

    owner = bytes.fromhex(json.loads((root / "init.json").read_bytes())["identities"]["developer"])
    require(len(owner) == 32, "Invalid developer identity")
    previous_journal = initial
    outcomes = []
    for route, peer_name in (("same", "local"), ("cross", "remote")):
        peer = models[peer_name]
        dest = address(snapshots[peer_name])
        sender = models["sender"]
        for mode in range(1, 5):
            name = f"{route}-{mode}"
            reserve = 8
            if boundaries:
                reserve = (0, 1, 1031, 1032)[mode - 1]
                if route == "cross" and mode == 1:
                    reserve = 1
            rows = trace(root, name)
            require(len(rows) == 3 and all(row["code_hash"] == code for row in rows),
                    f"{name}: expected three executions of the same probe")
            remote_budget = (1_031_871_955 if route == "same"
                             else min(reserve * 1_000_000, 1_031_871_955))
            budgets = [1_000_000_000, remote_budget, 1_000_000]
            require([int(row["fuel_budget"]) for row in rows] == budgets, f"{name}: fuel budgets differ")
            raw, before_state, ext = frame(rows[0])
            require(raw[156:220] == sender_id and raw[220:252].hex() == selection
                    and before_state == sender.state,
                    f"{name}: external caller/code differs")
            require(ext[:8] == struct.pack("<BBHI", 1, 1, 0, 97)
                    and u(ext, 8, 8) == 0x03B5A44A0796F22F and u(ext, 16, 16) == 1000
                    and ext[48:112] == sender_id and ext[112:144] == owner,
                    f"{name}: external message framing/caller differs")
            payment = ext[192:-64]
            require(len(payment) == 97 and payment[0] == mode and payment[1:65] == dest
                    and int.from_bytes(payment[65:81], "little") == 5
                    and int.from_bytes(payment[81:97], "little") == reserve,
                    f"{name}: route.pay argument differs")
            call = read(root, f"{name}-call")
            journal = read(root, f"{name}-journal")
            replay = read(root, f"{name}-replay")
            receipts = journal["receipts"]
            prior_receipts = previous_journal["receipts"]
            added = receipts[len(prior_receipts):]
            require(receipts[:len(prior_receipts)] == prior_receipts and len(added) == 3,
                    f"{name}: receipt prefix/append differs")
            call_id = added[0]["message_id"]
            require(call.get("status") == "ok" and call.get("method") == "route.pay"
                    and call.get("events") == [] and call.get("queue") == {"before": 0, "after": 0}
                    and call.get("receipt") == added[0], f"{name}: external call differs")
            ids = [call_id, added[1]["message_id"], added[2]["message_id"]]
            require(blake3(b"AVM_EXTERNAL_MESSAGE_ID" + ext).hexdigest() == ids[0],
                    f"{name}: external message ID differs from wire")

            request_raw, request_state, request = frame(rows[1])
            callback_raw, callback_state, callback = frame(rows[2])
            require(request_raw[156:220] == dest and callback_raw[156:220] == sender_id,
                    f"{name}: internal caller differs")
            require(blake3(request).hexdigest() == ids[1] and blake3(callback).hexdigest() == ids[2],
                    f"{name}: internal message ID differs from wire")
            status = 1601 if mode in (2, 4) else 0
            handler = 1602 if mode in (3, 4) else 0
            require(request[:8] == struct.pack("<BBHI", 0, 4, 1, 1) and u(request, 8, 8) == 1
                    and request[48:112] == sender_id
                    and request[112:176] == dest and u(request, 176, 8) == 2
                    and currencies(request[184:-1]) == {2: 5} and u(request, 16, 16) == reserve
                    and request[-1] == mode,
                    f"{name}: payment/callback intent wire differs")
            require(request_state == bytes(peer.state), f"{name}: peer input state differs")
            require(u(bytes.fromhex(rows[1]["output"]), 4, 4) == status,
                    f"{name}: remote execution status differs")
            require(callback[:2] == bytes([0, 1]) and u(callback, 4, 4) == 0
                    and u(callback, 8, 8) == 2 and u(callback, 16, 16) == 1
                    and callback[48:112] == dest and callback[112:176] == sender_id
                    and callback[176:208] == bytes.fromhex(ids[1])
                    and callback[208:272] == sender_id and u(callback, 272, 4) == status,
                    f"{name}: callback wire/status differs")
            refund = currencies(callback[276:])
            remote_charge = int(route == "cross")
            require(refund == ({2: 5 + reserve - remote_charge} if status else {})
                    and u(callback, 2, 2) * 20 == len(callback) - 276,
                    f"{name}: returned reserve/SHELL differs")
            require([int(receipt["charged_shells"]) for receipt in added] ==
                    [1002 + remote_charge + reserve, 0, 0],
                    f"{name}: exact receipt charges differ")

            projected = predict({"times": [1_800_000_000] * 3, "mode": mode,
                                 "messageId": ids[1], "originId": ids[0]}, sender, peer,
                                reserve=reserve)
            sender_after = read(root, f"{name}-sender")
            peer_after = read(root, f"{name}-peer")
            check_account(sender, sender_after, selection, abi_hash, f"{name} sender")
            check_account(peer, peer_after, selection, abi_hash, f"{name} peer")
            middle = bytearray(before_state)
            middle[32] = mode
            middle[33] += 1
            require(callback_state == bytes(middle), f"{name}: callback frame state differs")
            require(bytes.fromhex(rows[0]["output"]) == intent(bytes(middle), dest, mode, reserve),
                    f"{name}: external intent/callback output differs")
            expected_request = failed(status) if status else replacement(bytes(peer.state)) + bytes(16)
            require(bytes.fromhex(rows[1]["output"]) == expected_request,
                    f"{name}: remote result bytes differ")
            expected_callback = failed(handler) if handler else replacement(bytes(sender.state)) + bytes(16)
            require(bytes.fromhex(rows[2]["output"]) == expected_callback,
                    f"{name}: callback handler output differs")
            require(journal["queue"] == {"byte_count": 0, "message_count": 0}
                    and journal["height"] == len(receipts) == journal["accepted_input_count"],
                    f"{name}: journal queue/receipt totals differ")
            require(replay["status"] == "ok" and replay["receipt_count"] == len(receipts),
                    f"{name}: replay status/count differs")
            for field in ("account_state_root", "registry_root", "cumulative_fee_shells", "accepted_input_count"):
                require(replay[field] == journal[field], f"{name}: journal/replay {field} differs")
            outcomes.append({"case": name, "paymentStatus": status, "handlerStatus": handler,
                             "refundShells": str(refund.get(2, 0)),
                             "predictedSenderBalance": str(sender.balance),
                             "predictedPeerBalance": str(peer.balance),
                             "projection": projected["changes"]})
            previous_journal = journal
    result = {"verified": len(outcomes), "finalReceipts": previous_journal["height"], "cases": outcomes}
    if boundaries:
        result["boundaryReserves"] = {"same": [0, 1, 1031, 1032],
                                      "cross": [1, 1, 1031, 1032]}
    return result

if __name__ == "__main__":
    if len(sys.argv) not in (2, 3) or (len(sys.argv) == 3 and sys.argv[2] != "--boundaries"):
        raise SystemExit("Usage: probe_stand.py OUT [--boundaries]")
    result = check(Path(sys.argv[1]), boundaries=len(sys.argv) == 3)
    print(json.dumps(result, sort_keys=True))
