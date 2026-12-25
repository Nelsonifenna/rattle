#!/usr/bin/env bash
# A07 runs a paid call on the stand, then prices its recorded ABI vector.
# shellcheck source-path=SCRIPTDIR
# shellcheck source=avm-start.bash
source "$(dirname "$0")/avm-start.bash" "$1" memory
driver=${WC_DRIVER:-$here/../target/debug/rattle-contract}
for r in 100 1; do
  t=$((1800000200-r))
  rc=0
  AVM_COMBINED_EXECUTION_PATH="$PWD/call-$r.tsv" stand call --address "$addr" \
    --method counter.add --args-json '"0x01"' --identity developer --extra-currencies '' \
    --fuel-fee-shells "$r" --block-time "$t" --created-at "$t" --expire-at 1800003600 \
    --check-memory >"call-$r.json" 2>"call-$r.err" || rc=$?
  printf '%s\n' "$rc" >"call-$r.exit"
  stand inspect --account "$addr" > "after-$r.json"
done
test "$(cat call-100.exit)" = 0
test "$(cat call-1.exit)" != 0
stand replay >replay.json
# A zero external fee fails routing. Use the SDK preflight on the same captured
# guest input, varying only the reserve and the corresponding compute budget.
jq -Rs 'rtrimstr("\n")|split("\t")|map(split("=")|{(.[0]):.[1]})|add|
  (.fuel_budget,.output_cap,.vm_status)|=tonumber' call-1.tsv >guest.json
for r in 0 1; do
  jq -c --arg r "$r" '.fuel_budget=($r|tonumber)*1000000 |
    .memory_payment={reserve_shells:$r,route:"paid",remainder:"burn"}' guest.json >"$r.jsonl"
  rc=0
  "$sdk/bin/avm-local-stand" check-contract-tests --wasm "$art/contract.wasm" \
    --manifest-path "$work/examples/memory/Cargo.toml" --tests "$r.jsonl" \
    --wasmtime-profile "$profile" --memory-payment >"preview-$r.json" 2>"preview-$r.err" || rc=$?
  printf '%s\n' "$rc" >"preview-$r.exit"
  test "$rc" = 2
done
jq -n --slurpfile a call-100.json --slurpfile b call-1.json --slurpfile g guest.json \
  --slurpfile pre preview-0.json --slurpfile post preview-1.json --slurpfile replay replay.json \
  --slurpfile first after-100.json --slurpfile last after-1.json \
  '{control:$a[0],call:$b[0],guest:$g[0],preflight:$pre[0],end:$post[0],before:$first[0],after:$last[0],replay:$replay[0]}' >memory.json
cp ./*.json ./*.tsv ./*.err ./*.exit ./*.jsonl "$art"/contract.* "$art"/../avm-build-provenance.txt "$out"
"$driver" audit memory --evidence memory.json >"$out/audit.json"
for mutation in '.preflight.memory_payment_preview.receipts[0].memory_payment.compute_fuel_used=1' \
   '.end.memory_payment_preview.receipts[0].memory_payment.total_charged_shells="0"' \
   '.after.raw_state |= ("02"+.[2:])'; do
  jq "$mutation" memory.json >changed.json
  rc=0
  "$driver" audit memory --evidence changed.json >rejected.json || rc=$?
  test "$rc" = 4
done
echo "Verified preflight, paid execution and rollback"
