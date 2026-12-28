#!/usr/bin/env bash
set -euo pipefail
source docs/install
rollback_token=${GH_TOKEN:-}
unset GH_TOKEN GITHUB_TOKEN
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
echo "$DIGEST  candidate/$wasm" | sha256sum --check
mv "candidate/$wasm_report" "$work/"
mv candidate/wasm.json "$work/"
jq --arg w "$(cut -d' ' -f1 candidate/SHA256SUMS.wasm)" \
    --arg c "$(cut -d' ' -f1 incoming/SHA256SUMS)" --arg t "$(cut -d' ' -f1 candidate/SHA256SUMS.tolk)" \
    --slurpfile evidence "$work/wasm.json" \
    '.extendedChecks=$evidence[0] | .archives={wasm:$w,compiler:$c,tool:$t}' "$work/$wasm_report" > "candidate/$wasm_report"
cp incoming/{SHA256SUMS,rattle-linux-x86_64.tar.gz} "$work/"
cp candidate/* "$work/"
verify_wasm "$work" "$GITHUB_SHA"
GH_TOKEN="$rollback_token" bash tools/wasm/tests/rollback.sh "$work" "$GITHUB_SHA"
