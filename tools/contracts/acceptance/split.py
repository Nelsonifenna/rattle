#!/usr/bin/env python3
"""A06. Check the SDK route result and meter without claiming a committed split."""
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from routing import address, balance, currencies, internal, number


def require(ok, message):
    if not ok:
        raise ValueError(message)


def audit(data, status):
    driver = os.environ.get("WC_DRIVER", Path(__file__).resolve().parents[1] / "target/debug/rattle-contract")
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / "route.json"
        path.write_text(json.dumps(data))
        run = subprocess.run([driver, "audit", "resources", "--evidence", path], capture_output=True, timeout=30)
    reply = json.loads(run.stdout)
    require(run.returncode == reply["exit"] == status, (status, reply))
    return reply


def routes(data, sender, receiver):
    require(len(data) == 216, "Expected two routing views")
    for i, start in enumerate((0, 108), 1):
        row = data[start:start+108]
        view = row[:32]
        epoch = number(row, 32, 8)
        require(view == bytes([i]) * 32 and epoch == i, "Wrong SDK view")
        require(row[40:74] == bytes([1]) * 34 and row[74:] == bytes([i]) * 34, "Wrong SDK threads")
        yield {"sender": {"view": view.hex(), "epoch": str(epoch), "address": sender.hex(), "thread": row[40:74].hex()},
               "receiver": {"view": view.hex(), "epoch": str(epoch), "address": receiver.hex(), "thread": row[74:].hex()},
               "message": "ordinary-internal", "mode": "MessageIsolated"}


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
    require(preview["canonical_effects_committed"] is False, "Expected an uncommitted SDK preview")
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
    first, second = routes((out / "views.bin").read_bytes(), sender, receiver)
    observed = {"schema": "wc/ordinary-fee/1", "routing": first, "local_free": True,
                "prepaid": str(reserve), "used": str(pay["compute_fuel_used"]), "pages": str(pay["pages_at_end"]),
                "page_price": str(pay["memory_page_price"]), "fuel_per_unit": str(pay["fuel_per_shell"]),
                "message_cap": "1031871955", "ordinary_success": True, "callback_requested": True,
                "charged": "0", "receiver": str(change("local", 1, 2) - value[2]), "via_callback": "0", "burned": "0"}
    local_audit = audit(observed, 0)["findings"]
    require(local_audit["unusedShells"] == str(reserve) and local_audit["recipient"] == "receiver",
            "Local receiver did not get the full reserve")
    audit(dict(observed, routing=second), 4)
    # The paid replay records the meter and charge. Only a separate committed
    # delivery could establish the reserve destination in the second view.
    quote = {k: observed[k] for k in ("schema", "prepaid", "used", "pages", "page_price",
                                      "fuel_per_unit", "message_cap", "callback_requested")}
    quote.update(routing=second, local_free=False, ordinary_success=pay["vm_status"] == 0,
                 charged=pay["total_charged_shells"])
    require(pay["remaining_reserve_to"] == "callback", "Changed preview")
    audit(dict(quote, receiver="0", via_callback=pay["remaining_reserve_shells"], burned="0"), 4)
    gap = audit(quote, 5)
    require(gap["error"]["code"] == "INCOMPLETE_RESOURCE_INPUT", gap)
    stale = deepcopy(observed)
    stale["routing"]["receiver"] = second["receiver"]
    audit(stale, 5)
    return {"gate": "A06", "exit": gap["exit"], "view": "controlled SDK address rules",
            "localAudit": local_audit, "localFeeInput": observed, "splitQuote": quote,
            "missing": ["committed routing view", "delivery receipt", "sender and receiver balances"],
            "missingSplitEvidence": gap["error"], "rejected": ["local fee after split", "callback on success", "mixed epochs"], "messageSha256": hashlib.sha256(request).hexdigest(),
            "before": [local, local], "after": [sender_thread, receiver_thread],
            "meter": {"fuel": pay["compute_fuel_used"], "pages": pay["pages_at_end"]},
            "paidGuest": {"status": pay["vm_status"], "cost": str(cost)},
            "protocolExpectation": {"payer": "sender", "reserve": str(reserve),
                                    "receiverRemainder": str(reserve - cost), "value": value},
            "observedSplitSettlement": False, "standControls": ["same-DApp", "cross-DApp"]}


if __name__ == "__main__":
    require(__debug__, "Enable assertions")
    report = check(Path(sys.argv[1]), Path(sys.argv[2]))
    print(json.dumps(report, indent=2))
    raise SystemExit(report["exit"])
