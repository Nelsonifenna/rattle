#!/usr/bin/env python3
"""A06. Check the SDK route result and meter without claiming a committed split."""
import hashlib
import json
from pathlib import Path
import sys
from routing import address, balance, currencies, internal, number


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check(source, out):
    request = (out / "request.bin").read_bytes()
    mask = (out / "mask.bin").read_bytes()
    local, sender_thread, receiver_thread, bit = map(int, (out / "routes.txt").read_text().split())
    sender = address(json.loads((source / "sender-0.json").read_bytes()))
    receiver = address(json.loads((source / "local-0.json").read_bytes()))
    require((local, sender_thread, receiver_thread) == (1, 1, 2), "Wrong SDK routing result")
    require(request[48:112] == sender and request[112:176] == receiver, "Wrong endpoints")
    require(sender[:32] == receiver[:32] and sender != receiver, "Expected same DApp")
    require(len(mask) == 64 and mask[:32] == b"\xff" * 32 and 0 <= bit < 32, "Invalid mask")
    require(sum(v.bit_count() for v in mask[32:]) == 1, "Expected one split bit")
    require((sender[32 + bit] ^ receiver[32 + bit]) & mask[32 + bit], "Rule did not split")
    reserve = number(request, 16, 16)
    value = currencies(request[184:-1])
    paid = json.loads((source / "paid.jsonl").read_bytes())
    require(internal(paid) == request and reserve == 8 and value == {2: 5, 7: 11}, "Wrong paid bytes")
    preview = json.loads((source / "paid.json").read_bytes())["memory_payment_preview"]
    pay = preview["receipts"][0]["memory_payment"]
    require(not preview["canonical_effects_committed"], "Preview cannot prove settlement")
    require(pay["route"] == "paid" and pay["vm_status"] == 0, "Paid guest failed")
    require(pay["fuel_per_shell"] == 1_000_000 and pay["memory_page_price"] == 1753, "Changed meter")
    cost = (pay["compute_fuel_used"] + pay["pages_at_end"] * 1753 + 999_999) // 1_000_000
    require(cost == int(pay["total_charged_shells"]) == 1, "Wrong paid cost")
    require(reserve - cost == int(pay["remaining_reserve_shells"]), "Reserve imbalance")

    def change(actor, i, currency):
        def read(n):
            return balance(json.loads((source / f"{actor}-{n}.json").read_bytes()), currency)
        return read(i) - read(i - 1)

    for actor, i, fee in [("local", 1, 0), ("receiver", 2, cost)]:
        require(change(actor, i, 2) == value[2] + reserve - fee, "Unexpected receiver charge")
        require(change(actor, i, 7) == value[7], "Transferred currency differs")
    return {"view": "controlled SDK address rules", "messageSha256": hashlib.sha256(request).hexdigest(),
            "before": [local, local], "after": [sender_thread, receiver_thread],
            "meter": {"fuel": pay["compute_fuel_used"], "pages": pay["pages_at_end"]},
            "paidGuest": {"status": pay["vm_status"], "cost": str(cost)},
            "protocolExpectation": {"payer": "sender", "reserve": str(reserve),
                                    "receiverRemainder": str(reserve - cost), "value": value},
            "observedSplitSettlement": False, "standControls": ["same-DApp", "cross-DApp"]}


if __name__ == "__main__":
    print(json.dumps(check(Path(sys.argv[1]), Path(sys.argv[2]))))
