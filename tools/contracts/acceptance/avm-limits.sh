#!/usr/bin/env bash
# shellcheck source-path=SCRIPTDIR
if [[ $# != 1 ]]; then echo 'Usage: avm-limits.sh OUT' >&2; exit 2; fi
funding=2000000
# shellcheck source=avm-start.bash
source "$(dirname "$0")/avm-start.bash" "$1" limits
# shellcheck source=avm-remote.bash
source "$here/avm-remote.bash"
t=1800000000
for i in {1..6}; do
  reserve=8
  if [[ $i == 1 ]]; then reserve=1; fi
  if ((i >= 3)); then t=$((1800001000 + i)); fi
  arg=$(printf '"0x%s%02x%030d"' "${remote/:/}" "$reserve" 0)
  AVM_COMBINED_EXECUTION_PATH="$PWD/$i.tsv" stand call --address "$addr" \
    --method route.pay --args-json "$arg" --identity developer --extra-currencies '' \
    --fuel-fee-shells 1000 --block-time "$t" --created-at "$t" --expire-at "$((t + 3600))" > "$i.json"
  stand inspect --account "$remote" > "$i-peer.json"
  stand inspect --account "$addr" > "$i-sender.json"
  stand inspect > "$i-journal.json"
done
stand replay > replay.json
cp ./*.json ./*.tsv "$art"/contract.* "$out/"
python3 -B "$here/probe_limits.py" "$out" > "$out/limits.json"
