#!/usr/bin/env python3
"""Synthetic offline acceptance checks for causal A/B schedule interleavings."""
import argparse
import itertools
import subprocess
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "schedule-fixture.json"


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def apply(state, cmd):
    kind, ticket, amount, peer = (cmd[k] for k in ("kind", "ticket", "amount", "peer"))
    effects = []
    if kind == "reserve":
        require(ticket not in state["seen"] and 0 < amount <= state["free"], "invalid reserve")
        state["free"] -= amount
        state["pending"][ticket] = {"amount": amount, "peer": peer}
        state["seen"].add(ticket)
        effects.append(f"send:{ticket}:{peer}:{amount}")
    elif kind in ("commit", "resolve_refusal"):
        if kind == "resolve_refusal" and ticket in state["seen"] and ticket not in state["pending"]:
            return effects
        require(state["pending"].get(ticket) == {"amount": amount, "peer": peer}, f"ticket/peer mismatch: {ticket}/{peer}")
        del state["pending"][ticket]
        if kind == "commit":
            state["done"][peer] = state["done"].get(peer, 0) + amount
        else:
            state["free"] += amount
    elif kind != "handler_failed":
        raise AssertionError(f"unknown command {kind}")
    check_invariants(state)
    return effects


def check_invariants(state):
    pending_total = sum(v["amount"] for v in state["pending"].values())
    require(state["free"] >= 0, "negative free balance")
    require(state["free"] + pending_total + sum(state["done"].values()) == state["issued"], "conservation violated")
    require(set(state["pending"]).issubset(state["seen"]), "pending ticket was never consumed/allocated")
    require(all(v["amount"] > 0 and v["peer"] for v in state["pending"].values()), "invalid pending ownership")


def replay(commands, initial):
    state = {**initial, "pending": {}, "done": {}, "seen": set()}
    for cmd in commands:
        if cmd["kind"] == "handler_failed" and cmd["ticket"] not in state["pending"]:
            raise AssertionError(f"dependency violation: {cmd['id']} before reserve")
        if cmd["kind"] in ("commit", "resolve_refusal") and cmd["ticket"] not in state["pending"]:
            if cmd["kind"] == "resolve_refusal" and cmd["ticket"] in state["seen"]:
                continue  # duplicate resolution is an idempotent no-op
            raise AssertionError(f"dependency violation: {cmd['id']} before reserve")
        apply(state, cmd)
    return state


MODEL = HERE.parent / "model/bazel-bin/program"


def main(argv=None, model=MODEL):
    parser = argparse.ArgumentParser()
    parser.add_argument("--max-schedules", type=int, default=16, choices=range(17))
    parser.add_argument("--rattle", action="store_true", help="Run the locally built model for each ordering")
    args = parser.parse_args(argv)
    fixture = json.loads(FIXTURE.read_text())
    commands = fixture["commands"]
    by_id = {c["id"]: c for c in commands}
    require(len(by_id) == len(commands), "duplicate command IDs")
    deps = [(by_id[a]["id"], by_id[b]["id"]) for a, b in fixture["dependencies"]]
    valid = []
    failure = None
    explored = 0
    for order in itertools.permutations(commands):
        positions = {c["id"]: i for i, c in enumerate(order)}
        if all(positions[a] < positions[b] for a, b in deps):
            valid.append(order)
            if failure or len(valid) > args.max_schedules:
                continue
            terminal = replay(order, fixture["initial"])
            if args.rattle:
                codes = [str(commands.index(cmd) + 1) for cmd in order]
                try:
                    result = subprocess.run([model, *codes], capture_output=True, check=True, timeout=5)
                    lines = result.stdout.decode("ascii").splitlines()
                    if len(lines) != len(order) or any(len(row.split()) != 8 for row in lines):
                        raise ValueError("incomplete step record")
                    parsed = [list(map(int, row.split())) for row in lines]
                except (OSError, ValueError, subprocess.SubprocessError) as error:
                    failure = dict(code="WORKER_FAILED", reason=type(error).__name__,
                                   status=getattr(error, "returncode", None), index=explored)
                    continue
                state = {**fixture["initial"], "pending": {}, "done": {}, "seen": set()}
                for code, cmd, line in zip(codes, order, parsed, strict=True):
                    effects = apply(state, cmd)
                    a = 1 if "A" in state["pending"] else 3 if "A" in state["seen"] else 0
                    b = 1 if "B" in state["pending"] else 2 if "B" in state["seen"] else 0
                    status = {"4": 2, "6": 3}.get(code, 0)
                    expected = [int(code), status, state["free"], state["done"].get("P", 0), state["done"].get("Q", 0), a, b, int(code) if effects else 0]
                    require(line == expected, f"Rattle diverged at {codes} step {code}: {line}")
            expected = fixture["expected_terminal"]
            require(terminal["free"] == expected["free"] and terminal["pending"] == expected["pending"] and terminal["done"] == expected["done"], f"wrong terminal ledger for {[c['id'] for c in order]}")
            explored += 1
    require(len(valid) == 15, f"expected 15 causally valid interleavings, got {len(valid)}")

    mutation = dict(by_id[fixture["wrong_peer_mutation"]["command"]])
    mutation["peer"] = fixture["wrong_peer_mutation"]["peer"]
    try:
        replay([by_id["reserve-B"], mutation], fixture["initial"])
    except AssertionError as error:
        require("mismatch" in str(error), f"wrong peer rejected for unexpected reason: {error}")
    else:
        raise AssertionError("wrong peer mutation was accepted")

    orders = [[c["id"] for c in order] for order in valid]
    print(json.dumps({"origin": "synthetic", "seed": "0", "rattle": args.rattle,
                      "explored": orders[:explored], "omitted": orders[explored:],
                      "requestedLimit": args.max_schedules, "failure": failure,
                      "required": len(valid), "wrongPeer": "rejected"}, indent=2))
    return 0 if explored == len(valid) else 5


if __name__ == "__main__":
    raise SystemExit(main())
