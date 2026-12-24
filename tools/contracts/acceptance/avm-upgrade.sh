#!/usr/bin/env bash
# A09 local lifecycle: publish v2, change default, explicitly upgrade v1 account.
set -euo pipefail
SDK_SOURCE=${SDK_SOURCE:?Set SDK_SOURCE to extracted SDK 0.7.7 directory}
umask 077
(
  cd "$SDK_SOURCE"
  echo 'c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff  SHA256SUMS' | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
  grep -Fxq 'wasm_profile_id=2' profiles/wasmtime-release-profile.v1
)
WORK=$(mktemp -d)
trap 'rm -rf -- "$WORK"' EXIT
export CARGO_NET_OFFLINE=true
SDK="$WORK/sdk"
STATE="$WORK/developer.state"
PROFILE="$SDK/profiles/wasmtime-release-profile.v1"
cp -a "$SDK_SOURCE" "$SDK"
export PATH="$SDK/bin:$PATH"
for tool in jq rustup; do command -v "$tool" >/dev/null || { echo "missing prerequisite: $tool" >&2; exit 2; }; done
rustup run 1.99.1 rustc --version >/dev/null
rustup run 1.99.1 cargo --version >/dev/null
COMMON=(--state "$STATE" --wasmtime-profile "$PROFILE")

stand() { avm-local-stand "$@"; }
build_example() {
  local name=$1
  local root="$SDK/examples/$name"
  RUSTUP_TOOLCHAIN=1.99.1 CARGO="$(rustup which --toolchain 1.99.1 cargo)" RUSTC="$(rustup which --toolchain 1.99.1 rustc)" \
    avm-contract-build build --manifest-path "$root/Cargo.toml"
  for f in contract.wasm contract.acab contract.descriptor; do test -s "$root/target/avm/$f"; done
}

stand init "${COMMON[@]}" > "$WORK/init.json"
OWNER="$(jq -er .identities.package_owner "$WORK/init.json")"
export AVM_EXAMPLE_PACKAGE_OWNER_PUBKEY="$OWNER"
build_example contract-a-v1
build_example contract-a-v2

V1="$SDK/examples/contract-a-v1/target/avm"
V2="$SDK/examples/contract-a-v2/target/avm"
DEPLOY_ARGS=(--wasm "$V1/contract.wasm" --acab "$V1/contract.acab" --descriptor "$V1/contract.descriptor" --salt-hex 77632d6176612d7631 --init-json null --owner-id "$OWNER" --block-time 1800000000 --created-at 1800000000 --expire-at 1800003600 --fuel-fee-shells 1000)
stand deploy "${COMMON[@]}" --quote-address "${DEPLOY_ARGS[@]}" > "$WORK/account-quote.json"
ADDRESS="$(jq -er .address "$WORK/account-quote.json")"
stand fund-user "${COMMON[@]}" --address "$ADDRESS" --shells 100000 > "$WORK/fund-account.json"
stand deploy "${COMMON[@]}" "${DEPLOY_ARGS[@]}" > "$WORK/deploy-v1.json"
test "$(jq -r .status "$WORK/deploy-v1.json")" = ok
stand inspect "${COMMON[@]}" --account "$ADDRESS" > "$WORK/inspect-v1.json"
INITIAL_CODE="$(jq -er .selected_code_id "$WORK/inspect-v1.json")"

PUBLISH_ARGS=(--wasm "$V2/contract.wasm" --acab "$V2/contract.acab" --descriptor "$V2/contract.descriptor" --salt-hex 77632d6176612d7632 --init-json null --owner-id "$OWNER" --block-time 1800000010 --created-at 1800000009 --expire-at 1800003609 --fuel-fee-shells 1000)
set +e
stand publish-version "${COMMON[@]}" "${PUBLISH_ARGS[@]}" > "$WORK/publish-precondition.json"
publish_rc=$?
set -e
test "$publish_rc" -ne 0
test "$(jq -r .error "$WORK/publish-precondition.json")" = funding_required
stand fund-user "${COMMON[@]}" --address "$(jq -er .address "$WORK/publish-precondition.json")" --shells 100000 > "$WORK/fund-publish.json"
stand publish-version "${COMMON[@]}" "${PUBLISH_ARGS[@]}" > "$WORK/publish-v2.json"
jq -e '.status == "ok"' "$WORK/publish-v2.json" >/dev/null
DEST=$(jq -er .address "$WORK/publish-precondition.json")
stand inspect "${COMMON[@]}" --account "$DEST" > "$WORK/inspect-v2.json"
SELECTED="$(jq -er .selected_code_id "$WORK/inspect-v2.json")"
[[ "$SELECTED" =~ ^[0-9a-f]{64}$ && "$SELECTED" != "$INITIAL_CODE" ]]
stand inspect "${COMMON[@]}" --account "$ADDRESS" > "$WORK/after-publish.json"
test "$(jq -er .selected_code_id "$WORK/after-publish.json")" = "$INITIAL_CODE"
stand inspect "${COMMON[@]}" > "$WORK/published.json"

