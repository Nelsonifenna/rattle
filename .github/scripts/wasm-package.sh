#!/usr/bin/env bash
# Run the archived driver in a project outside the checkout
set -euo pipefail
source docs/install
rollback_token=${GH_TOKEN:-}
unset GH_TOKEN GITHUB_TOKEN
root=$PWD
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
verify_archive incoming "$GITHUB_SHA" "$compiler" SHA256SUMS REVISION
mkdir -p rattle/build "$work/prefix/wasm"
tar -xzf "incoming/$compiler" -C rattle/build
bash tools/wasm/prepare.sh "$root" "$work/stage"
(cd antt && cargo build --locked -p antt)
bash tools/wasm/package.sh "$work/stage" candidate
verify_archive candidate "$GITHUB_SHA" "$wasm" "$wasm_sums" REVISION
tar -xzf "candidate/$wasm" -C "$work/prefix/wasm"
cmp rattle/build/rattle "$work/prefix/wasm/stage/compiler"
bash .github/scripts/wasm-check.sh "$work"
jq --arg w "$(cut -d' ' -f1 candidate/SHA256SUMS.wasm)" \
    --arg c "$(cut -d' ' -f1 incoming/SHA256SUMS)" --arg t "$(cut -d' ' -f1 candidate/SHA256SUMS.tolk)" \
    '.archives={wasm:$w,compiler:$c,tool:$t}' "$work/$wasm_report" > "candidate/$wasm_report"
cp incoming/{SHA256SUMS,rattle-linux-x86_64.tar.gz} "$work/"
cp candidate/* "$work/"
verify_wasm "$work" "$GITHUB_SHA"
GH_TOKEN="$rollback_token" bash tools/wasm/tests/rollback.sh "$work" "$GITHUB_SHA"
