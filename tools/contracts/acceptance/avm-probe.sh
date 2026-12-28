#!/usr/bin/env bash
# Local-only SHELL reserve and callback probe for Acki AVM 0.7.7.
set -euo pipefail
if [[ $# != 1 ]]; then echo 'Usage: avm-probe.sh OUT' >&2; exit 2; fi
funding=2000000
# shellcheck source=avm-start.bash
source "$(dirname "$0")/avm-start.bash" "$1" probe
# shellcheck source=avm-peers.bash
source "$here/avm-peers.bash"
stand inspect --account "$addr" > prior-sender.json
stand inspect --account "$local_peer" > prior-local.json
stand inspect --account "$remote" > prior-remote.json
stand inspect > initial-journal.json
for destination in same cross; do
  if [[ $destination == same ]]; then peer=$local_peer; else peer=$remote; fi
  for mode in 1 2 3 4; do
    payment=$(python3 - "$mode" "$peer" <<'PY'
import json
import sys
body = bytes([int(sys.argv[1])]) + bytes.fromhex(sys.argv[2].replace(":", ""))
body += (5).to_bytes(16, "little") + (8).to_bytes(16, "little")
print(json.dumps("0x" + body.hex()))
PY
)
    AVM_COMBINED_EXECUTION_PATH="$PWD/$destination-$mode.tsv" AVM_MEMORY_REPORT="$PWD/$destination-$mode-memory.jsonl" \
      stand call --address "$addr" --method route.pay --args-json "$payment" --identity developer \
      --extra-currencies '' --fuel-fee-shells 1000 --block-time 1800000000 --created-at 1800000000 \
      --expire-at 1800003600 > "$destination-$mode-call.json"
    stand inspect --account "$addr" > "$destination-$mode-sender.json"
    stand inspect --account "$peer" > "$destination-$mode-peer.json"
    stand inspect > "$destination-$mode-journal.json"
    stand replay > "$destination-$mode-replay.json"
  done
done
cp ./*.json ./*.tsv ./*.jsonl "$art"/contract.* "$art/../avm-build-provenance.txt" "$out/"
python3 -B "$here/probe_stand.py" "$out" > "$out/settlement.json"
echo "Verified eight same-DApp and cross-DApp payments"
