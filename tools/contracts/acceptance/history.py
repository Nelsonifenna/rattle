#!/usr/bin/env python3
"""Stage GraphQL records for the SDK parser. Preserve the source of each fact."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess


def require(ok, message):
    if not ok:
        raise ValueError(message)


def registry(source, target, capture):
    """Keep the bundled test registry out of independent network captures."""
    override = os.environ.get("AVM_SYSTEM_MINTERS") if capture else None
    if not capture:
        raw, origin = (source / "system-minters.txt").read_bytes(), "SDK fixture"
    elif override:
        with Path(override).open("rb") as stream:
            raw = stream.read(1024 * 1024 + 1)
        require(len(raw) <= 1024 * 1024, "Minter registry too large")
        origin = "supplied"
    else:
        raw, origin = b"", "SDK default (empty)"
    text = raw.decode("ascii").replace("\r\n", "\n")
    previous = None
    for line in text.removesuffix("\n").split("\n") if text else ():
        require(re.fullmatch(r"[a-f0-9]{64}:[a-f0-9]{64} [a-f0-9]{64} (0|[1-9][0-9]{0,9})", line),
                "Invalid system minter")
        address, code, currency = line.split()
        key = address, code, int(currency)
        require(key[2] < 2**32 and (previous is None or previous < key), "Invalid minter order or ID")
        previous = key
    (target / "system-minters.txt").write_bytes(raw)
    return {"source": origin, "sha256": hashlib.sha256(raw).hexdigest()}


def snapshot(capture, digest, bound):
    require(bound["operation"] == "audit" and bound["indexSha256"] == digest, "Unbound snapshot")
    snap = bound["findings"]
    require(snap["target"] == "acki-avm-v2" and snap["anchor"] == "latest-only", "Expected AVM")
    index = (capture / "index.json").read_bytes()
    require(hashlib.sha256(index).hexdigest() == digest, "Changed index")
    hashes = {e["path"]: e["sha256"] for e in json.loads(index)["files"]}

    def read(path):
        raw = (capture / path).read_bytes()
        require(hashlib.sha256(raw).hexdigest() == hashes[path], "Changed response")
        return raw

    return snap, read


def base_image(target, ordinal, scope, capture, digest):
    """Supply candidate bytes only. The SDK must reproduce an old hash at this address."""
    driver = os.environ.get("WC_DRIVER", "rattle-contract")
    result = subprocess.check_output([driver, "audit", "avm-events", "--evidence", capture,
                                      "--index-sha256", digest], timeout=60)
    snap, read = snapshot(Path(capture), digest, json.loads(result))
    for key in ("network", "genesis", "projectLockSha256"):
        require(snap.get(key) == scope.get(key), f"Base snapshot differs in {key}")
    account = snap["account"]
    require(account and account["state"] == "active" and account["storageDue"] is None,
            "Expected an active base account without rent debt")
    initial = [r for r in snap["events"]["records"] if r["name"] == "avm.account.init"]
    require(len(initial) == 1, "Base capture needs exactly one avm.account.init event")
    selection = initial[0]
    # The driver checked the complete account envelope, including its final data field.
    blob = base64.b64decode(json.loads(read("rpc/000.response.json"))["boc"], validate=True)
    size = int(account["dataBytes"])
    require(0 <= size <= len(blob), "Incomplete base account data")
    (target / f"base-{ordinal}.bin").write_bytes(blob[len(blob) - size:])
    return {"indexSha256": digest, "receiver": snap["receiver"], "anchor": snap["anchor"],
            "endpoint": snap["endpoint"], "observedAt": snap["observedAt"],
            "initBlock": selection["block"], "selectedCode": selection["initialSelection"]["selectedCode"],
            "accountHash": account["accountHash"], "storageBytes": account["storageBytes"],
            "balances": [{"currencyId": int(b["ecc"]), "amount": b["amount"]} for b in account["balances"]]}


def prepare(fixtures, out, capture=None, digest=None, bases=()):
    target = fixtures / "review"
    source = fixtures / "shellnet"
    if capture is None:
        require(not bases, "Base images need a captured history")
        raw = (source / "events.json").read_bytes()
        edges = json.loads(raw)["data"]["blockchain"]["avm_events"]["edges"]
        blocks = {path.stem[6:]: path for path in source.glob("block-*.json")}
        rows = [e["node"] for e in edges if e["node"]["block_id"] in blocks]
        require(len(edges) == 5 and len(rows) == len(blocks) == 2, "Unexpected SDK event corpus")
        provenance = {"source": "SDK Shellnet fixtures", "sha256": hashlib.sha256(raw).hexdigest(),
                      "indexed": len(edges), "withoutBlock": len(edges) - len(rows)}
    else:
        bound = json.loads((out / "audit.json").read_bytes())
        snap, read = snapshot(capture, digest, bound)
        events = snap["events"]
        require("includeBlocks" not in events, "Use rattle-contract history for --include-block")
        rows = []
        for i in range(1, events["pages"] + 1):
            page = json.loads(read(f"rpc/{i:03}.response.json"))
            rows.extend(edge["node"] for edge in page["data"]["blockchain"]["avm_events"]["edges"])
        require(rows and len(rows) == len(events["records"]), "Expected indexed events")
        blocks = {}
        for record in events["blocks"]:
            path = record["response"]
            require(re.fullmatch(r"rpc/\d{3}\.response\.json", path), "Invalid response path")
            blocks[record["id"]] = path
        require(set(blocks) == {row["block_id"] for row in rows}, "Capture with --events --event-blocks")
        provenance = {"source": "capture", "indexSha256": digest, "indexed": len(rows),
                      "withoutBlock": 0, "network": snap["network"], "receiver": snap["receiver"],
                      "genesis": snap["genesis"], "genesisTrust": snap["genesisTrust"],
                      "endpoint": snap["endpoint"], "projectLockSha256": snap.get("projectLockSha256"),
                      "eventWindow": events.get("window")}
        if bases:
            provenance["baseImages"] = [base_image(target, i, snap, path, sha)
                                        for i, (path, sha) in enumerate(bases)]
    provenance["systemMinters"] = registry(source, target, capture)
    (out / "system-minters.txt").write_bytes((target / "system-minters.txt").read_bytes())
    for block, file in blocks.items():
        require(re.fullmatch("[0-9a-f]{64}", block), "Invalid block ID")
        (target / f"block-{block}.json").write_bytes(file.read_bytes() if capture is None else read(file))
    (target / "events.json").write_text(json.dumps(rows))
    (target / "source.json").write_text(json.dumps(provenance))
    (out / "source.json").write_text(json.dumps(provenance, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("fixtures", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("capture", type=Path, nargs="?")
    parser.add_argument("digest", nargs="?")
    parser.add_argument("--base", nargs=2, action="append", default=[])
    args = parser.parse_args()
    try:
        prepare(args.fixtures, args.out, args.capture, args.digest, args.base)
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as exc:
        raise SystemExit(f"Incomplete AVM history: {exc}") from exc
