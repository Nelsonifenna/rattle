"""Run both views from identical signed input. Check settlements outside the host."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read(path):
    return json.loads(path.read_bytes())


def check_execution(rows, memory, guests, receipts, label):
    for raw, actual, receipt, mem in zip(rows, guests, receipts, memory, strict=True):
        for key in ("input", "output", "fuel_used", "fuel_budget"):
            require(str(actual[key]) == raw[key], f"{key} in call {label}")
        require(actual["message_id"] == receipt["message_id"], f"message ID {label}")
        require(actual["pages"] * 65536 == mem["peak_bytes"], f"memory {label}")


def check_images(call, journal, actors, label):
    addresses = {a["address"].replace(":", "") for a in journal["accounts"]}
    require(len(addresses) == len(journal["accounts"]) == 3 and
            addresses == call["accounts"].keys() == call["images"].keys(), f"account set {label}")
    for meta in journal["accounts"]:
        actor = meta["address"].replace(":", "")
        image, account = call["images"][actor], call["accounts"][actor]
        require(image["account_hash"] == meta["account_hash"] and
                image["bytes"] == meta["canonical_byte_length"], f"account image {label}")
        for name, key in [("debt", "storage_due_payment"), ("last_paid", "storage_last_paid"),
                          ("unpaid", "storage_unpaid_tx_count"), ("transaction_lt", "transaction_lt")]:
            require(account[name] == int(meta[key]), f"{name} in call {label}")
    for expected in actors:
        account = call["accounts"][expected["address"].replace(":", "")]
        require(account["state"] == expected["raw_state"] and
                account["balances"] == {k: int(v) for k, v in expected["balances"].items()},
                f"state in call {label}")


def check_control(ref, report):
    executions = images = 0
    for i, call in enumerate(report["calls"], 1):
        trace = (ref / f"call-{i}.tsv").read_text().splitlines()
        memory = read(ref / f"mem-{i}.jsonl")["runs"]
        journal = read(ref / f"journal-{i}.json")
        receipts = journal["receipts"][-3:]
        fixed = call["fixed"]
        total = sum(fixed.values()) + call["sender_rent"] + call["settlement"]["reserve"]
        require([int(r["charged_shells"]) for r in receipts] ==
                [total, call["storage"]["rent"] + call["storage"]["rejection"], 0], f"fees {i}")
        require(call["enqueue"]["message_id"] == receipts[1]["message_id"], f"request {i}")
        if len(trace) == 2:
            del receipts[1]
        rows = [dict(field.split("=", 1) for field in line.split("\t")) for line in trace]
        check_execution(rows, memory, call["guests"], receipts, i)
        actors = [read(ref / f"{name}-{i}.json") for name in ("sender", "local", "receiver")]
        check_images(call, journal, actors, i)
        executions += len(rows)
        images += len(journal["accounts"])
    require((executions, images) == (23, 27), "incomplete control")
    return {"guestExecutions": executions, "accountSnapshots": images}


def check_path(report, case, split):
    require(report["canonical"] is False and len(report["calls"]) == 9, "evidence scope")
    previous = case["accounts"]
    for i, call in enumerate(report["calls"], 1):
        settlement = call["settlement"]
        src, dst = settlement["sender"], settlement["receiver"]
        accounts = call["accounts"]
        statuses = [0, 0, 1601, 0, 1601, 56, 56, 12, 12]
        failed = statuses[i - 1] != 0
        free = i == 1 and not split
        require(settlement["free"] == free and settlement["status"] == statuses[i - 1]
                and settlement["callback_status"] == (1602 if i in (4, 5) else 0), f"status {i}")
        require(settlement["reserve"] == 8 and
                settlement["beneficiary"] == (src if failed else dst), f"reserve owner {i}")
        guests = call["guests"]
        require(len(guests) == (3 if i <= 5 else 2), f"pre-Wasm rejection {i}")
        require(guests[-1]["fuel_budget"] == 1_000_000, f"callback budget {i}")
        cost = 0
        if i <= 5:
            guest = guests[1]
            require(guest["fuel_budget"] == (1_031_871_955 if free else 8_000_000), f"budget {i}")
            require(guest["memory_units"] == 1753 * guest["pages"], f"page cost {i}")
            if not free:
                cost = (guest["fuel_used"] + 1753 * guest["pages"] + 999_999) // 1_000_000
        require(settlement["charged"] == cost and settlement["unused"] == 8 - cost, f"meter {i}")
        wire = bytes.fromhex(call["callback"]["wire"])
        require(wire[48:112].hex() == dst and wire[112:176].hex() == src
                and wire[176:208].hex() == call["enqueue"]["message_id"]
                and wire[208:272].hex() == src and int.from_bytes(wire[272:276], "little") == statuses[i - 1],
                f"callback cause {i}")
        returned = {3: 12, 5: 12, 6: 8, 7: 8, 8: 8, 9: 10}.get(i, 0)
        require(settlement["returned"] == ({"2": returned, "7": 11} if failed else {}), f"refund {i}")
        fees = 1000 + 1 + 1 + int(i != 1) + call["sender_rent"]
        require(previous[src]["balances"]["2"] - accounts[src]["balances"]["2"] ==
                fees + 8 + 5 - returned, f"sender charge {i}")
        require(sum(a["balances"].get("7", 0) for a in accounts.values()) == 200 and
                accounts[dst]["balances"].get("7", 0) - previous[dst]["balances"].get("7", 0)
                == (0 if failed else 11), f"ECC conservation {i}")
        if i <= 5:
            require(accounts[dst]["balances"]["2"] - previous[dst]["balances"]["2"] ==
                    (0 if failed else 5 + 8 - cost), f"receiver balance {i}")
        else:
            require(accounts[dst]["unpaid"] == min(i - 5, 3) and accounts[dst]["debt"] > 0
                    and accounts[dst]["state"] == previous[dst]["state"], f"rent {i}")
        if i == 9:
            require(accounts[dst] == previous[dst] and call["storage"]["rejection"] == 3, "frozen account")
        previous = accounts


def check_view_change(left, right):
    require(left["enqueue"] == right["enqueue"], "changed request")
    require(left["enqueue"]["view"] == left["delivery"], "changed local view")
    first, active = left["delivery"], right["delivery"]
    require(first["epoch"] == 1 and first["sender_thread"] == first["receiver_thread"]
            and active["epoch"] == 2 and active["sender_thread"] != active["receiver_thread"]
            and first["view_id"] != active["view_id"], "wrong partition")
    sender, receiver = (left["settlement"][field] for field in ("sender", "receiver"))
    require(sender[:64] == receiver[:64] and sender != receiver, "different DApp")
    for actor, key in [(sender, "sender_thread"), (receiver, "receiver_thread")]:
        rule = next(r for r in active["rules"] if int(actor, 16) & int(r["mask"], 16) == int(r["value"], 16))
        require(rule["thread"] == active[key], "ordered mask mismatch")
    return sender, receiver


def compare_views(local, split, case):
    left, right = local["calls"][0], split["calls"][0]
    sender, receiver = check_view_change(left, right)
    require((sender, receiver) == (right["settlement"]["sender"], right["settlement"]["receiver"]),
            "changed endpoints")
    for a, b in zip(left["guests"], right["guests"], strict=True):
        for key in ("input", "output", "fuel_used", "pages", "message_id"):
            require(a[key] == b[key], f"changed guest {key}")
    require(left["accounts"][sender] == right["accounts"][sender], "double debit")
    initial = case["accounts"][receiver]["balances"]["2"]
    deltas = [r["accounts"][receiver]["balances"]["2"] - initial for r in (left, right)]
    require(deltas == [13, 12], "wrong reserve settlement")
    return {"request": left["enqueue"]["message_id"], "receiverFuel": right["guests"][1]["fuel_used"],
            "localCredit": deltas[0], "splitCredit": deltas[1], "splitCharge": right["settlement"]["charged"]}


def fee_input(case, first, transferred):
    """Export one successful ordinary delivery for the separate WC arithmetic audit."""
    view, run, settlement = first["delivery"], first["guests"][1], first["settlement"]
    route = {"message": "ordinary-internal", "mode": "MessageIsolated", "routerRules": view["rules"]}
    for role in ("sender", "receiver"):
        route[role] = {"view": view["view_id"], "epoch": str(view["epoch"]),
                       "address": settlement[role], "thread": view[role + "_thread"]}
    dst = settlement["receiver"]
    change = first["accounts"][dst]["balances"]["2"] - case["accounts"][dst]["balances"]["2"]
    return {"schema": "wc/ordinary-fee/1", "routing": route, "local_free": settlement["free"],
            "prepaid": str(settlement["reserve"]), "used": str(run["fuel_used"]), "pages": str(run["pages"]),
            "page_price": "1753", "fuel_per_unit": "1000000", "message_cap": "1031871955",
            "ordinary_success": True, "callback_requested": first["callback"] is not None,
            "charged": str(settlement["charged"]),
            "receiver": str(change - transferred), "via_callback": "0", "burned": "0"}


def main():
    binary, out = map(Path, sys.argv[1:3])
    case_file = out / "case.json"
    case = read(case_file)
    command = [binary, out / "contract.wasm"]
    results = []
    for mode in ("local", "split"):
        path = out / f"{mode}.json"
        args = [*command, case_file, mode]
        data = subprocess.check_output(args, timeout=60)
        path.write_bytes(data)
        require(subprocess.check_output([*args, path], timeout=60) == data, "replay differs")
        report = read(path)
        require(report["mode"] == mode and report["case_sha256"] ==
                hashlib.sha256(case_file.read_bytes()).hexdigest(), "wrong input")
        check_path(report, case, mode == "split")
        (out / f"{mode}-fee.json").write_text(json.dumps(fee_input(case, report["calls"][0], 5), indent=2) + "\n")
        results.append(report)
    local, split = results
    result = compare_views(local, split, case)
    result["runtime"] = "rattle-avm-stand"
    result["canonical"] = False
    result["control"] = check_control(Path(sys.argv[3]), local) if len(sys.argv) == 4 else None
    if result["control"]:
        preview = read(Path(sys.argv[3]) / "paid.json")["memory_payment_preview"]
        payment = preview["receipts"][0]["memory_payment"]
        receiver = split["calls"][0]["guests"][1]
        require(preview["canonical_effects_committed"] is False
                and payment["compute_fuel_used"] == receiver["fuel_used"]
                and payment["pages_at_end"] == receiver["pages"]
                and int(payment["total_charged_shells"]) == result["splitCharge"], "paid SDK preview")
    with tempfile.TemporaryDirectory() as work:
        changed = Path(work) / "changed.json"

        def reject(value, reason, replay=False):
            changed.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n")
            args = [case_file, "split", changed] if replay else [changed, "split"]
            run = subprocess.run([*command, *args], capture_output=True, timeout=60)
            require(run.returncode > 0 and not run.stdout and reason in run.stderr, f"expected {reason!r}")

        require(json.dumps(split, indent=2, sort_keys=True) + "\n" == (out / "split.json").read_text(),
                "replay serialization mismatch")
        invalid = deepcopy(case)
        wire = bytearray.fromhex(invalid["external"][0])
        wire[-1] ^= 1
        invalid["external"][0] = wire.hex()
        reject(invalid, b"InvalidUserSignature")
        invalid = deepcopy(case)
        invalid["external"].insert(1, invalid["external"][0])
        reject(invalid, b"NonceReplay")
        invalid = deepcopy(split)
        invalid["calls"][0]["settlement"]["beneficiary"] = invalid["calls"][0]["settlement"]["sender"]
        reject(invalid, b"replay mismatch", True)
        invalid = deepcopy(split)
        invalid["calls"][0]["delivery"] = local["calls"][0]["delivery"]
        reject(invalid, b"replay mismatch", True)
    result["replayed"] = ["local", "split"]
    result["rejected"] = ["invalid signature", "nonce replay", "changed beneficiary", "changed routing view"]
    summary = json.dumps(result, indent=2) + "\n"
    (out / "summary.json").write_text(summary)
    print(summary, end="")


if __name__ == "__main__":
    main()
