#!/usr/bin/env bash
# Build the reviewed fixtures and run only on a fresh local sandbox.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
: "${NEAR_SANDBOX_BIN_PATH:?Set the path to the Linux x86_64 sandbox 2.13.0 binary}"
test "$#" = 1 || { echo "Usage: $0 NEW_OUTPUT_DIRECTORY" >&2; exit 2; }
export NEAR_SANDBOX_BIN_PATH
NEAR_SANDBOX_BIN_PATH=$(realpath -e "$NEAR_SANDBOX_BIN_PATH")
printf '%s  %s\n' 634bc8c5e14a53c2a622c787975201b1505ec07712b8159f38e97ede3607e114 "$NEAR_SANDBOX_BIN_PATH" | sha256sum --check
mkdir -- "$1"
WC_NEAR_OUT=$(realpath "$1")
WC_NEAR_WASM="$WC_NEAR_OUT/wasm"
export WC_NEAR_WASM WC_NEAR_OUT CARGO_NET_OFFLINE=true
mkdir "$WC_NEAR_WASM"
"$NEAR_SANDBOX_BIN_PATH" --version > "$WC_NEAR_OUT/host.txt"
for spec in near-codecs:wc_near_codecs_fixture ft:wc_near_ft_sandbox yield:wc_near_yield global:wc_near_global flow:wc_near_flow; do
  name=${spec%:*}
  target="$here/../../target/near-fixtures"
  RUSTFLAGS='--cfg near' cargo +1.99.1 build --manifest-path "$here/fixtures/$name/Cargo.toml" --offline --locked --target-dir "$target" --release --target wasm32-unknown-unknown
  cp "$target/wasm32-unknown-unknown/release/${spec#*:}.wasm" "$WC_NEAR_WASM/$name.wasm"
done
RUSTFLAGS="--cfg near" cargo +1.99.1 build --manifest-path "$here/fixtures/flow/Cargo.toml" --features v2 --offline --locked --target-dir "$target" --release --target wasm32-unknown-unknown
cp "$target/wasm32-unknown-unknown/release/wc_near_flow.wasm" "$WC_NEAR_WASM/flow-v2.wasm"
export WC_DRIVER="$here/../../target/debug/rattle-contract"
test -x "$WC_DRIVER"
cargo test --manifest-path "$here/Cargo.toml" --offline --locked --test fixtures -- --nocapture --test-threads=1
