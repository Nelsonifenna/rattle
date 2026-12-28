#!/usr/bin/env bash
# Run the archived driver in a project outside the checkout
set -euo pipefail
source docs/install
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
python3 .github/scripts/release_evidence.py wasm "$work/prefix/wasm" rattle/build/rattle
bash .github/scripts/wasm-check.sh "$work" stage
cp "$RUNNER_TEMP/extended-checks/wasm.json" candidate/wasm.json
echo "digest=$(cut -d' ' -f1 candidate/SHA256SUMS.wasm)" >> "$GITHUB_OUTPUT"
