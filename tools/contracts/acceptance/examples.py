"""Cross-check the SDK example runs and retain only public evidence."""
from hashlib import sha256
import json
from pathlib import Path
from shutil import copyfile
import struct
import sys


def read(path):
    return json.loads(path.read_bytes())


def rows(path, name):
    return [read(p) for p in sorted(path.glob(f"???-{name}.stdout"))]


def check(root):
    passed = read(root / "passed.json")
    assert passed["passed"] and passed["authorized_upgrade_passed"] and passed["source_contract_tests"]
    for name in ("contract-a-v1", "contract-a-v2", "contract-b", "contract-batch-patch",
                 "contract-b-failure", "wallet"):
        files = (read(root / "failure-artifacts.json") if name == "contract-b-failure"
                 else read(root / "artifacts.json")[name])
        assert set(files) == {"contract.wasm", "contract.acab", "contract.descriptor"}
        for file, digest in files.items():
            assert sha256((root / name / file).read_bytes()).hexdigest() == digest
    before, rejected, after = rows(root / "version-upgrade", "call")
    assert before["selected_code_id"] != after["selected_code_id"]
    assert [bytes.fromhex(item["raw_state"])[16] for item in (before, after)] == [1, 2]
    assert "RouteRequiresFee" in rejected["error"]
    assert [r["status"] for r in rows(root / "version-upgrade", "upgrade")] == ["error", "error", "ok"]
    patch = rows(root / "contract-batch-patch", "call")
    assert "AccountKeyNotAllowed" in patch[-1]["error"]
    assert "process_batch" not in read(root / "admission.json")["contract-batch-patch"]["exports"]
    counts = {}
    for case in ("version-upgrade", "contract-b", "contract-batch-patch", "trap", "out-of-fuel", "invalid-event"):
        path = root / case
        roots = read(path / "roots.json")
        for key in ("account_state_root", "registry_root", "internal_event_ring_root"):
            assert roots[key] == roots["public_command_replay_roots"][key]
        for folder in (path, root / (case + "-command-replay")):
            inspect, = rows(folder, "inspect")
            replay, = rows(folder, "replay")
            assert replay["status"] == inspect["status"] == "ok"
            assert replay["receipt_count"] == replay["accepted_input_count"] == len(roots["receipts"])
            assert inspect["receipts"] == roots["receipts"]
            for key in ("account_state_root", "registry_root", "cumulative_fee_shells"):
                assert replay[key] == inspect[key] == roots["receipts"][-1][key]
        if case not in ("version-upgrade", "contract-batch-patch"):
            first, last = rows(path, "events")
            assert last["events"][:first["count"]] == first["events"]
            assert last["count"] == len(last["events"]) == first["count"] + (2 if case == "contract-b" else 0)
        counts[case] = len(roots["receipts"])
    directory = root / "reads"
    final = read(directory / "final.json")
    replay = read(directory / "replay.json")
    reader = read(directory / "reader.json")
    assert len({a["address"].split(":")[0] for a in final["accounts"]}) == 3
    assert reader["address"] == read(directory / "funding.json")["address"]
    assert bytes.fromhex(reader["raw_state"])[:22] == struct.pack("<IBQBQ", 3, 5, 104, 1, 33)
    assert [r.get("status_code", 0) for r in rows_by_method(directory, "ask")] == [0, 0, 0, 43]
    assert [r["status_code"] for r in rows_by_method(directory, "read")] == [1603]
    assert final["queue"]["message_count"] == 0 and replay["status"] == "ok"
    for key in ("account_state_root", "registry_root", "accepted_input_count", "cumulative_fee_shells"):
        assert replay[key] == final[key]
    counts["internal-event-reads"] = replay["receipt_count"]
    return counts


def rows_by_method(directory, method):
    return [read(p) for p in sorted(directory.glob(f"params.{method}-*.json"))]


def collect(source, sdk, out):
    for pattern in ("*.json", "*-build.stderr", "*-build.stdout", "*/roots.json",
                    "*/???-*.stdout", "*/???-*.stderr", "*/???-*.argv.json"):
        for path in source.glob(pattern):
            dest = out / path.relative_to(source)
            dest.parent.mkdir(exist_ok=True)
            copyfile(path, dest)
    for case in [*read(source / "artifacts.json"), "contract-b-failure"]:
        (out / case).mkdir(exist_ok=True)
        for file in ("contract.acab", "contract.descriptor", "contract.wasm"):
            copyfile(sdk / "examples" / case / "target/avm" / file, out / case / file)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Enable Python assertions")
    if len(sys.argv) == 4:
        collect(*map(Path, sys.argv[1:]))
    print(json.dumps(check(Path(sys.argv[-1])), indent=2))
