#!/usr/bin/env bash
# A08 uses a real AccountBatch descriptor with a separate isolated fallback.
# shellcheck source-path=SCRIPTDIR
# shellcheck source=avm-start.bash
source "$(dirname "$0")/avm-start.bash" "$1" batch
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
