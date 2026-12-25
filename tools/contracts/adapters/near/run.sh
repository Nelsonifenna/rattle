#!/usr/bin/env bash
# Run exact build outputs on the pinned local sandbox and retain evidence.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
: "${NEAR_SANDBOX_BIN_PATH:?Set NEAR_SANDBOX_BIN_PATH to the Linux x86_64 near-sandbox 2.13.0 binary}"
test "$#" = 2 || { echo "Usage: $0 BUILD_DIRECTORY NEW_OUTPUT_DIRECTORY" >&2; exit 2; }
export NEAR_SANDBOX_BIN_PATH
NEAR_SANDBOX_BIN_PATH=$(realpath -e "$NEAR_SANDBOX_BIN_PATH")
printf '%s  %s\n' 634bc8c5e14a53c2a622c787975201b1505ec07712b8159f38e97ede3607e114 "$NEAR_SANDBOX_BIN_PATH" | sha256sum --check
build=$(realpath -e "$1")
mkdir -- "$2"
WC_NEAR_OUT=$(realpath "$2")
WC_NEAR_WASM="$WC_NEAR_OUT/wasm"
export WC_NEAR_WASM WC_NEAR_OUT CARGO_NET_OFFLINE=true
mkdir "$WC_NEAR_WASM"
"$NEAR_SANDBOX_BIN_PATH" --version > "$WC_NEAR_OUT/host.txt"
for actor in vault worker; do
  file="$build/$actor/contract.wasm"
  cmp "$file" "$build/rebuild/$actor/contract.wasm"
  sha=$(jq -er --arg actor "$actor" '.actors[] | select(.actor==$actor) | .comparison["contract.wasm"].leftSha256' "$build/build.json")
  printf '%s  %s\n' "$sha" "$file" | sha256sum --check
  cp "$file" "$WC_NEAR_WASM/$actor.wasm"
done
cargo test --manifest-path "$here/Cargo.toml" --locked --offline --test sandbox -- --nocapture
