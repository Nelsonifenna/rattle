"""Bind a fresh AnTT theorem to the price body in the local AVM guest."""
import argparse
import hashlib
import itertools
import json
import os
from pathlib import Path
import random
import shutil
import subprocess

from meter import MAX, price, read

HERE = Path(__file__).resolve().parent
MODEL = HERE.parent / "model"
SOURCE = HERE.parent / "adapters/acki/metered/proof"
BAZEL = "7f775b54bbec487efaf0f49ccda1d2ed02cd34f582edfdd6aeeec76e39ef585c"
RATTLE = "f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0"


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def extract(root, work):
    driver = Path(os.environ.get("WC_DRIVER", HERE.parent / "target/debug/rattle-contract")).resolve(strict=True)
    guest = root / "contract.wasm"

    def audit(file, expected):
        p = subprocess.run([driver, "audit", "metered-price", "--evidence", file], capture_output=True, timeout=30)
        assert p.returncode == expected, p.stderr
        return json.loads(p.stdout)

    doc = audit(guest, 0)
    assert doc == read(root / "price.json")
    data = doc["findings"]
    assert data["wasmSha256"] == sha(guest) and data["signature"] == "(i32,i32,i32)->(i32)"
    raw, start = bytearray(guest.read_bytes()), data["bodyOffset"]
    body = raw[start:start+29]
    assert body.hex() == data["bodyHex"] and hashlib.sha256(body).hexdigest() == data["bodySha256"]
    assert body[10:13] == b"\x42\xe8\x07"
    raw[start+11] += 1
    changed = work / "changed.wasm"
    changed.write_bytes(raw)
    assert audit(changed, 4)["error"]["code"] == "METERED_PRICE_MISMATCH"
    return data, body, raw[start:start+29]


def standalone(body):
    def section(tag, payload):
        assert len(payload) < 128
        return bytes([tag, len(payload)]) + payload

    return (b"\0asm\1\0\0\0" + section(1, bytes([1, 96, 3, 127, 127, 127, 1, 127]))
            + section(3, bytes([1, 0])) + section(7, b"\1\6charge\0\0")
            + section(10, bytes([1, len(body)]) + body))


def prove(work, body, changed):
    version = (MODEL / ".rattle-version").read_text().strip()
    prefix = Path(os.environ.get("RATTLE_PREFIX", Path.home() / ".local"))
    source = (prefix / "share/rattle" / version / "source").resolve(strict=True)
    bazel = Path(os.environ["WC_BAZEL_PATH"]).resolve(strict=True)
    assert sha(source / "rattle/build/rattle") == RATTLE and sha(bazel) == BAZEL
    for folder in ("src", "proofs", "specs"):
        (work / folder).mkdir()
    for name in (".bazelversion", ".rattle-version", "BUILD.bazel", "MODULE.bazel",
                 "MODULE.bazel.lock", "proofs/Lib.antt"):
        shutil.copyfile(MODEL / name, work / name)
    shutil.copyfile(SOURCE / "src/main.rt", work / "src/main.rt")
    (work / ".rattle").symlink_to(source)
    command = [bazel, "--batch", "--ignore_all_rc_files"]
    if "WC_BAZEL_ROOT" in os.environ:
        command.append("--output_user_root=" + str(Path(os.environ["WC_BAZEL_ROOT"]).resolve()))
    command += ["build", "//:program", "--jobs=3", "--local_resources=memory=8192",
                "--repository_disable_download", "--lockfile_mode=error", "--noshow_progress", "--color=no"]
    if "WC_REPOSITORY_CACHE" in os.environ:
        command.append("--repository_cache=" + str(Path(os.environ["WC_REPOSITORY_CACHE"]).resolve(strict=True)))
    spec = (SOURCE / "specs/Lib.antt").read_text()
    for name, code in [("changed", changed), ("price", body)]:
        module = work / f"{name}-leaf.wasm"
        module.write_bytes(standalone(code))
        # Only decimal byte literals cross into the checked source.
        rows = [spec]
        for term, label, captured in [("image", "body", code), ("witness", "module", module.read_bytes())]:
            values = ", ".join(map(str, captured))
            rows += [f"pub captured_{label} : {term} ≡ [ {values} ]", f"captured_{label} = refl", ""]
        (work / "specs/Lib.antt").write_text("\n".join(rows))
        log = work / f"{name}.log"
        with log.open("wb") as stream:
            run = subprocess.run(command, cwd=work, stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT,
                                 env=dict(HOME=str(Path.home()), PATH="/usr/bin:/bin"), timeout=1800)
        if name == "changed":
            assert run.returncode == 1 and "captured_body = refl" in log.read_text(), log
        else:
            assert run.returncode == 0, log
    binary = work / "bazel-bin/program"
    theorem, verdict = binary.with_suffix(".theorem"), binary.with_suffix(".verdict")
    assert theorem.stat().st_size and binary.stat().st_size and binary.read_bytes() == verdict.read_bytes()
    return binary


def compare(work, binary):
    limits = (0, 1, 2, 17, 30, 37, 375, 999, 1000, 1001, 65535, 65536, 2**31-1, 2**31, MAX-1, MAX)
    cases = list(itertools.product(limits, repeat=3))
    rng = random.Random(42)
    cases += [tuple(rng.getrandbits(32) for _ in range(3)) for _ in range(4096)]
    js = subprocess.run(["node", HERE / "meter_leaf.mjs", work / "price-leaf.wasm", work / "changed-leaf.wasm"],
                        input=json.dumps(cases), text=True, stdout=subprocess.PIPE, timeout=60, check=True)
    actual = []
    for i in range(0, len(cases), 256):
        args = [",".join(map(str, triple)) for triple in cases[i:i+256]]
        actual.extend(subprocess.check_output([binary, *args], text=True, timeout=30).splitlines())
    for triple, result, wasm in zip(cases, actual, json.loads(js.stdout), strict=True):
        paid, refund = map(int, result.split())
        assert paid == price(*triple) == wasm and paid + refund == triple[2], triple
    return len(cases)


def check(root, work):
    work.mkdir(mode=0o700)
    audit, body, changed = extract(root, work)
    binary = prove(work, body, changed)
    count = compare(work, binary)
    files = ("src/main.rt", "specs/Lib.antt", "proofs/Lib.antt", "BUILD.bazel", "MODULE.bazel",
             "MODULE.bazel.lock", "price-leaf.wasm", "bazel-bin/program", "bazel-bin/program.theorem")
    return dict(scope="price leaf and abstract transitions", implementationEquivalence="not-proved",
                compiler=RATTLE, bazel=BAZEL, guest=audit, checkedInputs=count, changedDivisor="rejected",
                sha256={k: sha(work / k) for k in files})


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Enable Python assertions")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stand", type=Path)
    parser.add_argument("workspace", type=Path, help="New directory for the pinned proof")
    args = parser.parse_args()
    print(json.dumps(check(args.stand.resolve(strict=True), args.workspace.resolve()), indent=2, sort_keys=True))