# A forward intent with an unanswered callback leaves the application counters at 1/0.
stand fund-user "${COMMON[@]}" --address "$ADDRESS" --shells 10000 --extra-currencies '0:370,7:110' > "$WORK/fund-forward.json"
args=$(jq -cn --arg id "${DEST/:/}" '"0x"+$id+"01000000000000000200000000000000"')
stand call "${COMMON[@]}" --address "$ADDRESS" --method causal.a.forward --args-json "$args" --identity package-owner --extra-currencies '' --block-time 1800000012 --created-at 1800000011 --expire-at 1800003611 --fuel-fee-shells 1000 > "$WORK/forward.json"
counter=01000000000000000000000000000000
jq -e --arg old "$INITIAL_CODE" --arg prefix "$counter" '.status=="ok" and .selected_code_id==$old and (.raw_state|startswith($prefix))' "$WORK/forward.json" >/dev/null
stand set-default "${COMMON[@]}" --selected-code-id "$SELECTED" > "$WORK/set-default.json"
jq -e --arg id "$SELECTED" '.status=="ok" and .selected_code_id==$id and .registry_root_before!=.registry_root_after' "$WORK/set-default.json" >/dev/null
stand inspect "${COMMON[@]}" > "$WORK/inspect-default.json"
package=$(jq -er .package_id "$WORK/set-default.json")
jq -e --arg id "$SELECTED" --arg package "$package" '.registry_entries[]|select(.key==("01"+$package))|.value|endswith($id)' "$WORK/inspect-default.json" >/dev/null
stand inspect "${COMMON[@]}" --account "$ADDRESS" > "$WORK/inspect-before-upgrade.json"
test "$(jq -er .selected_code_id "$WORK/inspect-before-upgrade.json")" = "$INITIAL_CODE"
test "$(jq -er .raw_state "$WORK/inspect-before-upgrade.json")" = "$(jq -er .raw_state "$WORK/forward.json")"
migration=61766d2d612d76322d6d6967726174652d73746174652121
stand upgrade "${COMMON[@]}" --address "$ADDRESS" --selected-code-id "$SELECTED" --migration-payload-hex "$migration" --identity package-owner --block-time 1800000020 --created-at 1800000019 --expire-at 1800003619 --fuel-fee-shells 1000 > "$WORK/upgrade.json"
test "$(jq -r .status "$WORK/upgrade.json")" = ok
stand inspect "${COMMON[@]}" --account "$ADDRESS" > "$WORK/inspect-after-upgrade.json"
test "$(jq -er .selected_code_id "$WORK/inspect-after-upgrade.json")" = "$SELECTED"
stand call "${COMMON[@]}" --address "$ADDRESS" --method causal.a.version --args-json null --identity package-owner --extra-currencies '' --block-time 1800000030 --created-at 1800000029 --expire-at 1800003629 --fuel-fee-shells 1000 > "$WORK/version-v2.json"
test "$(jq -r .status "$WORK/version-v2.json")" = ok

test "$(jq -er .raw_state "$WORK/inspect-after-upgrade.json")" = "${counter}56314d4718000000${migration}${migration}${OWNER}"
test "$(jq -er .raw_state "$WORK/version-v2.json")" = "${counter}02314d4718000000${migration}${migration}${OWNER}"
test "$(jq -er .selected_code_id "$WORK/version-v2.json")" = "$SELECTED"
stand inspect "${COMMON[@]}" > "$WORK/final.json"
stand replay "${COMMON[@]}" > "$WORK/replay.json"
jq -e --slurpfile final "$WORK/final.json" '.status=="ok" and .receipt_count==7 and .accepted_input_count==7 and .account_state_root==$final[0].account_state_root and .registry_root==$final[0].registry_root and .cumulative_fee_shells==$final[0].cumulative_fee_shells' "$WORK/replay.json" >/dev/null
echo "Replayed migration from $INITIAL_CODE to $SELECTED"
if [[ $# == 1 ]]; then
  mkdir -- "$1"
  cp "$WORK"/*.json "$1"
  for version in contract-a-v1 contract-a-v2; do
    mkdir "$1/$version"
    cp "$SDK/examples/$version/target/avm"/contract.* "$1/$version/"
  done
  python3 "$(dirname "$0")/upgrade.py" "$1"
fi
