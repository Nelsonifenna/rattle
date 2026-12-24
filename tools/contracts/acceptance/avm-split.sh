#!/usr/bin/env bash
# A06. Resolve a captured request under two explicit local SDK routing views.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
sdk=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to AVM SDK 0.7.7}")
(
  cd "$sdk"
  printf '%s  SHA256SUMS\n' c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
)
source_dir=$(realpath -e "$1")
mkdir -- "$2"
out=$(realpath -e "$2")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
python3 -B "$here/routing.py" "$source_dir" > "$out/route.json"
python3 -B - "$here" "$source_dir" <<'PY'
from pathlib import Path
import sys
sys.path.insert(0, sys.argv[1])
from routing import internal
line = (Path(sys.argv[2]) / "call-1.tsv").read_text().splitlines()[1]
request = internal(dict(entry.split("=", 1) for entry in line.split("\t")))
Path("request.bin").write_bytes(request)
PY
cp -R "$sdk/host" .
mkdir -p host/node/libs/avm-state-index/examples
cp "$here/../adapters/acki/split.rs" host/node/libs/avm-state-index/examples/split.rs
cargo +1.98.0 run --locked --offline --manifest-path host/Cargo.toml \
  --package avm-state-index --example split > routes.txt
cp views.bin mask.bin request.bin routes.txt host/PROVENANCE.md "$out"
python3 -B "$here/split.py" "$source_dir" "$out" >"$out/split.json"
cat "$out/split.json"
