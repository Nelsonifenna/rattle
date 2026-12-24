#!/usr/bin/env bash
# A04 uses the wallet in the pinned SDK.
# shellcheck source-path=SCRIPTDIR
identity=user
# shellcheck source=avm-start.bash
source "$(dirname "$0")/avm-start.bash" "$1" wallet
new=$(jq -er .identities.developer init.json)
[[ "$owner" != "$new" ]]
inspect(){
  stand inspect --account "$addr" >"$1-state.json"
  jq -e --arg key "$2" '.raw_state==$key' "$1-state.json" >/dev/null
}
call(){
  local label=$1 signer=$2 method=$3 arg=$4 expected=$5 rc=0
  # Each accepted command advances the stand height, even at equal block time.
  cp state before.state
  stand call --address "$addr" --identity "$signer" --method "$method" --args-json "$arg" \
    --extra-currencies '' --block-time 1800000010 --created-at 1800000010 \
    --expire-at 1800003600 --fuel-fee-shells 1000 >"$label.json" 2>"$label.err" || rc=$?
  printf '%s\n' "$rc" >"$label.exit"
  if [[ $expected = refused ]]; then
    test "$rc" = 2
    jq -e '(.error|contains("AccountKeyNotAllowed")) and .receipt==null' "$label.json" >/dev/null
    cmp before.state state
  else
    test "$rc" = 0
    jq -e --argjson height "$expected" '.status=="ok" and .receipt.height==$height' "$label.json" >/dev/null
  fi
}
inspect deployed "$owner"
call premature developer wallet.receive null refused
call rotate user wallet.set_owner_key "\"0x$new\"" 2
inspect rotated "$new"
call stale user wallet.receive null refused
call receive developer wallet.receive null 3
inspect protected "$new"
call restore developer wallet.set_owner_key "\"0x$owner\"" 4
inspect restored "$owner"
call superseded developer wallet.receive null refused
call final user wallet.receive null 5
inspect final "$owner"
stand replay >replay.json
jq -e --slurpfile last final.json '.status=="ok" and .receipt_count==5 and .accepted_input_count==5 and
  .account_state_root==$last[0].receipt.account_state_root and .cumulative_fee_shells==$last[0].receipt.cumulative_fee_shells' replay.json >/dev/null
cp ./*.json ./*.err ./*.exit "$art"/contract.* "$art"/../avm-build-provenance.txt "$out"
echo "Verified owner rotation across five heights"
