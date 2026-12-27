"""Recompute the guest effects, host fees and payouts from recorded AVM calls."""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import struct

from blake3 import blake3
from meter import (ACTORS, BOOT, BOUNDARIES, CASES, DECLINE, FUNDS, INVOICE, LINK, MAX, OPEN,
                   PAUSE, PREPARE, REFUSED, SIZE, Ledger, amount, encoded, read, u32)
from meter_vectors import verify
from routing import address, currencies, number

CONFIG = {
    "0.7.4": "a7d6618381bdf9f160e5f49bb1ea983fac416b47151a6c3d8b597a36727d451d",
    "0.7.7": "14ef739b5b43778b8bded49b0dbb6c56bed13ef7bb5febf4324af09e7e1d3f47",
}
MANIFEST = {
    "0.7.4": "7c1225e19d394a1129c7a49cf76f6caefa5c6f679e136c19d1ac877dfb64459d",
    "0.7.7": "c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff",
}
EMPTY = {"byte_count": 0, "message_count": 0}
PARTIES = ("buyer", "worker")
METHOD = 0x21dc58d732b96d83


def output(state, status=0, result=b"", send=None):
    if status:
        return b"ACMO" + u32(status) + bytes(17)
    raw = b"ACMO" + u32(0) + b"\x01" + bytes(4) + u32(SIZE) + state + u32(len(result)) + result
    if not send:
        return raw + bytes(12)
    dest, method, handler, value, body = send
    extra = b"\x01\0" + u32(7) + amount(value) if value else bytes(2)
    return (raw + u32(1) + u32(0) + dest + amount(8) + extra + struct.pack("<QI", method, len(body))
            + body + u32(1) + u32(0) + struct.pack("<Q", handler) + u32(0))


def check_wire(wire, src, dest, method, value, body, handler=None, callback=None):
    assert wire[48:176] == src + dest and number(wire, 8, 8) == method
    assert number(wire, 4, 4) == len(body)
    assert wire[40:48] == u32(1800000000) + u32(0)
    if callback is None:
        assert wire[:2] == b"\x00\x04" and number(wire, 16, 16) == 8
        assert number(wire, 176, 8) == handler
        offset = 184
    else:
        msg_id, status = callback
        assert wire[:2] == b"\x00\x01" and number(wire, 16, 16) == 1
        assert wire[176:208].hex() == msg_id and wire[208:272] == dest
        assert number(wire, 272, 4) == status
        offset = 276
    end = offset + 20 * number(wire, 2, 2)
    assert currencies(wire[offset:end]) == value and wire[end:] == body


