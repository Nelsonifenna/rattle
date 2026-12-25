#!/usr/bin/env bash
# Exercise the exact pair on a fresh stand, including a failed handler.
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
mkdir -- "$2"
cd "$2"
for actor in vault worker; do
  mkdir "$actor"
  for file in contract.wasm contract.descriptor contract.acab; do
    cmp "$build/$actor/$file" "$build/rebuild/$actor/$file"
    sha=$(jq -er --arg key "$file" --arg actor "$actor" '.actors[]|select(.actor==$actor)|.comparison[$key].leftSha256' "$build/build.json")
    cp "$build/$actor/$file" "$actor/"
    printf '%s  %s\n' "$sha" "$actor/$file" | sha256sum --check
  done
  "$sdk/bin/avm-contract-build" abi --acab "$actor/contract.acab" --json > "$actor/abi.json"
  test "$(jq -er .abi_hash "$actor/abi.json")" = "$(jq -er --arg actor "$actor" '.actors[]|select(.actor==$actor)|.triple.acabAvmAbiBlake3' "$build/build.json")"
done
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
common=(--state "$work/state" --wasmtime-profile "$profile")
clock=(--block-time 1800000000 --created-at 1800000000 --expire-at 1800003600 --fuel-fee-shells 1000)
run(){ local name=$1 cmd=$2; shift 2; "$stand" "$cmd" "${common[@]}" "$@" >"$name.json" 2>"$name.stderr"; }
run init init
owner=$(jq -er .identities.developer init.json)
deploy(){
  local name=$1 actor=$2 hex=$3 salt=$4
  local code=(--wasm "$actor/contract.wasm" --acab "$actor/contract.acab" --descriptor "$actor/contract.descriptor")
  if [[ $name == q ]]; then
    code=(--package-id "$package" --selected-code-id "$selection" --identity developer)
  fi
  local args=("${code[@]}" --owner-id "$owner" --salt-hex "$salt" --init-json "\"0x$hex\"" "${clock[@]}")
  run "$name-quote" deploy --quote-address "${args[@]}"
  local addr
  addr=$(jq -er .address "$name-quote.json")
  run "$name-fund" fund-user --address "$addr" --shells 200000
  run "$name-deploy" deploy "${args[@]}"
}
deploy p worker 01 7701
p=$(jq -er .address p-quote.json)
run registered inspect
package=$(jq -er '.registry_entries[]|select(.key[:2]=="01")|.key[2:]' registered.json)
selection=$(jq -er '.registry_entries[]|select(.key[:2]=="02")|.key[2:]' registered.json)
deploy q worker 02 7702
q=$(jq -er .address q-quote.json)
deploy vault vault "${p/:/}${q/:/}" 7703
vault=$(jq -er .address vault-quote.json)
call(){
  local label=$1 dest=$2 method=$3 arg=$4 rc=0
  AVM_COMBINED_EXECUTION_PATH="$PWD/$label.tsv" AVM_MEMORY_REPORT="$PWD/$label-memory.jsonl" \
    run "$label" call --address "$dest" --method "$method" --args-json "\"0x$arg\"" \
    --identity "${5:-developer}" --extra-currencies "${6:-}" "${clock[@]}" || rc=$?
  printf '%s\n' "$rc" >"$label.exit"
  return "$rc"
}
inspect(){
  run "cut-$1" inspect --account "$vault"
  run "p-$1" inspect --account "$p"
  run "q-$1" inspect --account "$q"
  run "journal-$1" inspect
}
call bind-p "$p" peer.bind "${vault/:/}"
call bind-q "$q" peer.bind "${vault/:/}"
reserve(){
  python3 -c 'import struct,sys; i,n=map(int,sys.argv[1:]); print((bytes([1])+struct.pack("<QQQQQI",i,n,0,i,i,1)).hex())' "$@"
}
a=$(reserve 1 4)
b=$(reserve 2 3)
inspect 0
cp "$work/state" "$work/prior"
refuse(){
  local rc=0
  call "$1" "$vault" vault.reserve "$a" "$3" "$4" || rc=$?
  test "$rc" = 2
  jq -e --arg code "$2" '.status=="error" and (.error|contains($code))' "$1.json" >/dev/null
  cmp "$work/prior" "$work/state"
}
refuse key AccountKeyNotAllowed user ''
refuse value ExternalValueNotAllowed developer '2:1'
call reserve-a "$vault" vault.reserve "$a"
inspect 1
call reserve-b "$vault" vault.reserve "$b"
inspect 3
call stale "$p" peer.confirm 00
inspect 4
call resolve "$p" peer.confirm 01
inspect 5
call repeat "$p" peer.confirm 01
inspect 6
rc=0
call duplicate "$vault" vault.reserve "$a" || rc=$?
test "$rc" = 2
jq -e '.status_code==1500 and .state_committed and (.receipt.charged_shells|tonumber)>0' duplicate.json >/dev/null
inspect 7
test "$(jq -er .raw_state cut-6.json)" = "$(jq -er .raw_state cut-7.json)"
cp "$work/state" "$work/replay"
"$stand" replay --state "$work/replay" --wasmtime-profile "$profile" >replay.json
jq -e -s '.[1].status=="ok" and .[0].account_state_root==.[1].account_state_root and
  .[0].registry_root==.[1].registry_root and .[0].cumulative_fee_shells==.[1].cumulative_fee_shells' journal-7.json replay.json >/dev/null
echo "Replayed the local reservation journal"
