"""Independent, offline accounting for four prepaid jobs."""
import itertools
import json
import struct

ACTORS = {"buyer": "developer", "worker": "user", "other": "developer", "ledger": "package-owner"}
FUNDS = {"buyer": 2**33 + 200, "worker": 0, "other": 200, "ledger": 0}
OPEN, INVOICE, DECLINE, SEAL, CLAIM, LINK, PAUSE = range(1, 8)
INVALID, DENIED, REFUSED = 1900, 1901, 1902
MAX = 2**32 - 1
SIZE = 244
# Each order has its own rate and deposit.
ORDERS = [(375, 30), (MAX, 17), (901, 22), (999, 13)]
RESULTS = [(INVOICE, 37), (INVOICE, MAX), (DECLINE, 0), (INVOICE, 1)]
BOOT = [(a, LINK) for a in ("buyer", "worker", "other")]
PREPARE = [("other", OPEN, 0, 1, 1), ("buyer", OPEN, 4, 1, 1), ("buyer", OPEN, 0, 0, 2)]
PREPARE += [("buyer", OPEN, i, rate, cap) for i, (rate, cap) in enumerate(ORDERS)]
PREPARE += [("buyer", OPEN, 1, 1000, 5), ("buyer", INVOICE, 0, 37), ("worker", SEAL),
            ("worker", CLAIM), ("buyer", SEAL), ("buyer", SEAL), ("buyer", CLAIM)]


BOUNDARIES = {
    "wide": [("buyer", OPEN, i, MAX, MAX) for i in range(2)]
            + [("worker", INVOICE, i, MAX) for i in range(2)]
            + [("buyer", SEAL), ("buyer", CLAIM), ("worker", CLAIM)],
    "unused": [("buyer", OPEN, 1, 1000, 9), ("buyer", SEAL), ("buyer", OPEN, 3, 1000, 1),
               ("worker", DECLINE, 1), ("worker", CLAIM), ("buyer", CLAIM), ("buyer", CLAIM)],
}


def schedule(order):
    return [("worker", RESULTS[i][0], i, RESULTS[i][1]) for i in order]


CASES = {"retry": schedule((2, 1, 0, 3)) + [
    ("worker", INVOICE, 2, 37), ("worker", INVOICE, 0, 37), ("worker", DECLINE, 1),
    ("worker", PAUSE, 1), ("worker", CLAIM), ("buyer", PAUSE, 1), ("buyer", CLAIM),
    ("other", CLAIM), ("buyer", PAUSE), ("buyer", CLAIM), ("buyer", CLAIM),
    ("worker", PAUSE), ("worker", CLAIM), ("worker", CLAIM),
]}
for order in itertools.permutations(range(4)):
    for first, last in [("buyer", "worker"), ("worker", "buyer")]:
        label = "order-" + "".join(map(str, order)) + "-" + first
        CASES[label] = schedule(order) + [(first, CLAIM), (last, CLAIM)]


def encoded(step, ledger):
    who, op, *args = step
    index, x, limit = (args + [0, 0, 0])[:3]
    target = bytes.fromhex(ledger.replace(":", "")) if op == LINK else bytes(64)
    return struct.pack("<BBII", op, index, x, limit) + target


def price(units, rate, deposit):
    return min(deposit, (units * rate) // 1000)


class Ledger:
    """Track one decision per job and a separate withdrawal for each party."""

    def __init__(self):
        self.opened = {}
        self.results = {}
        self.sealed = False
        self.attempts = dict(buyer=0, worker=0)
        self.paid = set()

    def amounts(self):
        cost = sum(self.results.values())
        deposits = sum(limit for _, limit in self.opened.values())
        return {"buyer": deposits - cost, "worker": cost}

    def apply(self, who, op, slot=0, x=0, limit=0):
        if who not in self.attempts:
            return DENIED, 0
        if slot >= 4:
            return INVALID, 0
        if op == OPEN and who == "buyer" and not self.sealed and slot not in self.opened and x and limit:
            self.opened[slot] = (x, limit)
        elif (op in (INVOICE, DECLINE) and who == "worker"
              and slot in self.opened and slot not in self.results):
            self.results[slot] = price(x, *self.opened[slot]) if op == INVOICE else 0
        elif op == SEAL and who == "buyer" and not self.sealed:
            self.sealed = True
        elif (op == CLAIM and self.sealed and self.results.keys() == self.opened.keys()
              and who not in self.paid and self.amounts()[who]):
            self.attempts[who] += 1
            return 0, self.amounts()[who]
        else:
            return DENIED, 0
        return 0, 0


def read(path):
    return json.loads(path.read_bytes())


def u32(n):
    return struct.pack("<I", n)


def amount(n):
    return n.to_bytes(16, "little")
