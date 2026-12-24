#!/usr/bin/env bash
# A02 and C11. Keep distinct evidence for import admission and method resolution.
set -euo pipefail
test "$#" = 3 || { echo "Usage: $0 NEAR_EVIDENCE ROTATION_EVIDENCE NEW_OUTPUT" >&2; exit 2; }
near=$(realpath -e "$1")
wallet=$(realpath -e "$2")
export NEAR_SANDBOX_BIN_PATH
NEAR_SANDBOX_BIN_PATH=$(realpath -e "${NEAR_SANDBOX_BIN_PATH:?Set the pinned sandbox path}")
printf '%s  %s\n' 634bc8c5e14a53c2a622c787975201b1505ec07712b8159f38e97ede3607e114 "$NEAR_SANDBOX_BIN_PATH" | sha256sum --check
# shellcheck source-path=SCRIPTDIR
# shellcheck source=avm-start.bash
source "$(dirname "$0")/avm-start.bash" "$3" batch
driver=${WC_DRIVER:-$here/../target/debug/rattle-contract}
foreign="$near/wasm/vault.wasm"
printf '%s  %s\n' "$(jq -er .vaultSha256 "$near/actors.json")" "$foreign" | sha256sum --check
jq -e '.transactionSuccess==true' "$near/success.json" >/dev/null
test "$(jq -r .status deploy.json)" = ok
run(){
  local label=$1 expected=$2 rc=0
  shift 2
  "$@" >"$label.json" 2>"$label.err" || rc=$?
  printf '%s\n' "$rc" >"$label.exit"
  test "$rc" = "$expected"
}
# The command derives a package address before it checks the module's imports.
opts=(--owner-id "$owner" --salt-hex 77632d63726f7373 --init-json null --block-time 1800000001 --created-at 1800000001 --expire-at 1800003600 --fuel-fee-shells 1000)
cp state original.state
for name in missing swapped; do
  pair=(--wasm "$art/contract.wasm")
  if [[ $name == missing ]]; then
    pair+=(--acab "$art/contract.acab")
    code=MISSING_COMPANION
    rc=5
    error='must be supplied together'
  else
    pair+=(--acab "$wallet/contract.acab" --descriptor "$art/contract.descriptor")
    code=ACAB_SCHEMA_MISMATCH
    rc=2
    error='ACAB state schema differs'
  fi
  run "$name-static" "$rc" "$driver" inspect --target acki-avm-v2 "${pair[@]}"
  jq -e --arg code "$code" '.error.code==$code and (.inventory.exports|length)>0' "$name-static.json" >/dev/null
  run "$name-host" 2 stand deploy --quote-address "${opts[@]}" "${pair[@]}"
  jq -e --arg error "$error" '.error|contains($error)' "$name-host.json" >/dev/null
  cmp original.state state
done
run near-static 2 "$driver" inspect --target near-wasm-v1 --wasm "$art/contract.wasm"
jq -e 'any(.profile.conflicts[]; .code=="NO_METHOD_CANDIDATE")' near-static.json >/dev/null
run avm-static 2 "$driver" inspect --target acki-avm-v2 --wasm "$foreign"
jq -e 'any(.profile.conflicts[]; .code=="UNSUPPORTED_IMPORT") and (.inventory.imports|length)>0' avm-static.json >/dev/null
opts+=(--wasm "$foreign" --acab "$art/contract.acab" --descriptor "$art/contract.descriptor")
run foreign-quote 0 stand deploy --quote-address "${opts[@]}"
stand fund-user --address "$(jq -er .address foreign-quote.json)" --shells 1000000 > foreign-fund.json
run foreign-deploy 2 stand deploy "${opts[@]}"
jq -e '.state_committed==true and .status_code==63 and (.detail|contains("ImportNotAllowed")) and (.receipt.charged_shells|tonumber)>0' foreign-deploy.json >/dev/null
stand replay >replay.json
jq -e --slurpfile last foreign-deploy.json '.status=="ok" and .receipt_count==2 and .account_state_root==$last[0].receipt.account_state_root' replay.json >/dev/null
cp ./*.json ./*.err ./*.exit "$art"/contract.* "$art"/../avm-build-provenance.txt "$out"
cd "$here/.."
WC_NEAR_OUT="$out" WC_FOREIGN_WASM="$out/contract.wasm" cargo test --manifest-path adapters/near/Cargo.toml --locked --offline --test cross -- --nocapture
test "$(cat "$out/foreign.sha256")" = "$(jq -er .sha256 "$out/near-static.json")"
echo "Verified both host refusals and partial inventory"
