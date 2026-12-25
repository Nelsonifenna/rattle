#!/usr/bin/env bash
# C01. Keep the two independent executions and their original digest files.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
target=${1:?Use near-wasm-v1 or acki-avm-v2}
: "${2:?Choose a new directory}"
mkdir -- "$2"
out=$(realpath -e "$2")
bin=${WC_DRIVER:-"$here/../target/debug/rattle-contract"}
export WC_DRIVER="$bin"
"$bin" init --target "$target" --reference --approve-scope --out "$out/project"
"$bin" lock --project "$out/project" --update >"$out/lock.json"
"$bin" check --project "$out/project" --bundle "$out/bundle" >"$out/report.json"
index=$(jq -er .indexSha256 "$out/report.json")
"$bin" replay --bundle "$out/bundle" --index-sha256 "$index" >"$out/replay.json"
"$bin" reexecute --project "$out/project" --bundle "$out/bundle" --index-sha256 "$index" \
  --out "$out/again" >"$out/reexecution.json"
python3 -B "$here/fresh.py" "$out"
if [[ "$target" == acki-avm-v2 ]]; then
  python3 -B "$here/companions.py" "$out/bundle"
fi
