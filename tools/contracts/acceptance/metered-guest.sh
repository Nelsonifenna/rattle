#!/usr/bin/env bash
# One isolated metered guest build. The caller owns a new build directory.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
new=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to AVM SDK 0.7.7}")
mkdir -- "${1:?Pass a new build directory}"
cd "$1"
unset CARGO_TARGET_DIR
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=1.99.1
guest_cargo=${AVM_GUEST_CARGO:-}
guest_rustc=${AVM_GUEST_RUSTC:-}
if [[ -z $guest_cargo || -z $guest_rustc ]]; then
  guest_cargo=$(rustup which --toolchain 1.99.1 cargo)
  guest_rustc=$(rustup which --toolchain 1.99.1 rustc)
fi
(
  cd "$new"
  printf '%s  SHA256SUMS\n' c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
)
cp -R "$new/crates" "$new/Cargo.lock" "$new/Cargo.toml" .
chmod -R u+w crates
guest="$PWD/examples/metered"
mkdir -p "$guest/src"
for path in Cargo.toml Cargo.lock avm-contract.toml src/lib.rs src/price.rs; do
  cp "$here/../adapters/acki/metered/$path" "$guest/$path"
done
CARGO="$guest_cargo" RUSTC="$guest_rustc" \
  "${AVM_GUEST_BUILDER:-$new/bin/avm-contract-build}" build --manifest-path "$guest/Cargo.toml"
