#!/usr/bin/env bash
# A03. Parse external messages from A05 without using any network client.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
sdk=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to AVM SDK 0.7.7}")
(
  cd "$sdk"
  printf '%s  SHA256SUMS\n' c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
)
boundary=$(realpath -e "$1")
python3 "$here/boundary.py" "$boundary"
mkdir -- "$2"
out=$(realpath "$2")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
cp -R "$sdk/host" .
cp "$sdk/profiles/wasmtime-release-profile.v1" profile
mkdir -p host/node/libs/avm-external-ingress/examples
cp "$here/../adapters/acki/ingress.rs" host/node/libs/avm-external-ingress/examples/wc.rs
python3 - "$boundary" <<'PY'
from pathlib import Path
import json
import sys

source = Path(sys.argv[1])
owner = json.loads((source / "init.json").read_bytes())["identities"]["developer"]
Path("owner").write_bytes(bytes.fromhex(owner))
for i in range(1, 6):
    call = json.loads((source / f"call-{i}.json").read_bytes())
    line, = (source / f"call-{i}.tsv").read_text().splitlines()
    fields = dict(pair.split("=", 1) for pair in line.split("\t"))
    data = bytes.fromhex(fields["input"])
    start = 286 + int.from_bytes(data[282:286], "little")
    length = int.from_bytes(data[start:start+4], "little")
    if len(data) != start + 4 + length + 8:
        raise ValueError("Unexpected guest input framing")
    Path(f"message-{i}").write_bytes(data[start+4:start+4+length])
    Path(f"id-{i}").write_bytes(bytes.fromhex(call["receipt"]["message_id"]))
PY
export CARGO_NET_OFFLINE=true
cargo +1.98.0 run --offline --locked --manifest-path host/Cargo.toml \
  --package avm-external-ingress --example wc > "$out/nonce.txt"
cp host/PROVENANCE.md "$out"
sha256sum message-* id-* profile >"$out/inputs.sha256"
cat "$out/nonce.txt"
