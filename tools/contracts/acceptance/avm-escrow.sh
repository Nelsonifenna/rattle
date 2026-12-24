#!/usr/bin/env bash
# shellcheck source-path=SCRIPTDIR
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
mkdir -- "$1"
out=$(realpath -e "$1")
for case in release refund award-seller award-buyer; do
  (
    init_json=$(printf '"0x%0384d"' 0)
    # shellcheck source=avm-start.bash
    source "$here/avm-start.bash" "$out/$case" escrow
    cp init.json quote.json fund.json deploy.json "$art"/contract.* "$art"/../avm-build-provenance.txt "$out"
    python3 -B "$here/escrow.py" "$out" "$sdk" "$case" "$addr" > "$out/trace.json"
    if [[ $case == award-* ]]; then
      python3 -B "$here/escrow_vectors.py" "$out" > "$out/vectors.jsonl"
      "$sdk/bin/avm-local-stand" check-contract-tests --wasm "$art/contract.wasm" \
        --manifest-path "$work/examples/escrow/Cargo.toml" --tests "$out/vectors.jsonl" \
        --wasmtime-profile "$profile" > "$out/vectors.json"
      jq -e '.passed and .failed == 0 and .test_calls == 8' "$out/vectors.json" >/dev/null
    fi
    echo "Verified $case"
  )
done
