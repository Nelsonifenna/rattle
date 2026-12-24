"""Exercise a buyer, seller, arbiter and unrelated wallet on isolated stands."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

from routing import address, balance, currencies, internal, number

KEYS = dict(buyer="developer", seller="user", arbiter="package-owner",
            stranger="developer", vault="developer")
TIME = ["--block-time", "1800000000", "--created-at", "1800000000",
        "--expire-at", "1800003600", "--fuel-fee-shells", "1000"]


def plan(case):
    # Actor, command, expected phase after the queue drains, expected command status.
    assert case in ("release", "refund", "award-seller", "award-buyer")
    steps = [(who, 10, 0, 0) for who in KEYS if who != "vault"]
    steps += [("stranger", 1, 0, 1701), ("buyer", 2, 0, 1701), ("buyer", 1, 1, 0),
              ("buyer", 1, 1, 1701), ("arbiter", 5, 1, 1701), ("seller", 2, 1, 1701),
              ("buyer", 3, 1, 1701), ("stranger", 4, 1, 1701)]
    if case == "release":
        steps += [("buyer", 2, 5, 0), ("buyer", 2, 5, 1701), ("seller", 7, 5, 1701)]
    elif case == "refund":
        steps += [("seller", 3, 6, 0), ("seller", 3, 6, 1701), ("buyer", 1, 6, 1701)]
    else:
        seller = case == "award-seller"
        payee, other = ("seller", "buyer") if seller else ("buyer", "seller")
        award, retry, done = (5, 7, 5) if seller else (6, 8, 6)
        steps += [(payee, 4, 2, 0), (other, award, 2, 1701), ("buyer", 2, 2, 1701),
                  ("seller", 3, 2, 1701), (payee, 8, 2, 0), ("arbiter", award, retry, 0),
                  (other, 7, retry, 1701), (payee, 7, retry, 0), (payee, 9, retry, 0),
                  (payee, 7, done, 0), (payee, 7, done, 1701), ("arbiter", award, done, 1701)]
    return steps


def read(root, name):
    return json.loads((root / (name + ".json")).read_bytes())


def run(root, sdk, case, buyer):
    def stand(label, command, *args, trace=False, state="state", expected=0):
        argv = [str(sdk / "bin/avm-local-stand"), command, "--state", state,
                "--wasmtime-profile", str(sdk / "profiles/wasmtime-release-profile.v1"), *args]
        env = os.environ.copy()
        if trace:
            env.update(AVM_COMBINED_EXECUTION_PATH=str(root / f"{label}.tsv"),
                       AVM_MEMORY_REPORT=str(root / f"{label}.jsonl"))
        result = subprocess.run(argv, capture_output=True, env=env, timeout=60)
        (root / f"{label}.json").write_bytes(result.stdout)
        (root / f"{label}.err").write_bytes(result.stderr)
        (root / f"{label}.command").write_text(json.dumps([result.returncode, *argv]) + "\n")
        assert result.returncode == expected, (label, result.stdout[:260], result.stderr[:180])
        return json.loads(result.stdout)

    entries = stand("registry", "inspect")["registry_entries"]
    package, = [e["key"][2:] for e in entries if e["key"].startswith("01")]
    selection, = [e["key"][2:] for e in entries if e["key"].startswith("02")]
    identities = read(root, "init")["identities"]
    actors = {"buyer": buyer}
    for actor, key in list(KEYS.items())[1:]:
        data = ("".join(actors[a].replace(":", "") for a in ("buyer", "seller", "arbiter"))
                if actor == "vault" else "00" * 192)
        deploy = ["--package-id", package, "--selected-code-id", selection,
                  "--salt-hex", actor.encode().hex(), "--identity", key,
                  "--owner-id", identities[key.replace("-", "_")],
                  "--init-json", json.dumps("0x" + data), *TIME]
        dest = stand(actor + "-quote", "deploy", "--quote-address", *deploy)["address"]
        stand(actor + "-fund", "fund-user", "--address", dest, "--shells", "100000")
        stand(actor + "-deploy", "deploy", *deploy)
        actors[actor] = dest
    for actor in ("buyer", "stranger"):
        stand(actor + "-deposit", "fund-user", "--address", actors[actor],
              "--shells", "1000", "--extra-currencies", "7:33")

    def snapshot(i):
        for who, account in actors.items():
            stand(f"{who}-{i}", "inspect", "--account", account)
        stand(f"journal-{i}", "inspect")

    vault = actors["vault"].replace(":", "")
    snapshot(0)
    for i, (who, action, _, _) in enumerate(plan(case), 1):
        body = "0x" + f"{action:02x}" + ("00"*64 if action in (8, 9) else vault)
        args = ["--address", actors[who], "--method", "escrow.command", "--args-json",
                json.dumps(body), "--extra-currencies", "", *TIME]
        if i == 1:
            stand("wrong-key", "call", *args, "--identity", "user", expected=2)
            stand("after-denial", "inspect")
        stand(f"call-{i}", "call", *args, "--identity", KEYS[who], trace=True)
        snapshot(i)
    stand("events", "events")
    shutil.copyfile("state", "replay.state")
    stand("replay", "replay", state="replay.state")


def pair(rows, receipts, method, handler, src, dest, op, extra, status, result):
    requests = [(j, wire) for j, wire in rows if number(wire, 8, 8) == method]
    callbacks = [(j, wire) for j, wire in rows if number(wire, 8, 8) == handler]
    (start, req), = requests
    (end, cb), = callbacks
    assert start < end and req[1] == 4 and cb[1] == 1
    assert req[48:176] == src + dest and cb[48:176] == dest + src
    assert number(req, 16, 16) == 8 and number(req, 176, 8) == handler
    assert cb[176:208].hex() == receipts[start]["message_id"] and cb[208:272] == src
    assert number(cb, 272, 4) == status
    for wire, offset, money, body in (
        (req, 184, extra, bytes([op])),
        (cb, 276, {2: 7, **extra} if status else {}, result),
    ):
        tail = offset + 20 * number(wire, 2, 2)
        assert currencies(wire[offset:tail]) == money
        assert number(wire, 4, 4) == len(body) and wire[tail:] == body
    return start


def check(root, case):
    def snapshot(i):
        return {who: read(root, f"{who}-{i}") for who in KEYS}

    previous = snapshot(0)
    actors = {who: address(row) for who, row in previous.items()}
    assert len(set(a[:32] for a in actors.values())) == 5
    selection, = {r["selected_code_id"] for r in previous.values()}
    identities = read(root, "init")["identities"]
    assert len(set(identities.values())) == 3
    expected = {}
    for who, key in KEYS.items():
        expected[who] = bytearray.fromhex(identities[key.replace("-", "_")]) + bytearray(200)
    expected["vault"][32] = 1
    expected["vault"][40:] = actors["buyer"] + actors["seller"] + actors["arbiter"]
    assert all(bytes.fromhex(r["raw_state"]) == expected[w] for w, r in previous.items())
    journal = read(root, "journal-0")
    assert "AccountKeyNotAllowed" in read(root, "wrong-key")["error"]
    assert read(root, "after-denial") == journal
    attempt = 0
    history = []
    for i, (who, action, phase, status) in enumerate(plan(case), 1):
        current = snapshot(i)
        call = read(root, f"call-{i}")
        assert call["status"] == "ok" and call["queue"] == {"before": 0, "after": 0}
        runs = [dict(p.split("=", 1) for p in line.split("\t"))
                for line in (root / f"call-{i}.tsv").read_text().splitlines()]
        memory = json.loads((root / f"call-{i}.jsonl").read_bytes())
        assert memory["complete"] is True and len(memory["runs"]) == len(runs)
        old = journal
        journal = read(root, f"journal-{i}")
        assert journal["receipts"][:-len(runs)] == old["receipts"]
        assert journal["queue"]["message_count"] == 0
        receipts = journal["receipts"][-len(runs):]
        assert receipts[0] == call["receipt"]
        wires = [(j, internal(runs[j], 232)) for j in range(1, len(runs))]
        pay = status == 0 and action in (2, 3, 5, 6, 7)
        assert len(runs) == (1 if action >= 8 else 5 if pay else 3)
        codes = [0] * len(runs)
        change = {name: 0 for name in actors}
        change[who] -= 1001 if action >= 8 else 1011
        assert int(receipts[0]["charged_shells"]) == -change[who]
        if action == 10:
            expected[who][40:104] = actors["vault"]
        elif action in (8, 9):
            expected[who][34] = int(action == 8)
        else:
            start = pair(wires, receipts, 101, 102, actors[who], actors["vault"], action,
                         {7: 11} if action == 1 else {}, status, b"")
            assert start == 1
            codes[start] = status
            change[who if status else "vault"] += 7
        if pay:
            attempt += 1
            side = 1 if phase in (5, 7) else 2
            payee = "seller" if side == 1 else "buyer"
            failed = phase in (7, 8)
            payout = (103, 1000 + attempt, actors["vault"], actors[payee], side,
                      {7: 11}, 1702 if failed else 0, b"" if failed else bytes([side]))
            start = pair(wires, receipts, *payout)
            # A different valid journal ID must not authorize this callback.
            changed = receipts.copy()
            changed[start] = dict(receipts[start], message_id=receipts[0]["message_id"])
            try:
                pair(wires, changed, *payout)
            except AssertionError:
                pass
            else:
                raise AssertionError("Accepted an unrelated payout receipt")
            codes[start] = 1702 if failed else 0
            change["vault"] -= 10
            change["vault" if failed else payee] += 7
            if not failed:
                expected[payee][35] += 1
        assert [int(r["charged_shells"]) for r in receipts[1:]] == (
            [10, 0, 0, 0] if pay else [0, 0] if action < 8 else [])
        for j, (run, meter) in enumerate(zip(runs, memory["runs"])):
            budget = 1_000_000_000 if not j else 8_000_000 if wires[j-1][1][1] == 4 else 1_000_000
            assert 0 < int(run["fuel_used"]) <= int(run["fuel_budget"]) == budget
            assert run["result"] == "ok" and run["code_hash"] == meter["code_hash"]
            assert meter["rejected_growths"] == 0
            output = bytes.fromhex(run["output"])
            assert output[:4] == b"ACMO" and number(output, 4, 4) == codes[j]
        expected["vault"][33] = phase
        expected["vault"][36:40] = attempt.to_bytes(4, "little")
        tokens = dict(buyer=33 if phase in (0, 6) else 22, seller=11 if phase == 5 else 0,
                      stranger=33, arbiter=0, vault=11 if phase in (1, 2, 7, 8) else 0)
        assert sum(tokens.values()) == 66
        for actor, row in current.items():
            assert address(row) == actors[actor] and row["selected_code_id"] == selection
            assert bytes.fromhex(row["raw_state"]) == expected[actor], (i, actor, "state")
            assert balance(row, 7) == tokens[actor], (i, actor, "ECC")
            assert balance(row) - balance(previous[actor]) == change[actor], (i, actor, "SHELL")
        previous = current
        history.append(dict(actor=who, action=action, status=codes, phase=phase, attempt=attempt, ecc7=tokens))
    replay = read(root, "replay")
    assert replay["status"] == "ok" and replay["receipt_count"] == len(journal["receipts"])
    for key in ("account_state_root", "registry_root", "accepted_input_count", "cumulative_fee_shells"):
        assert replay[key] == journal[key]
    assert sum(state[35] for state in expected.values()) == 1
    return history


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Enable Python assertions")
    root = Path(sys.argv[1])
    if len(sys.argv) == 5:
        run(root, Path(sys.argv[2]), *sys.argv[3:])
    trace = check(root, root.name)
    print(json.dumps(trace, indent=2))
