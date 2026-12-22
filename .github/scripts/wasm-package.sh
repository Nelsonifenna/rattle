#!/usr/bin/env bash
# Run the archived driver in a project outside the checkout
set -euo pipefail
source docs/install
root=$PWD
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
verify_archive incoming "$GITHUB_SHA" "$compiler" SHA256SUMS REVISION
mkdir -p rattle/build "$work/prefix/wasm" "$work/external project"
tar -xzf "incoming/$compiler" -C rattle/build
bash tools/wasm/prepare.sh "$root" "$work/stage"
bash tools/wasm/package.sh "$work/stage" candidate
verify_archive candidate "$GITHUB_SHA" "$wasm" "$wasm_sums" REVISION
tar -xzf "candidate/$wasm" -C "$work/prefix/wasm"
cmp rattle/build/rattle "$work/prefix/wasm/stage/compiler"
GOBIN="$work" go install github.com/tetratelabs/wazero/cmd/wazero@v1.9.0
cp tools/wasm/tests/counter/main.rt "$work/external project/"
(
    cd "$work/external project"
    unset RATTLE_WASM_STAGE
    "$work/prefix/wasm/bin/rattle-wasm" build
    "$work/prefix/wasm/bin/rattle-wasm" run > actual
    cmp actual "$root/tools/wasm/tests/counter/expected.txt"
    "$work/prefix/wasm/bin/rattle-wasm" build --wasi
    "$work/wazero" run .rattle-wasm/program.wasi.wasm > actual
    cmp actual "$root/tools/wasm/tests/counter/expected.txt"
    cp "$root"/tools/wasm/tests/wasi/{main.rt,wasi.json} .
    "$work/prefix/wasm/bin/rattle-wasm" build --wasi
    "$work/wazero" run .rattle-wasm/program.wasi.wasm foo bar > actual
    printf 'args 3\nenvironment 0\npreopen false\n' | cmp - actual
    cp "$root"/tools/wasm/tests/ffi/{main.rt,ffi.json,ffi.mjs} .
    "$work/prefix/wasm/bin/rattle-wasm" build --ffi
    "$work/prefix/wasm/bin/rattle-wasm" run --ffi > actual
    printf '42 7\n' | cmp - actual
    printf 'fn main() -> u8 { 20 + 22 }\n' > main.rt
    "$work/prefix/wasm/bin/rattle-wasm" build
)
export RATTLE_WASM_STAGE="$work/prefix/wasm/stage"
node --test tools/wasm/tests/{counter/test,profile.test,threads.test,ffi.test,wasi.test}.mjs
(
    cd tools/wasm
    npm ci --ignore-scripts --no-audit --no-fund
    node_modules/.bin/playwright-core install --with-deps chromium firefox
    node tests/browser.mjs
)
(cd antt && cargo build --locked -p antt)
for project in . shared model core output; do
    (cd "tools/wasm/proofs/$project" && "$root/antt/target/debug/antt" check --no-cache src)
done
node tools/wasm/proofs/check.mjs
node tools/wasm/proofs/check-entry.mjs "$work/external project"
node --test tools/wasm/tests/entry.test.mjs
(cd "$work" && node "$root/tools/wasm/tests/acceptance.mjs")
(cd "$work" && node --test "$root/tools/wasm/tests/results.test.mjs")
jq --arg w "$(cut -d' ' -f1 candidate/SHA256SUMS.wasm)" \
    --arg c "$(cut -d' ' -f1 incoming/SHA256SUMS)" --arg t "$(cut -d' ' -f1 candidate/SHA256SUMS.tolk)" \
    '.archives={wasm:$w,compiler:$c,tool:$t}' "$work/$wasm_report" > "candidate/$wasm_report"
cp incoming/{SHA256SUMS,rattle-linux-x86_64.tar.gz} "$work/"
cp candidate/* "$work/"
verify_wasm "$work" "$GITHUB_SHA"
bash tools/wasm/tests/rollback.sh "$work" "$GITHUB_SHA"
