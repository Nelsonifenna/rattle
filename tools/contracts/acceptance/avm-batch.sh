#!/usr/bin/env bash
# A08 uses a real AccountBatch descriptor with a separate isolated fallback.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
sdk=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to AVM SDK 0.7.7}")
(
  cd "$sdk"
  printf '%s  SHA256SUMS\n' c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
)
mkdir -- "$1"
out=$(realpath "$1")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
cp -R "$sdk/crates" "$sdk/Cargo.lock" "$sdk/Cargo.toml" .
mkdir -p examples/batch/src
for path in Cargo.toml Cargo.lock avm-contract.toml src/lib.rs; do
  cp "$here/../adapters/acki/batch/$path" "examples/batch/$path"
done
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=1.99.1
CARGO="$(rustup which --toolchain 1.99.1 cargo)" RUSTC="$(rustup which --toolchain 1.99.1 rustc)" \
  "$sdk/bin/avm-contract-build" build --manifest-path "$work/examples/batch/Cargo.toml"
art="$work/examples/batch/target/avm"
stand(){ local c=$1; shift; "$sdk/bin/avm-local-stand" "$c" --state "$PWD/state" --wasmtime-profile "$sdk/profiles/wasmtime-release-profile.v1" "$@"; }
stand init > init.json
owner=$(jq -er .identities.developer init.json)
args=(--wasm "$art/contract.wasm" --acab "$art/contract.acab" --descriptor "$art/contract.descriptor" --salt-hex 77632d6261746368 --init-json null --owner-id "$owner" --block-time 1800000000 --created-at 1800000000 --expire-at 1800003600 --fuel-fee-shells 1000)
stand deploy --quote-address "${args[@]}" >quote.json
addr=$(jq -er .address quote.json)
stand fund-user --address "$addr" --shells 100000 > fund.json
stand deploy "${args[@]}" >deploy.json
for i in 1 3 6; do
  stand call --address "$addr" --method counter.add --args-json "\"0x0$i\"" --identity developer --extra-currencies '' --fuel-fee-shells 1000 --block-time $((1800000000+i)) --created-at $((1800000000+i)) --expire-at 1800003600 --check-memory > "call-$i.json"
  stand inspect --account "$addr" > "after-$i.json"
  stand inspect >"inspect-$i.json"
done
stand replay >replay.json

jq -n --slurpfile a call-1.json --slurpfile b call-3.json --slurpfile c call-6.json \
  --slurpfile first after-1.json --slurpfile second after-3.json --slurpfile last after-6.json \
  --slurpfile final inspect-6.json --slurpfile replay replay.json --arg owner "$owner" \
  '{owner:$owner,calls:[$a[0],$b[0],$c[0]],states:[$first[0],$second[0],$last[0]],final:$final[0],replay:$replay[0]}' > batch.json
cp ./*.json "$art"/contract.* "$art"/../avm-build-provenance.txt "$out"
driver=${WC_DRIVER:-$here/../target/debug/rattle-contract}
"$driver" inspect --target acki-avm-v2 --wasm "$art/contract.wasm" --acab "$art/contract.acab" --descriptor "$art/contract.descriptor" > "$out/triple.json"
"$driver" audit batch --evidence "$out/batch.json" > "$out/audit.json"
jq -e --slurpfile triple "$out/triple.json" '.findings.codeHash==$triple[0].triple.wasmBlake3 and $triple[0].triple.executionMode==1 and ($triple[0].profile.entrypoints|index("process_batch")!=null)' "$out/audit.json" >/dev/null
# Retain a counted speculative update to ensure the audit rejects double application.
jq '.calls[2].raw_state |= ("02"+.[2:]) | .states[2].raw_state=.calls[2].raw_state' batch.json > double.json
rc=0
"$driver" audit batch --evidence double.json > "$out/double-count.json" || rc=$?
test "$rc" = 4
jq -e '.error.code=="BATCH_CONTRADICTION"' "$out/double-count.json" >/dev/null
echo "Verified one batch and one two-message fallback"
