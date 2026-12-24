#!/usr/bin/env python3
"""Replay local captures offline. Reindex mutations to exercise semantic checks."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DRIVER = Path(os.environ.get("WC_DRIVER", ROOT / "target/debug/rattle-contract"))


def read(path):
    return json.loads(path.read_bytes())


def command(*args, expected=0):
    run = subprocess.run([DRIVER, *args], capture_output=True, check=False)
    if run.returncode != expected:
        raise RuntimeError((run.returncode, run.stdout, run.stderr))
    return json.loads(run.stdout)


def reindex(folder):
    files = []
    for path in sorted(folder.rglob("*")):
        if path.is_file() and path.name != "index.json":
            raw = path.read_bytes()
            files.append(dict(path=path.relative_to(folder).as_posix(),
                              sha256=hashlib.sha256(raw).hexdigest(), size=len(raw)))
    index = json.dumps(dict(files=files, schema="wc/bundle-index/1"),
                       separators=(",", ":"), sort_keys=True).encode()
    (folder / "index.json").write_bytes(index)
    return hashlib.sha256(index).hexdigest()


def check(run, temp):
    project = temp / "project"
    command("init", "--target", "near-wasm-v1", "--out", project)
    command("lock", "--project", project, "--update")

    def bind(folder, index, module, expected=0):
        return command("bind", "--snapshot", folder, "--index-sha256", index,
                       "--project", project, "--wasm", run / "wasm" / (module + ".wasm"),
                       expected=expected)

    for name, module in [("publisher", "global"), ("global-hash", "yield"),
                         ("global-account", "yield"), ("immutable", "yield"),
                         ("switched", "near-codecs")]:
        result = read(run / f"{name}-result.json")
        bound = bind(run / name, result["indexSha256"], module)
        assert bound["codeBinding"] == "exact-bytes"
        assert not bound["deployedEligible"] and not bound["historicalEligible"]
        assert bound["snapshot"] == result["snapshot"]
        if name != "publisher":
            receipt = read(run / f"revision-{name}.json")["receipts"][0]
            assert receipt["block"] == bound["snapshot"]["block"]
            assert receipt["receiver"] == bound["snapshot"]["receiver"]
    empty = read(run / "empty-result.json")
    assert bind(run / "empty", empty["indexSha256"], "global", 5)["codeBinding"] == "unknown"
    index = read(run / "switched-result.json")["indexSha256"]
    assert bind(run / "switched", index, "yield", 5)["codeBinding"] == "different"

    for name, path, message in [
        ("other block", "rpc/008.response.json", "Cross-block"),
        ("missing page", "rpc/008.response.json", "Missing response 8"),
        ("global conflict", "rpc/006.response.json", "global bytes disagree"),
        ("invented verdict", "snapshot.json", "reconstructed capture"),
        ("repeated key", "rpc/008.response.json", "duplicate key"),
    ]:
        root = temp / name
        shutil.copytree(run / "global-account", root)
        dest = root / path
        doc = read(dest)
        if name == "missing page":
            dest.unlink()
        else:
            if name == "other block":
                doc["result"]["block_hash"] = read(run / "switched/snapshot.json")["block"]
            if name == "repeated key":
                doc["result"]["values"][0] = read(root / "rpc/007.response.json")["result"]["values"][0]
            if name == "global conflict":
                doc["result"]["hash"] = read(run / "switched/snapshot.json")["codeHash"]
            if name == "invented verdict":
                doc["historicalEligible"] = True
            dest.write_text(json.dumps(doc))
        refusal = bind(root, reindex(root), "yield", 5)["error"]
        assert message in refusal["message"], refusal
    print("Replayed six captures and rejected stale code and five reindexed mutations")


if __name__ == "__main__":
    if not __debug__:
        sys.exit("Run the mutation checks with assertions enabled")
    with tempfile.TemporaryDirectory() as work:
        check(Path(sys.argv[1]).resolve(), Path(work))
