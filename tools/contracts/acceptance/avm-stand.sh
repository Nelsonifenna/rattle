#!/usr/bin/env bash
# Build and exercise the pinned SDK contract-a-v1 on a disposable local stand.
set -euo pipefail
umask 077

SDK_SOURCE=${SDK_SOURCE:?Set SDK_SOURCE to the extracted SDK directory}
(
  cd "$SDK_SOURCE"
  case "${WC_AVM_BUNDLE:-0.7.7}" in
    0.7.7) expected=c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff ;;
    0.7.5) expected=227f2a441460d1ce39445a10156939c88dd83e433c23a10f500ea4e7f762acbc ;;
    0.7.4) expected=7c1225e19d394a1129c7a49cf76f6caefa5c6f679e136c19d1ac877dfb64459d ;;
    *) exit 2 ;;
  esac
  printf '%s  SHA256SUMS\n' "$expected" | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
  grep -Fxq 'wasm_profile_id=2' profiles/wasmtime-release-profile.v1
)
WORK=$(mktemp -d)
trap 'rm -rf -- "$WORK"' EXIT
export CARGO_NET_OFFLINE=true
SDK="$WORK/sdk"
STATE="$WORK/developer.state"
PROFILE="$SDK/profiles/wasmtime-release-profile.v1"
BIN="$SDK/bin"
cp -a "$SDK_SOURCE" "$SDK"
export PATH="$BIN:$PATH"
export AVM_EXAMPLE_PACKAGE_OWNER_PUBKEY=

for tool in jq rustup; do command -v "$tool" >/dev/null || { echo "missing prerequisite: $tool" >&2; exit 2; }; done
rustup run 1.99.1 rustc --version >/dev/null
rustup run 1.99.1 cargo --version >/dev/null

echo 'step=init'
avm-local-stand init --state "$STATE" --wasmtime-profile "$PROFILE" > "$WORK/init.json"
AVM_EXAMPLE_PACKAGE_OWNER_PUBKEY="$(jq -er .identities.package_owner "$WORK/init.json")"

EXAMPLE="$SDK/examples/contract-a-v1"
echo 'step=build'
RUSTUP_TOOLCHAIN=1.99.1 CARGO="$(rustup which --toolchain 1.99.1 cargo)" RUSTC="$(rustup which --toolchain 1.99.1 rustc)" \
  avm-contract-build build --manifest-path "$EXAMPLE/Cargo.toml"
ART="$EXAMPLE/target/avm"
for f in contract.wasm contract.acab contract.descriptor; do test -s "$ART/$f"; done

COMMON=(--state "$STATE" --wasmtime-profile "$PROFILE")
ARGS=(--wasm "$ART/contract.wasm" --acab "$ART/contract.acab" --descriptor "$ART/contract.descriptor" --salt-hex 646576656c6f706572 --init-json null --owner-id "$AVM_EXAMPLE_PACKAGE_OWNER_PUBKEY" --block-time 1800000000 --created-at 1800000000 --expire-at 1800003600 --fuel-fee-shells 1000)
echo 'step=derive-and-fund'
avm-local-stand deploy "${COMMON[@]}" --quote-address "${ARGS[@]}" > "$WORK/quote.json"
ADDRESS="$(jq -er .address "$WORK/quote.json")"
avm-local-stand fund-user "${COMMON[@]}" --address "$ADDRESS" --shells 100000 > "$WORK/fund.json"

echo 'step=deploy'
avm-local-stand deploy "${COMMON[@]}" "${ARGS[@]}" > "$WORK/deploy.json"
test "$(jq -r .status "$WORK/deploy.json")" = ok

echo 'step=call-version'
avm-local-stand call "${COMMON[@]}" --address "$ADDRESS" --method causal.a.version --args-json null --identity package-owner --extra-currencies '' --block-time 1800000010 --created-at 1800000009 --expire-at 1800003609 --fuel-fee-shells 1000 > "$WORK/call.json"
test "$(jq -r .status "$WORK/call.json")" = ok
test "$(jq -r .method "$WORK/call.json")" = causal.a.version
test "$(jq -r .state_decode_error "$WORK/call.json")" = null

# Causal A requires the embedded owner key for external admission. The public
# user identity is a negative control and must leave the entire stand journal unchanged.
cp "$STATE" "$WORK/before-unauthorized.state"
set +e
avm-local-stand call "${COMMON[@]}" --address "$ADDRESS" --method causal.a.version --args-json null --identity user --extra-currencies '' --block-time 1800000011 --created-at 1800000010 --expire-at 1800003610 --fuel-fee-shells 1000 > "$WORK/unauthorized.json"
unauthorized_rc=$?
set -e
test "$unauthorized_rc" -eq 2
test "$(jq -r .status "$WORK/unauthorized.json")" = error
jq -er .error "$WORK/unauthorized.json" | grep -Fq AccountKeyNotAllowed
cmp -s "$WORK/before-unauthorized.state" "$STATE"


# Zero fee is refused before execution and does not change stand state.
cp "$STATE" "$WORK/before-unpaid.state"
set +e
avm-local-stand call "${COMMON[@]}" --address "$ADDRESS" --method causal.a.version --args-json null --identity package-owner --extra-currencies '' --block-time 1800000011 --created-at 1800000010 --expire-at 1800003610 --fuel-fee-shells 0 > "$WORK/unpaid.json"
unpaid_rc=$?
set -e
test "$unpaid_rc" -eq 2
test "$(jq -r .status "$WORK/unpaid.json")" = error
jq -er .error "$WORK/unpaid.json" | grep -Fq RouteRequiresFee
cmp -s "$WORK/before-unpaid.state" "$STATE"


echo 'step=inspect'
avm-local-stand inspect "${COMMON[@]}" > "$WORK/inspect.json"
echo 'step=replay'
avm-local-stand replay "${COMMON[@]}" > "$WORK/replay.json"

jq -e '.status == "ok" and .receipt_count == 2 and .accepted_input_count == 2' "$WORK/replay.json" > /dev/null
echo "Replayed contract-a-v1 at $ADDRESS"
if [[ $# == 1 ]]; then
  mkdir -- "$1"
  if [[ -n ${WC_STAND_COPY:-} ]]; then cp "$STATE" "$WC_STAND_COPY"; fi
  cp "$PROFILE" "$SDK/BUILD-MANIFEST.json" "$1"
  (cd "$SDK" && sha256sum profiles/wasmtime-release-profile.v1 bin/avm-local-stand bin/avm-contract-build examples/contract-a-v1/src/lib.rs) > "$1/tools.sha256"
  cp "$WORK"/*.json "$ART"/contract.* "$EXAMPLE/target/avm-build-provenance.txt" "$1"
fi
