#!/usr/bin/env bash
# Exercise the exact isolated build on a fresh stand. The destination has no deployed peer.
set -euo pipefail
umask 077
: "${SDK_SOURCE:?Set SDK_SOURCE to the extracted Linux x86_64 AVM SDK 0.7.7}"
test "$#" = 2 || { echo "Usage: $0 BUILD_DIRECTORY NEW_OUTPUT_DIRECTORY" >&2; exit 2; }
sdk=$(realpath -e "$SDK_SOURCE")
stand="$sdk/bin/avm-local-stand"
profile="$sdk/profiles/wasmtime-release-profile.v1"
(
  cd "$sdk"
  printf '%s  %s\n' c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff SHA256SUMS | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
  grep -Fxq 'wasm_profile_id=2' "$profile"
)
build=$(realpath -e "$1")
art="$build/vault"
for file in contract.wasm contract.descriptor contract.acab; do
  cmp "$art/$file" "$build/rebuild/vault/$file"
  sha=$(jq -er --arg key "$file" '.actors[0].comparison[$key].leftSha256' "$build/build.json")
  printf '%s  %s\n' "$sha" "$art/$file" | sha256sum --check
done
mkdir -- "$2"
cd "$2"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
common=(--state "$work/state" --wasmtime-profile "$profile")
"$sdk/bin/avm-contract-build" abi --acab "$art/contract.acab" --json > abi.json
test "$(jq -er .abi_hash abi.json)" = "$(jq -er .actors[0].triple.acabAvmAbiBlake3 "$build/build.json")"
"$stand" init "${common[@]}" > init.json
owner=$(jq -er .identities.developer init.json)
peer=$(printf 'aa%.0s' {1..64})
args=(--wasm "$art/contract.wasm" --acab "$art/contract.acab" --descriptor "$art/contract.descriptor"
  --salt-hex 646576656c6f706572 --init-json "\"0x$peer\"" --owner-id "$owner"
  --block-time 1800000000 --created-at 1800000000 --expire-at 1800003600 --fuel-fee-shells 1000)
"$stand" deploy "${common[@]}" --quote-address "${args[@]}" > quote.json
addr=$(jq -er .address quote.json)
"$stand" fund-user "${common[@]}" --address "$addr" --shells 100000 > fund.json
"$stand" deploy "${common[@]}" "${args[@]}" > deploy.json
jq -e '.status == "ok"' deploy.json > /dev/null
cmd=$(python3 -c 'import struct; print((bytes([1])+struct.pack("<QQQQQI",1,4,0,10,1,1)).hex())')
call=(call "${common[@]}" --address "$addr" --method vault.reserve --args-json "\"0x$cmd\"" --fuel-fee-shells 1000)
clock=(--block-time 1800000010 --created-at 1800000009 --expire-at 1800003609)
cp "$work/state" "$work/prior"
refuse() {
  local name=$1 code=$2 caller=$3 extra=$4 rc=0
  "$stand" "${call[@]}" "${clock[@]}" --identity "$caller" --extra-currencies "$extra" > "$name.json" 2> "$name.stderr" || rc=$?
  test "$rc" = 2
  jq -e --arg code "$code" '.status == "error" and (.error | contains($code))' "$name.json" > /dev/null
  cmp "$work/prior" "$work/state"
}
refuse key AccountKeyNotAllowed user ''
refuse value ExternalValueNotAllowed developer '2:1'
"$stand" "${call[@]}" "${clock[@]}" --identity developer --extra-currencies '' > send.json
"$stand" inspect "${common[@]}" --account "$addr" > pending.json
python3 - <<'PY'
import json
from pathlib import Path
send, pending = (json.loads(Path(f"{name}.json").read_bytes()) for name in ("send", "pending"))
assert send["status"] == "ok" and send["raw_state"] == pending["raw_state"]
data = bytes.fromhex(send["raw_state"])
assert data[:4] == b"RLED" and len(data) == 200
assert data[40:104] == bytes([170]) * 64
assert int.from_bytes(data[104:120], "little") == 6
assert int.from_bytes(data[148:152], "little") == 1
assert int.from_bytes(data[152:160], "little") == 1
assert int.from_bytes(data[160:176], "little") == 4
PY
rc=0
"$stand" "${call[@]}" --identity developer --extra-currencies '' \
  --block-time 1800000020 --created-at 1800000019 --expire-at 1800003619 > duplicate.json 2> duplicate.stderr || rc=$?
test "$rc" = 2
jq -e '.status_code == 1500 and .state_committed and (.receipt.charged_shells | tonumber) > 0' duplicate.json > /dev/null
"$stand" inspect "${common[@]}" --account "$addr" > after.json
test "$(jq -er .raw_state after.json)" = "$(jq -er .raw_state pending.json)"
"$stand" inspect "${common[@]}" > stand.json
cp "$work/state" "$work/replay"
"$stand" replay --state "$work/replay" --wasmtime-profile "$profile" > replay.json
jq -e -s '.[1].status == "ok" and .[0].account_state_root == .[1].account_state_root and
  .[0].registry_root == .[1].registry_root and .[0].cumulative_fee_shells == .[1].cumulative_fee_shells' stand.json replay.json >/dev/null
echo "Replayed reservation on the local stand. Ticket 1 remains pending"