def check_run(row, i, pre, owner, funds, expected, code, selection, sender=None, action=None):
    run, meter = row["runs"][i], row["memory"]["runs"][i]
    receipt = row["receipts"][i]
    data = bytes.fromhex(run["input"])
    assert data[:4] == b"ACMI" and number(data, 4, 8) == receipt["height"]
    assert number(data, 12, 4) == 1800000000 and number(data, 16, 4) == receipt["height"]
    assert data[20:52] == bytes([0x42])*32
    assert data[156:220] == owner and data[220:252].hex() == selection and data[252:260] == bytes(8)
    pos = 262 + 20 * number(data, 260, 2)
    assert currencies(data[262:pos]) == funds
    assert data[pos:pos+4+SIZE] == u32(SIZE) + pre
    pos += 4 + SIZE
    wire = data[pos+4:-8]
    assert number(data, pos, 4) == len(wire) and data[-8:] == u32(4) + u32(0)
    if i == 0:
        assert data[52:156] == b"\x01" + bytes(71) + pre[:32]
        assert wire[:8] == bytes([1, 1, 0, 0]) + u32(len(action))
        assert wire[48:144] == owner + pre[:32] and number(wire, 8, 8) == METHOD
        assert number(wire, 16, 16) == 1000 and wire[144:192] == bytes([64]) + bytes(47)
        assert wire[40:48] == u32(1800000000) + u32(1800003600)
        assert wire[192:-64] == action
        budget = 1_000_000_000
        digest = blake3(b"AVM_EXTERNAL_MESSAGE_ID" + wire)
    else:
        assert data[52:156] == bytes(8) + sender + bytes(32)
        budget = 8_000_000 if wire[1] == 4 else 1_000_000
        digest = blake3(wire)
    assert digest.hexdigest() == receipt["message_id"]
    assert run["code_hash"] == meter["code_hash"] == code
    assert run["entrypoint"] == meter["entrypoint"] == "process_message"
    assert run["result"] == "ok" and run["trap_class"] == "none" and int(run["vm_status"]) == 0
    assert run["output"] == expected.hex() and len(expected) <= int(run["output_cap"]) == 1048576
    used = int(run["fuel_used"])
    assert 0 < used <= int(run["fuel_budget"]) == budget
    assert meter["rejected_growths"] == 0
    assert 65536 == meter["initial_bytes"] <= meter["peak_bytes"] <= meter["declared_max_bytes"] == 524288
    assert meter["peak_bytes"] % 65536 == 0
    assert 0 < used + 1753 * (meter["peak_bytes"] // 65536) <= 1_000_000
    return wire


class Audit:
    def __init__(self, base, version, artifacts):
        self.version = version
        self.code, self.abi, desc, self.sizes = artifacts
        self.keys = base["identities"]
        self.accounts = base["accounts"]
        self.addr = {k: address(v) for k, v in self.accounts.items()}
        assert len(set(a[:32] for a in self.addr.values())) == 4
        self.selection, = {v["selected_code_id"] for v in self.accounts.values()}
        initial = base["initial"]
        self.registry = initial["registry_entries"]
        self.registry_root = initial["registry_root"]
        entries = {item["key"]: item["value"] for item in self.registry}
        assert len(entries) == len(self.registry)
        package = blake3(b"AVM_CODE_PACKAGE" + bytes.fromhex(self.code)).hexdigest()
        selection = blake3(b"AVM_CODE_SELECTION" + bytes.fromhex(package + self.code) + blake3(desc).digest())
        assert selection.hexdigest() == self.selection
        assert entries["01"+package] == package + self.code + "01" + self.keys["package_owner"] + self.selection
        assert entries["02"+self.selection] == (self.selection + package + self.code
                + blake3(desc).hexdigest() + desc.hex() + "00")
        assert entries["05"+self.selection] == self.selection + self.abi
        self.receipts = initial["receipts"].copy()
        self.nonce = dict.fromkeys(ACTORS, 2)
        self.lt = 8
        self.fees = 0
        self.linked, self.paused = set(), set()
        self.book = Ledger()
        self.funds = {}
        for i, (k, receipt) in enumerate(zip(ACTORS, self.receipts, strict=True)):
            charge = 1011 if i else 3011
            self.fees += charge
            assert receipt["height"] == i + 1 and int(receipt["charged_shells"]) == charge
            assert int(receipt["cumulative_fee_shells"]) == self.fees
            self.funds[k] = {2: 2_000_000 - charge}
            if FUNDS[k]:
                self.funds[k].update({2: self.funds[k][2] + 1000, 7: FUNDS[k]})
        self.ready = {}
        self.sends = self.credits = 0
        assert "AccountKeyNotAllowed" in base["rejected"]["error"]
        assert base["initial"]["identities"] == self.keys
        assert len(self.receipts) == 4 and len(set(self.keys.values())) == 3
        self.snapshot(self.accounts)
        self.journal(base["initial"])

    def state(self, who, pending=None):
        data = bytearray(SIZE)
        data[:32] = bytes.fromhex(self.keys[ACTORS[who].replace("-", "_")])
        if who == "ledger":
            data[32:34] = bytes([1, self.book.sealed])
            for side, name in enumerate(PARTIES):
                data[35+side] = 1 if name == pending else 2 if name in self.book.paid else 0
                struct.pack_into("<I", data, 40 + 4*side, self.book.attempts[name])
                data[64+64*side:128+64*side] = self.addr[name]
            for slot, (rate, cap) in self.book.opened.items():
                struct.pack_into("<BIII", data, 192 + 13*slot, self.ready.get(slot, OPEN), rate,
                                 cap, self.book.results.get(slot, 0))
        else:
            data[33:35] = bytes([who in self.paused, who in self.book.paid])
            if who in self.linked:
                data[64:128] = self.addr["ledger"]
        return bytes(data)

    def snapshot(self, accounts):
        assert set(accounts) == set(ACTORS)
        for who, observed in accounts.items():
            assert address(observed) == self.addr[who] and observed["status"] == "ok"
            assert observed["selected_code_id"] == self.selection and observed["abi_hash"] == self.abi
            assert observed["state"] == "0x" + observed["raw_state"] and observed["state_decode_error"] is None
            assert bytes.fromhex(observed["raw_state"]) == self.state(who), (who, "state")
            assert observed["balances"] == {str(k): str(v) for k, v in self.funds[who].items()}, who
        assert sum(f.get(7, 0) for f in self.funds.values()) == sum(FUNDS.values())
        self.accounts = accounts

    def journal(self, final, replay=None):
        assert final["status"] == "ok" and final["queue"] == EMPTY
        assert final["config_hash"] == CONFIG[self.version]
        assert final["receipts"] == self.receipts and int(final["cumulative_fee_shells"]) == self.fees
        assert final["height"] == final["accepted_input_count"] == len(self.receipts)
        assert final["account_state_root"] == self.receipts[-1]["account_state_root"]
        assert final["registry_root"] == self.receipts[-1]["registry_root"] == self.registry_root
        assert final["registry_entries"] == self.registry and final["prepared_selection_ids"] == [self.selection]
        assert final["code_blobs"] == [dict(hash=self.code, byte_length=self.sizes[0])]
        assert final["abi_blobs"] == [dict(hash=self.abi, byte_length=self.sizes[1])]
        assert final["identities"] == self.keys and len(final["accounts"]) == len(ACTORS)
        assert final["local_config"]["fuel_per_shell"] == 1_000_000
        assert max(a["transaction_lt"] for a in final["accounts"]) == self.lt
        assert all(a["storage_unpaid_tx_count"] == 0 and a["storage_due_payment"] == "0"
                   for a in final["accounts"])
        assert {k["address"]: k["account_hash"] for k in final["accounts"]} == {
            k["address"]: k["account_hash"] for k in self.accounts.values()}
        if replay is not None:
            assert replay["status"] == "ok" and replay["receipt_count"] == len(self.receipts)
            for key in ("account_state_root", "registry_root", "accepted_input_count", "cumulative_fee_shells"):
                assert replay[key] == final[key]

    def apply(self, step, row):
        who, op, *args = step
        action = encoded(step, self.addr["ledger"].hex())
        local = op in (LINK, PAUSE)
        wallet, book = self.state(who), self.state("ledger")
        funds, pool = self.funds[who], self.funds["ledger"]
        pre_pool = pool.copy()
        src, dest = self.addr[who], self.addr["ledger"]
        status = payout = 0
        value = args[2] if op == OPEN else 0
        if op == LINK:
            self.linked.add(who)
        elif op == PAUSE:
            if args and args[0]:
                self.paused.add(who)
            else:
                self.paused.discard(who)
        else:
            status, payout = self.book.apply(*step)
            if not status and op in (INVOICE, DECLINE):
                self.ready[args[0]] = op
        expected = 1 if local else 5 if payout else 3
        assert row["memory"]["complete"] is True and row["queue"] == EMPTY
        assert len(row["runs"]) == len(row["memory"]["runs"]) == len(row["receipts"]) == expected
        call = row["call"]
        assert call["status"] == "ok" and call["queue"] == {"before": 0, "after": 0}
        assert call["events"] == [] and call["result"] is None and call["result_decode_error"] is None
        assert call["state"] == "0x" + call["raw_state"] and call["state_decode_error"] is None
        assert call["method"] == "meter.command" and int(call["method_id"], 16) == METHOD
        assert call["selected_code_id"] == self.selection and call["abi_hash"] == self.abi
        assert call["receipt"] == row["receipts"][0] and call["raw_executor_output"] == row["runs"][0]["output"]
        charges = [1001 if local else 1011] + ([] if local else [10, 0, 0, 0] if payout else [0, 0])
        for receipt, charge in zip(row["receipts"], charges, strict=True):
            self.fees += charge
            assert receipt["height"] == len(self.receipts) + 1 and int(receipt["charged_shells"]) == charge
            assert int(receipt["cumulative_fee_shells"]) == self.fees
            assert receipt["registry_root"] == self.registry_root
            self.receipts.append(receipt)
        assert int(row["fees"]) == self.fees

        def run(i, prior, target, money, effect, sender=None):
            wire = check_run(row, i, prior, target, money, effect, self.code, self.selection, sender, action)
            expected_lt = self.lt + (0, 2, 4, 5, 7)[i] if i else self.nonce[who]
            assert number(wire, 32, 8) == expected_lt
            return wire

        funds[2] -= 1001
        send = None if local else (dest, 201, 202, value, action[:10])
        run(0, wallet, src, funds, output(self.state(who), send=send))
        if not local:
            funds[2] -= 10
            if value:
                funds[7] -= value
                pre_pool[7] = pre_pool.get(7, 0) + value
            attempt = self.book.attempts[who] if payout else 0
            side = PARTIES.index(who) if payout else 0
            handler = 1000 + 2 * attempt + side
            body = struct.pack("<BQ", side, payout)
            pending = self.state("ledger", who if payout else None)
            send = (src, 203, handler, payout, body) if payout else None
            wire = run(1, book, dest, pre_pool, output(pending, status, send=send), src)
            check_wire(wire, src, dest, 201, {7: value} if value else {}, action[:10], handler=202)
            # On 0.7.4 the unused seven SHELL travel back with a successful callback.
            # On 0.7.7 they go to the recipient. A refusal returns them on either host.
            back = status != 0 or self.version == "0.7.4"
            self.sends += 1
            if not status:
                if value:
                    pool[7] = pre_pool[7]
                if not back:
                    pool[2] += 7
                    self.credits += 1
            if payout:
                refused = who in self.paused
                pool[2] -= 10
                pool[7] -= payout
                income = funds.copy()
                income[7] = income.get(7, 0) + payout
                if not refused:
                    self.book.paid.add(who)
                    funds[7] = income[7]
                    if not back:
                        funds[2] += 7
                        self.credits += 1
                self.sends += 1
                code = REFUSED if refused else 0
                result = b"" if refused else body
                wire = run(2, wallet, src, income, output(self.state(who), code, result), dest)
                check_wire(wire, dest, src, 203, {7: payout}, body, handler=handler)
            returned = {2: 7} if back else {}
            if back:
                funds[2] += 7
            if status and value:
                funds[7] += value
                returned[7] = value
            wallet = self.state(who)
            wire = run(3 if payout else 2, wallet, src, funds, output(wallet), dest)
            check_wire(wire, dest, src, 202, returned, b"", callback=(row["receipts"][1]["message_id"], status))
            if payout:
                returned = {}
                if back or refused:
                    pool[2] += 7
                    returned[2] = 7
                if refused:
                    pool[7] += payout
                    returned[7] = payout
                wire = run(4, pending, dest, pool, output(self.state("ledger")), src)
                check_wire(wire, src, dest, handler, returned, result,
                           callback=(row["receipts"][2]["message_id"], code))
        self.nonce[who] += 1
        self.lt += 2 * expected - 1
        assert call["raw_state"] == self.state(who).hex()
        self.snapshot(row["accounts"])

    def steps(self, label, plan, rows):
        for i, (step, row) in enumerate(zip(plan, rows, strict=True)):
            try:
                self.apply(step, row)
            except AssertionError as error:
                raise AssertionError((self.version, label, i, step, str(error))) from error


def check(root, version, artifacts):
    base = read(root / "base.json")
    linked = Audit(base, version, artifacts)
    linked.steps("link", BOOT, base["setup"])
    linked.journal(base["linked"])
    common = copy.deepcopy(linked)
    common.steps("prepare", PREPARE, base["prepare"])
    common.journal(base["base"])
    count = len(common.receipts) - len(base["initial"]["receipts"])
    commands = len(PREPARE) + len(BOOT)
    results = {}
    for label, plan in {**BOUNDARIES, **CASES}.items():
        audit = copy.deepcopy(linked if label in BOUNDARIES else common)
        case = read(root / f"{label}.json")
        n = len(audit.receipts)
        audit.steps(label, plan, case["steps"])
        audit.journal(case["final"], case["replay"])
        count += len(audit.receipts) - n
        commands += len(plan)
        assert audit.book.sealed and audit.funds["ledger"][7] == 0
        assert audit.book.results.keys() == audit.book.opened.keys()
        owed = audit.book.amounts()
        assert audit.book.paid == {k for k, v in owed.items() if v}
        assert (owed["worker"], owed["buyer"]) == {
            "wide": (2*MAX, 0), "unused": (0, 9)
        }.get(label, (30, 52))
        results[label] = dict(paid=owed["worker"], refunded=owed["buyer"], sends=audit.sends,
                              receiverCredits=audit.credits, fees=audit.fees,
                              attempts=audit.book.attempts, settlement=audit.state("ledger")[32:48].hex(),
                              jobs=audit.state("ledger")[192:].hex(),
                              shells={k: v[2] for k, v in audit.funds.items()})
    assert len({json.dumps(v, sort_keys=True) for k, v in results.items() if k.startswith("order-")}) == 1
    assert verify(root, "replay") == count
    controls = verify(root, "controls")
    overlap = verify(root, "overlap")
    assert controls == 42 and overlap == 18
    checks = corruptions(common, read(root / "retry.json"))
    return dict(calls=commands, executions=count, results=results, guestChecks=controls,
                overlappingInputs=overlap, rejected=checks)


def corruptions(common, case):
    # Recheck the retry branch independently of the repeat guest execution.
    # An altered nonzero cause is legal guest input but contradicts the journal.
    tests = {
        "missing receipt": lambda x: x["receipts"].pop(),
        "wrong fee": lambda x: x["receipts"][1].update(charged_shells="0"),
        "incomplete memory": lambda x: x["memory"].update(complete=False),
        "wrong code": lambda x: x["runs"][4].update(code_hash="00"*32),
        "fuel budget": lambda x: x["runs"][2].update(fuel_budget="0"),
        "extra payment": lambda x: x["accounts"]["buyer"]["balances"].update({"7": "1"}),
        "reserve": lambda x: x["accounts"]["ledger"]["balances"].update({"2": "1"}),
        "unsettled": lambda x: x["queue"].update(message_count=1),
        "effect": lambda x: x["runs"][4].update(output=x["runs"][0]["output"]),
    }
    prefix = copy.deepcopy(common)
    plan, rows = CASES["retry"], case["steps"]
    index = 13  # The buyer's second claim succeeds.
    prefix.steps("prefix", plan[:index], rows[:index])

    def wrong_cause(row):
        run = row["runs"][4]
        data = bytearray.fromhex(run["input"])
        pos = 262 + 20 * number(data, 260, 2) + 4 + SIZE + 4
        data[pos+176] ^= 1
        run["input"] = data.hex()
        row["receipts"][4]["message_id"] = blake3(data[pos:-8]).hexdigest()

    tests["callback cause"] = wrong_cause
    for name, change in tests.items():
        row = copy.deepcopy(rows[index])
        change(row)
        try:
            copy.deepcopy(prefix).apply(plan[index], row)
        except AssertionError:
            continue
        raise AssertionError(f"Accepted corrupt {name}")
    prefix.steps("suffix", plan[index:], rows[index:])
    try:
        prefix.journal(case["final"], dict(case["replay"], account_state_root="00"*32))
    except AssertionError:
        return [*tests, "replay root"]
    raise AssertionError("Accepted a different replay root")


def artifacts(root):
    wasm, acab, desc = ((root / ("contract." + ext)).read_bytes() for ext in ("wasm", "acab", "descriptor"))
    code = blake3(wasm).hexdigest()
    abi = blake3(b"AVM_ABI" + acab).hexdigest()
    info, price = read(root / "inspect.json"), read(root / "price.json")
    assert info["exit"] == price["exit"] == 0 and info["target"] == "acki-avm-v2"
    assert info["triple"]["wasmBlake3"] == price["findings"]["codeHash"] == code
    assert info["triple"]["acabAvmAbiBlake3"] == abi
    assert info["triple"]["descriptorBlake3"] == blake3(desc).hexdigest()
    assert info["triple"]["executionMode"] == info["triple"]["ownerKeyOffset"] == 0
    assert info["sha256"] == price["findings"]["wasmSha256"] == hashlib.sha256(wasm).hexdigest()
    data = price["findings"]
    assert data["profile"] == "wc/metered-price/1" and data["export"] == "process_message"
    assert data["directCallPath"][0] == data["entryIndex"]
    assert data["directCallPath"][-1] == data["functionIndex"]
    offset = data["bodyOffset"]
    body = wasm[offset:offset+29]
    assert body.hex() == data["bodyHex"] and hashlib.sha256(body).hexdigest() == data["bodySha256"]
    assert info["size"] == len(wasm)
    return code, abi, desc, (len(wasm), len(acab))


def compare(root):
    triple = artifacts(root)
    hosts = {}
    for version in CONFIG:
        dest = root / version
        profile = (dest / "wasmtime-release-profile.v1").read_bytes()
        manifest = (dest / "SHA256SUMS").read_bytes()
        assert hashlib.sha256(manifest).hexdigest() == MANIFEST[version]
        entries = {k: v for v, k in (s.split(maxsplit=1) for s in manifest.decode().splitlines())}
        hashes = {k: entries[k] for k in ("profiles/wasmtime-release-profile.v1", "bin/avm-local-stand")}
        assert hashlib.sha256(profile).hexdigest() == hashes["profiles/wasmtime-release-profile.v1"]
        hosts[version] = dict(check(dest, version, triple), tools=hashes, config=CONFIG[version])
    old, new = hosts["0.7.4"], hosts["0.7.7"]
    assert old["tools"] != new["tools"]
    assert old["calls"] == new["calls"] == 337 and old["executions"] == new["executions"] == 1201
    assert len(old["results"]) == len(new["results"]) == 51
    diffs = {}
    for label, first in old["results"].items():
        second = new["results"][label]
        for k in first.keys() - {"shells", "receiverCredits"}:
            assert first[k] == second[k], (label, k)
        assert not first["receiverCredits"] and second["receiverCredits"] > 0
        delta = {k: second["shells"][k] - first["shells"][k] for k in ACTORS}
        assert sum(delta.values()) == 0 and delta["other"] == 0
        assert all(v % 7 == 0 for v in delta.values())
        diffs["orders" if label.startswith("order-") else label] = delta
    code, abi, desc, _ = triple
    return dict(scope="isolated local stands", sameDappSplit="not-observed", implementationEquivalence="not-proved",
                codeHash=code, abiHash=abi, descriptorHash=blake3(desc).hexdigest(),
                completionOrders=24, withdrawalOrders=2, hosts=hosts, shellDelta=diffs)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Enable Python assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    print(json.dumps(compare(parser.parse_args().directory), indent=2, sort_keys=True))
