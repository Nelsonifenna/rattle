#!/usr/bin/env bash
# A05. Compare canonical image lengths with the SDK input and the actual writes.
# shellcheck source-path=SCRIPTDIR
funding=1000000
# shellcheck source=avm-start.bash
source "$(dirname "$0")/avm-start.bash" "$1" boundary
stand inspect --account "$addr" >state-0.json
stand inspect >journal-0.json
for i in 1 2 3 4 5; do
  t=$((1800000000+i))
  rc=0
  AVM_COMBINED_EXECUTION_PATH="$PWD/call-$i.tsv" stand call --address "$addr" \
    --method boundary.set --args-json "\"0x0$i\"" --identity developer --extra-currencies '' \
    --fuel-fee-shells 1000 --block-time "$t" --created-at "$t" --expire-at 1800003600 \
    >"call-$i.json" 2>"call-$i.err" || rc=$?
  printf '%s\n' "$rc" >"call-$i.exit"
  stand inspect --account "$addr" >"state-$i.json"
  stand inspect >"journal-$i.json"
done
stand replay >replay.json
cp ./*.json ./*.err ./*.exit ./*.tsv "$art"/contract.* "$art"/../avm-build-provenance.txt "$out"
python3 "$here/boundary.py" "$out"
