#!/usr/bin/env bash
# A06. Exercise the sender, remote receiver and callback as distinct executions.
# shellcheck source-path=SCRIPTDIR
if [[ $# != 1 && ( $# != 2 || ( $2 != --rent && $2 != --reserves ) ) ]]; then
  echo 'Usage: avm-routing.sh OUT [--rent | --reserves]' >&2
  exit 2
fi
funding=2000000
example=routing
if [[ $# == 2 ]]; then example=rent; fi
# shellcheck source=avm-start.bash
source "$(dirname "$0")/avm-start.bash" "$1" "$example"
stand fund-user --address "$addr" --shells 1000 --extra-currencies '7:200' > funds.json
stand inspect > registry.json
package=$(jq -er '.registry_entries[]|select(.key[:2]=="01")|.key[2:]' registry.json)
selection=$(jq -er '.registry_entries[]|select(.key[:2]=="02")|.key[2:]' registry.json)
deploy=(--package-id "$package" --selected-code-id "$selection" --salt-hex 77632d72656d6f7465
    --owner-id "$owner" --identity developer --init-json null --block-time 1800000000
    --created-at 1800000000 --expire-at 1800003600 --fuel-fee-shells 1000)
stand deploy --quote-address "${deploy[@]}" > remote-quote.json
remote=$(jq -er .address remote-quote.json)
stand fund-user --address "$remote" --shells 20000 > remote-fund.json
stand deploy "${deploy[@]}" >remote-deploy.json
# The account identifier excludes the DApp. Deploy the same receiver selection
# and salt inside the sender's DApp, using the account ID from the quoted deploy.
local_peer="${addr%:*}:${remote#*:}"
stand fund-user --address "$local_peer" --shells 20000 > local-fund.json
payload=$(python3 - "$local_peer" "$owner" <<'PY'
import json
from pathlib import Path
import struct
import sys
entries = json.loads(Path("registry.json").read_bytes())["registry_entries"]
selection, = (bytes.fromhex(r["value"][:256]) for r in entries if r["key"].startswith("02"))
header = bytearray(288)
header[:4] = b"ACDP"
header[8:136] = selection
header[136:168] = bytes.fromhex(sys.argv[2])
# BLAKE3 of empty init data
header[168:200] = bytes.fromhex("af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262")
salt = b"wc-remote"
struct.pack_into("<H", header, 266, len(salt))
print(json.dumps("0x" + sys.argv[1].replace(":", "") + (header + salt).hex()))
PY
)
stand call --address "$addr" --method route.deploy --args-json "$payload" --identity developer \
  --extra-currencies '' --fuel-fee-shells 1000 --block-time 1800000000 --created-at 1800000000 \
  --expire-at 1800003600 >local-deploy.json
inspect(){
  stand inspect --account "$local_peer" > "local-$1.json"
  stand inspect --account "$addr" > "sender-$1.json"
  stand inspect --account "$remote" > "receiver-$1.json"
  stand inspect > "journal-$1.json"
}
inspect 0
if [[ ${2:-} == --reserves ]]; then
  mkdir "$out/base"
  cp journal-0.json sender-0.json local-0.json receiver-0.json "$art"/contract.* "$art"/../avm-build-provenance.txt "$out/base/"
  python3 -B "$here/reserves.py" "$out" --collect "$sdk/bin/avm-local-stand" "$profile" "$work/examples/rent/Cargo.toml"
  exit
fi
if [[ ${2:-} == --rent ]]; then
  cp journal-0.json sender-0.json local-0.json "$art"/contract.* "$art"/../avm-build-provenance.txt "$out/"
  python3 -B "$here/rent.py" "$out" --collect "$sdk/bin/avm-local-stand" "$profile"
  exit
fi
for i in {1..9}; do
  dest=$remote
  t=1800000000
  operation=1
  case $i in
    1) dest=$local_peer ;;
    3|4|5) operation=$((i-1)) ;;
    6|7|8|9) t=$((1800001000+i)) ;;
  esac
  arg=$(printf '"0x%02x%s"' "$operation" "${dest/:/}")
  rc=0
  AVM_COMBINED_EXECUTION_PATH="$PWD/call-$i.tsv" AVM_MEMORY_REPORT="$PWD/mem-$i.jsonl" \
    stand call --address "$addr" --method route.send --args-json "$arg" --identity developer \
    --extra-currencies '' --fuel-fee-shells 1000 --block-time "$t" --created-at "$t" \
    --expire-at 1800003600 > "call-$i.json" 2>"call-$i.err" || rc=$?
  printf '%s\n' "$rc" >"call-$i.exit"
  inspect "$i"
done
stand replay >replay.json
# Replay the exact local guest input at the paid reserve budget. This is a
# counterfactual. The stand has no command to split a DApp partition.
sed -n '2p' call-1.tsv | jq -Rsc '
  rtrimstr("\n")|split("\t")|map(split("=")|{(.[0]):.[1]})|add|
  (.output_cap,.vm_status)|=tonumber|.fuel_budget=8000000|
  .memory_payment={reserve_shells:"8",route:"paid",remainder:"callback"}' >paid.jsonl
"$sdk/bin/avm-local-stand" check-contract-tests --wasm "$art/contract.wasm" \
  --manifest-path "$work/examples/routing/Cargo.toml" --tests paid.jsonl \
  --wasmtime-profile "$profile" --memory-payment >paid.json 2>paid.err || {
    head -c 460 paid.json paid.err >&2
    exit 2
  }
cp ./*.json ./*.err ./*.exit ./*.tsv ./*.jsonl "$art"/contract.* "$art"/../avm-build-provenance.txt "$out"
python3 "$here/routing.py" "$out" >"$out/settlement.json"
echo "Verified nine deliveries and a separate paid guest replay"
