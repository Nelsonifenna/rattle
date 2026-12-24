#!/usr/bin/env python3
"""Stage GraphQL records for the SDK parser. Preserve the source of each fact."""
import hashlib
import json
from pathlib import Path
import re
import sys


def require(ok, message):
    if not ok:
        raise ValueError(message)


def prepare(fixtures, out, capture=None, digest=None):
    target = fixtures / "review"
    source = fixtures / "shellnet"
    if capture is None:
        raw = (source / "events.json").read_bytes()
        edges = json.loads(raw)["data"]["blockchain"]["avm_events"]["edges"]
        blocks = {path.stem[6:]: path for path in source.glob("block-*.json")}
        rows = [e["node"] for e in edges if e["node"]["block_id"] in blocks]
        require(len(edges) == 5 and len(rows) == len(blocks) == 2, "Unexpected SDK event corpus")
        provenance = {"source": "SDK Shellnet fixtures", "sha256": hashlib.sha256(raw).hexdigest(),
                      "indexed": len(edges), "withoutBlock": len(edges) - len(rows)}
    else:
        bound = json.loads((out / "audit.json").read_bytes())
        require(bound["operation"] == "audit" and bound["indexSha256"] == digest, "Unbound snapshot")
        snap = bound["findings"]
        index = (capture / "index.json").read_bytes()
        require(hashlib.sha256(index).hexdigest() == digest, "Changed index")
        hashes = {e["path"]: e["sha256"] for e in json.loads(index)["files"]}

        def read(path):
            raw = (capture / path).read_bytes()
            require(hashlib.sha256(raw).hexdigest() == hashes[path], "Changed response")
            return raw

        require(snap["target"] == "acki-avm-v2" and snap["anchor"] == "latest-only", "Expected AVM")
        events = snap["events"]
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
                      "withoutBlock": 0, "network": snap["network"], "receiver": snap["receiver"]}
    for block, file in blocks.items():
        require(re.fullmatch("[0-9a-f]{64}", block), "Invalid block ID")
        (target / f"block-{block}.json").write_bytes(file.read_bytes() if capture is None else read(file))
    (target / "events.json").write_text(json.dumps(rows))
    (out / "source.json").write_text(json.dumps(provenance, indent=2) + "\n")


if __name__ == "__main__":
    args = (Path(sys.argv[3]), sys.argv[4]) if len(sys.argv) > 3 else ()
    try:
        prepare(Path(sys.argv[1]), Path(sys.argv[2]), *args)
    except (ValueError, KeyError, TypeError, OSError) as exc:
        raise SystemExit(f"Incomplete AVM history: {exc}") from exc
