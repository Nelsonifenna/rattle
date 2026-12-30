#!/usr/bin/env bash
# Source this file with an unused output path and a fixture name.
set -euo pipefail
umask 077
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fixture=${2:?missing fixture}
# Keep SDK outputs under the temporary guest, even with a shared driver target.
unset CARGO_TARGET_DIR
sdk=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to AVM SDK 0.7.7}")
(
  cd "$sdk"
  printf '%s  SHA256SUMS\n' c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
)
mkdir -- "$1"
out=$(realpath "$1")
test -d "$out"
if [[ ${AVM_STABLE_WORKDIR:-} == yes ]]; then
  work="${TMPDIR:?}/avm-guest"
  mkdir -- "$work"
else
  work=$(mktemp -d)
fi
trap 'rm -rf -- "$work"' EXIT
cd "$work"
profile="$sdk/profiles/wasmtime-release-profile.v1"
cp -R "$sdk/crates" "$sdk/Cargo.lock" "$sdk/Cargo.toml" .
chmod -R u+w crates
mkdir -p "examples/$fixture/src"
if [[ $fixture == wallet ]]; then
  cp -R "$sdk/examples/wallet/." examples/wallet/
else
  for path in Cargo.toml Cargo.lock avm-contract.toml src/lib.rs; do
    cp "$here/../adapters/acki/$fixture/$path" "examples/$fixture/$path"
  done
fi
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=1.99.1
guest_cargo=${AVM_GUEST_CARGO:-}
guest_rustc=${AVM_GUEST_RUSTC:-}
if [[ -z $guest_cargo || -z $guest_rustc ]]; then
  guest_cargo=$(rustup which --toolchain 1.99.1 cargo)
  guest_rustc=$(rustup which --toolchain 1.99.1 rustc)
fi
CARGO="$guest_cargo" RUSTC="$guest_rustc" \
  "${AVM_GUEST_BUILDER:-$sdk/bin/avm-contract-build}" build --manifest-path "$work/examples/$fixture/Cargo.toml"
art="$work/examples/$fixture/target/avm"
sdk_stand(){ ${AVM_SDK_LOADER:+"$AVM_SDK_LOADER"} "$sdk/bin/avm-local-stand" "$@"; }
stand(){ local c=$1; shift; sdk_stand "$c" --state "$PWD/state" --wasmtime-profile "$profile" "$@"; }
stand init > init.json
owner=$(jq -er ".identities.${identity:-developer}" init.json)
args=(--wasm "$art/contract.wasm" --acab "$art/contract.acab" --descriptor "$art/contract.descriptor" --salt-hex "$(printf %s "$fixture" | od -An -tx1 | tr -d ' \n')" --init-json "${init_json:-null}" --owner-id "$owner" --block-time 1800000000 --created-at 1800000000 --expire-at 1800003600 --fuel-fee-shells 1000)
stand deploy --quote-address "${args[@]}" >quote.json
addr=$(jq -er .address quote.json)
stand fund-user --address "$addr" --shells "${funding:-100000}" > fund.json
stand deploy "${args[@]}" >deploy.json
