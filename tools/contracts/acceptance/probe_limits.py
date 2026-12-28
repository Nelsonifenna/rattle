"""Exercise a fixed workload before and after the receiver stops paying rent."""
import hashlib
import json
from pathlib import Path
import sys
import time

from blake3 import blake3
from avm_probe import require
from probe_stand import currencies, read, frame, u

CODE = "d22bea3f15cca423bdeb7b7f7104572d08d4cb3aeb034256ffad0655ca4fbd05"
SELECTION = "1acecafdd73705e132bdce571b617e6a4220ac855f1c7be5cd2dc46b6bb5c3f7"
STATUS = (31, 0, 56, 56, 12, 12)
REFUNDS = (5, 0, 8, 8, 8, 10)
RESERVES = (1, 8, 8, 8, 8, 8)


def check_limits(root):
    for suffix, digest in (
        ("wasm", "a64da34a5428034071add019f188194da133daf307e211b2b2d0f8079caed2b0"),
        ("acab", "3148658a3efb9bfa858ebaca38cdc9f8b3e22c5a13420b2796935f814ca5c496"),
        ("descriptor", "fadab65fe8ab2e48327fe6b52e0c1b753e4340c8059701f4f6e7f771c84d387b"),
    ):
        require(hashlib.sha256((root / f"contract.{suffix}").read_bytes()).hexdigest() == digest,
                f"Wrong limits {suffix}")
    previous = None
    prefix = None
    results = []
    for i, status in enumerate(STATUS, 1):
        peer = read(root, f"{i}-peer")
        sender = bytes.fromhex(read(root, f"{i}-sender")["raw_state"])
        state = bytes.fromhex(peer["raw_state"])
        journal = read(root, f"{i}-journal")
        meta, = (r for r in journal["accounts"] if r["address"] == peer["address"])
        rows = [dict(p.split("=", 1) for p in line.split("\t"))
                for line in (root / f"{i}.tsv").read_text().splitlines()]
        require(len(rows) == (3 if i <= 2 else 2) and all(r["code_hash"] == CODE for r in rows), f"Unexpected guest count at {i}")
        request = frame(rows[0])[2]
        reply = frame(rows[-1])[2]
        receipts = journal["receipts"]
        first, delivery, callback = receipts[-3:]
        reserve = RESERVES[i - 1]
        require(len(receipts) == 2 + 3 * i and (prefix is None or receipts[:-3] == prefix)
                and first == read(root, str(i))["receipt"]
                and first["message_id"] == blake3(b"AVM_EXTERNAL_MESSAGE_ID" + request).hexdigest()
                and callback["message_id"] == blake3(reply).hexdigest()
                and delivery["message_id"] == reply[176:208].hex(), f"Receipt chain differs at {i}")
        # These amounts include the fixed SDK clock jumps in avm-limits.sh.
        charges = ((1004, 0), (1011, 0), (108332, 19004), (1118, 5), (1118, 5), (1118, 3))
        require([int(r["charged_shells"]) for r in receipts[-3:]] == [*charges[i - 1], 0],
                f"Receipt charges differ at {i}")
        prefix = receipts
        require(request[192:-64] == bytes.fromhex(peer["address"].replace(":", ""))
                + reserve.to_bytes(16, "little") and u(request, 16, 16) == 1000
                and u(reply, 16, 16) == 1 and u(reply, 8, 8) == 2
                and reply[48:112] == request[192:256] and reply[112:176] == request[48:112],
                f"Payment or callback differs at {i}")
        require(sender[32] == i and u(sender, 36, 4) == u(reply, 272, 4) == status
                and state[33] == int(i > 1), f"Unexpected state at {i}")
        require(meta["storage_unpaid_tx_count"] == min(max(0, i - 2), 3)
                and (i != 6 or meta == previous), f"Unexpected debt at {i}")
        refund = REFUNDS[i - 1]
        require(currencies(reply[276:]) == ({2: refund} if refund else {}),
                f"Unexpected return at {i}")
        previous = meta
        if i <= 2:
            run = rows[1]
            wire = frame(run)[2]
            require(blake3(wire).hexdigest() == delivery["message_id"]
                    and u(wire, 16, 16) == reserve and currencies(wire[184:]) == {2: 5},
                    f"Wrong receiver input at {i}")
            require(int(run["fuel_budget"]) == RESERVES[i - 1] * 1_000_000 and
                    int(run["vm_status"]) == status and
                    (run["trap_class"] == "out-of-fuel" if i == 1 else run["trap_class"] == "none")
                    and int(run["fuel_used"]) == (1_000_000 if i == 1 else 2_945_945),
                    f"Unexpected meter at {i}")
        results.append({"status": status, "returned": refund, "receiverRan": i <= 2, "debt": meta["storage_due_payment"]})
    replay = read(root, "replay")
    require(replay["status"] == "ok" and replay["receipt_count"] == 20
            and replay["account_state_root"] == journal["account_state_root"], "Replay differs")
    return results


def send_limits(plan, out, addresses, call, deploy, wait, active):
    require(len(set(addresses.values())) == 2, "Expected two accounts")
    initial = {}
    for role, address in addresses.items():
        amount = 10000000 if role == "sender" else 106431
        call("mint-" + role, "shellnet.mint", {"destination": address, "amount": amount,
             "fuel_fee_shells": 1, "method_id": 6078889363790058313}, 100000)
        wait(role, lambda r: r["state"] == "no_code" and r["balances"] == {"2": str(amount)})
        require(deploy(role, False)["address"] == address, "Deploy and quote differ")
        initial[role] = wait(role, active)
    (out / "initial.json").write_text(json.dumps(initial, indent=2) + "\n")
    plan.update(addresses=addresses, calls=[])
    for i, reserve in enumerate(RESERVES, 1):
        if i == 3:
            # Leave more than one minute of storage debt before the last four calls.
            time.sleep(125)
        data = bytes.fromhex(addresses["remote"].replace(":", "")) + reserve.to_bytes(16, "little")
        origin = call(f"limit-{i}", "route.pay", "0x" + data.hex())
        sender = wait("sender", lambda r: active(r) and bytes.fromhex(r["data"])[32] == i)
        peer = wait("remote", lambda r: r["state"] in ("active", "frozen")
                    and bytes.fromhex(r["data"])[33] == int(i > 1)
                    and (i == 6 or r["last_trans_lt"] > initial["remote"]["last_trans_lt"]))
        initial["remote"] = peer
        (out / f"limit-{i}-reads.json").write_text(json.dumps([sender, peer], indent=2) + "\n")
        plan["calls"].append({"originId": origin, "peer": "remote", "reserve": reserve})
        (out / "trial.json").write_text(json.dumps(plan, indent=2) + "\n")


if __name__ == "__main__":
    print(json.dumps(check_limits(Path(sys.argv[1])), indent=2))
