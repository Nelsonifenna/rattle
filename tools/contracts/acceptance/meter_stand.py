"""Collect execution traces from an isolated AVM stand, using the same guest on both hosts."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from meter import ACTORS, BOOT, BOUNDARIES, CASES, FUNDS, PREPARE, encoded


class Stand:
    def __init__(self, sdk, work):
        self.binary = sdk / "bin/avm-local-stand"
        self.profile = sdk / "profiles/wasmtime-release-profile.v1"
        self.work = work
        self.state = work / "state"
        self.addresses = {}
        self.time = ["--block-time", "1800000000", "--created-at", "1800000000",
                     "--expire-at", "1800003600", "--fuel-fee-shells", "1000"]

    def run(self, command, *args, trace=False, status=0):
        argv = [self.binary, command, "--state", self.state, "--wasmtime-profile", self.profile, *args]
        if loader := os.environ.get("AVM_SDK_LOADER"):
            argv.insert(0, loader)
        env = {k: v for k, v in os.environ.items() if not k.startswith("AVM_")}
        log = self.work / "run.tsv"
        memory = self.work / "memory.jsonl"
        if trace:
            log.unlink(missing_ok=True)
            memory.unlink(missing_ok=True)
            env.update(AVM_COMBINED_EXECUTION_PATH=str(log), AVM_MEMORY_REPORT=str(memory))
        result = subprocess.run(argv, capture_output=True, env=env, timeout=60)
        if result.returncode != status:
            raise RuntimeError((command, result.returncode, result.stdout[:500], result.stderr[:300]))
        data = json.loads(result.stdout)
        if not trace:
            return data
        runs = [dict(p.split("=", 1) for p in line.split("\t")) for line in log.read_text().splitlines()]
        return dict(call=data, runs=runs, memory=json.loads(memory.read_bytes()))

    def deploy(self, art):
        identities = self.run("init")["identities"]
        for name, key in ACTORS.items():
            init = bytes(128)
            if name == "ledger":
                init = bytes.fromhex("".join(self.addresses[a].replace(":", "") for a in ("buyer", "worker")))
            if name == "buyer":
                code = ["--wasm", art / "contract.wasm", "--acab", art / "contract.acab",
                        "--descriptor", art / "contract.descriptor"]
            else:
                code = ["--package-id", package, "--selected-code-id", selection, "--identity", key]
            args = [*code, "--salt-hex", name.encode().hex(),
                    "--owner-id", identities[key.replace("-", "_")], "--init-json",
                    json.dumps("0x" + init.hex()), *self.time]
            address = self.run("deploy", "--quote-address", *args)["address"]
            self.run("fund-user", "--address", address, "--shells", "2000000")
            self.run("deploy", *args)
            self.addresses[name] = address
            if name == "buyer":
                registry = self.run("inspect")["registry_entries"]
                package, = [e["key"][2:] for e in registry if e["key"].startswith("01")]
                selection, = [e["key"][2:] for e in registry if e["key"].startswith("02")]
            if FUNDS[name]:
                self.run("fund-user", "--address", address, "--shells", "1000",
                         "--extra-currencies", f"7:{FUNDS[name]}")
        return identities

    def snapshot(self):
        return {who: self.run("inspect", "--account", addr) for who, addr in self.addresses.items()}

    def call(self, step, wrong_key=False):
        who = step[0]
        body = encoded(step, self.addresses["ledger"])
        return self.run("call", "--address", self.addresses[who], "--method", "meter.command",
                        "--args-json", json.dumps("0x" + body.hex()), "--extra-currencies", "",
                        "--identity", "user" if wrong_key else ACTORS[who], *self.time,
                        trace=not wrong_key, status=2 if wrong_key else 0)

    def collect(self, plan, journal):
        rows = []
        for step in plan:
            row = self.call(step)
            current = self.run("inspect")
            prefix = len(journal["receipts"])
            assert current["receipts"][:prefix] == journal["receipts"]
            row.update(accounts=self.snapshot(), receipts=current["receipts"][prefix:],
                       queue=current["queue"], fees=current["cumulative_fee_shells"])
            rows.append(row)
            journal = current
        return rows, journal


def collect(sdk, art, dest):
    dest.mkdir()
    with tempfile.TemporaryDirectory() as work:
        stand = Stand(sdk, Path(work))
        ids = stand.deploy(art)
        initial = stand.run("inspect")
        accounts = stand.snapshot()
        rejected = stand.call(BOOT[0], wrong_key=True)
        assert stand.run("inspect") == initial
        setup, base = stand.collect(BOOT, initial)
        common = dict(identities=ids, initial=initial, accounts=accounts,
                      rejected=rejected, setup=setup, linked=base)

        def branches(start, plans):
            original = stand.state.read_bytes()
            for label, plan in plans.items():
                stand.state.write_bytes(original)
                steps, final = stand.collect(plan, start)
                replay = stand.run("replay")
                result = dict(steps=steps, final=final, replay=replay)
                (dest / f"{label}.json").write_text(json.dumps(result))
            stand.state.write_bytes(original)

        branches(base, BOUNDARIES)
        common["prepare"], base = stand.collect(PREPARE, base)
        common["base"] = base
        (dest / "base.json").write_text(json.dumps(common))
        branches(base, CASES)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Enable Python assertions")
    collect(*map(Path, sys.argv[1:]))
