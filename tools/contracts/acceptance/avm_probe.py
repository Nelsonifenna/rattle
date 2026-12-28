#!/usr/bin/env python3
"""Predict the eight serial SHELL payments from the probe's public starting state."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import sys

from blake3 import blake3


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(value):
    require(isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value), "Expected a hex ID")
    return bytes.fromhex(value)


def shells(n):
    return [{"currencyId": 2, "amount": str(n)}]


def schedule(schema):
    reserves = {
        "wc/avm-probe/1": {"local": (8, 8, 8, 8), "remote": (8, 8, 8, 8)},
        "wc/avm-probe/2": {"local": (0, 1, 1031, 1032), "remote": (1, 1, 1031, 1032)},
    }
    require(schema in reserves, "Expected a supported Shellnet probe schema")
    return [(peer, mode, reserve) for peer in ("local", "remote")
            for mode, reserve in enumerate(reserves[schema][peer], 1)]


class Account:
    def __init__(self, actor, selection):
        self.address = actor["address"]
        self.dapp, self.account = map(digest, self.address.split(":"))
        self.code = selection
        self.state = bytearray(digest(actor["ownerId"]) + bytes(16))
        self.balance = int(actor["balance"])
        self.paid = actor["lastPaid"]
        require(str(self.balance) == actor["balance"] and type(self.paid) is int and self.paid >= 0,
                "Invalid opening balance or rent timestamp")

    def book(self, time, delta):
        # The probe keeps a 48-byte state and a single nonzero currency.
        require(type(time) is int and time >= self.paid, "Rent time went backwards")
        self.balance += delta - (time - self.paid) * 107
        self.paid = time
        require(0 < self.balance < 2**128, "Expected a funded account")

    def image(self):
        raw = (b"\x00" + self.code + struct.pack("<HI", 1, 2)
               + self.balance.to_bytes(16, "little") + struct.pack("<I", len(self.state)) + self.state)
        return blake3(raw).hexdigest(), shells(self.balance)


def change(before, after):
    return {"oldHash": before[0], "newHash": after[0],
            "previousBalances": before[1], "nextBalances": after[1]}


def predict(call, sender, peer, reserve=8):
    send, delivery, reply = call["times"]
    require(all(type(t) is int for t in (send, delivery, reply)) and send <= delivery <= reply,
            "Expected send, delivery and callback times in order")
    cross = sender.dapp != peer.dapp
    require(cross or send == reply, "Expected one block for this same-DApp case")
    mode = call["mode"]
    status = 1601 if mode in (2, 4) else 0
    # Hypothesis for this guest and these two routes. The reader measures no FUEL.
    amount, required = 5, int(cross)
    credit = amount + reserve - required
    start, target = sender.image(), peer.image()
    # External reserve, flat fee, callback fee, cross-DApp fee and outgoing funds.
    sender.book(send, -(1000 + 1 + 1 + int(cross) + amount + reserve))
    sender.state[32] = mode
    sender.state[33] += 1
    sent = sender.image()
    peer.book(delivery, 0 if status else credit)
    if not status:
        peer.state[34] += 1
    sender.book(reply, credit if status else 0)
    if mode in (1, 2):
        sender.state[35] += 1
        struct.pack_into("<I", sender.state, 36, status)
    end = sender.image()
    return {
        "messageId": call["messageId"], "source": sender.address, "destination": peer.address,
        "method": "1", "bodySha256": hashlib.sha256(bytes([mode])).hexdigest(),
        "value": shells(amount), "reserveShells": str(reserve),
        "callback": {"method": "2", "remoteStatus": status,
                     "bodySha256": hashlib.sha256(b"").hexdigest(),
                     "value": shells(credit) if status else [], "reserveShells": "1"},
        "changes": {"originId": call["originId"], "sender": change(start, sent if cross else end),
                    "receiver": change(target, peer.image()),
                    "callback": change(sent, end) if cross else None},
    }


def payments(plan, wasm):
    schema = plan["schema"]
    require(schema in ("wc/avm-probe/1", "wc/avm-probe/2") and plan["network"] == "shellnet"
            and plan["genesis"] == "shellnet-avm-" + "22" * 32, "Expected the Shellnet probe")
    require(blake3(wasm).hexdigest() == plan["codeHash"], "Probe Wasm differs from the deployment")
    code = digest(plan["selectedCodeId"])
    actors = {k: Account(v, code) for k, v in plan["actors"].items()}
    a, b, c = (actors[k] for k in ("sender", "local", "remote"))
    require(a.dapp == b.dapp != c.dapp and a.account != b.account == c.account,
            "Expected one peer account ID in two DApps")
    expected = []
    ids = set()
    for call, (peer, mode, reserve) in zip(plan["calls"], schedule(schema), strict=True):
        require(call["peer"] == peer and type(call["mode"]) is int and call["mode"] == mode,
                "Expected modes 1 through 4 in each DApp")
        for key in ("originId", "messageId"):
            value = digest(call[key])
            require(value not in ids, "Repeated message ID")
            ids.add(value)
        expected.append(predict(call, a, actors[peer], reserve))
    return {"schema": "wc/avm-payments/1", "network": plan["network"],
            "genesis": plan["genesis"], "calls": expected}


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--plan", type=Path, default=Path(__file__).with_name("shellnet-probe.json"))
    parser.add_argument("--wasm", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(payments(json.loads(args.plan.read_bytes()), args.wasm.read_bytes()), indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, TypeError, OverflowError, ValueError) as error:
        sys.exit(f"avm_probe: {error}")
