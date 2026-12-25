#!/usr/bin/env bash
# Keep the module checked by AnTT byte for byte inside the WASI command
set -euo pipefail

out=.rattle-wasm
if [[ -d "$out" && ! -L "$out" ]]; then
    rm -f -- "$out/command.wasm"
fi
rattle-wasm build --library
rattle-wasm prove
rattle-wasm verify

work=$(mktemp -d "$out/component.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

wasm-tools print "$out/program.wasm" | sed '1s/^(module/(core module/' > "$work/guest.wat"
sed "/;; Insert the guest here/r $work/guest.wat" command.wat > "$work/command.wat"
wasm-tools parse "$work/command.wat" -o "$work/command.wasm"
wasm-tools validate "$work/command.wasm"
wasm-tools component unbundle --threshold 0 --module-dir "$work" \
    "$work/command.wasm" -o "$work/unbundled.wasm"
cmp "$out/program.wasm" "$work/unbundled-module0.wasm"
mv "$work/command.wasm" "$out/command.wasm"
