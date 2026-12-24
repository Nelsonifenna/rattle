#!/usr/bin/env bash
# Build the two reviewed fixtures, run only the pinned local sandbox and retain evidence.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
templates="$here/../../templates"
: "${NEAR_SANDBOX_BIN_PATH:?Set NEAR_SANDBOX_BIN_PATH to the Linux x86_64 near-sandbox 2.13.0 binary}"
test "$#" = 1 || { echo "Usage: $0 NEW_OUTPUT_DIRECTORY" >&2; exit 2; }
export NEAR_SANDBOX_BIN_PATH
NEAR_SANDBOX_BIN_PATH=$(realpath -e "$NEAR_SANDBOX_BIN_PATH")
printf '%s  %s\n' 634bc8c5e14a53c2a622c787975201b1505ec07712b8159f38e97ede3607e114 "$NEAR_SANDBOX_BIN_PATH" | sha256sum --check
mkdir -- "$1"
WC_NEAR_OUT=$(realpath "$1")
WC_NEAR_WASM="$WC_NEAR_OUT/wasm"
export WC_NEAR_WASM WC_NEAR_OUT CARGO_NET_OFFLINE=true
mkdir "$WC_NEAR_WASM"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
"$NEAR_SANDBOX_BIN_PATH" --version > "$WC_NEAR_OUT/host.txt"
rustup run 1.99.1 rustc -vV > "$WC_NEAR_OUT/rustc.txt"
for name in near worker; do
  mkdir -p "$work/$name/src"
  cp "$templates/$name"/Cargo.{lock,toml} "$work/$name/"
  cp "$templates/$name/src/lib.rs" "$work/$name/src/"
  if [[ $name == near ]]; then cp "$templates/common/domain.rs" "$work/$name/src/"; fi
  cargo +1.99.1 build --locked --offline --manifest-path "$work/$name/Cargo.toml" \
    --target-dir "$work/target" --release --target wasm32-unknown-unknown
  actor=$name
  if [[ $actor == near ]]; then actor=vault; fi
  cp "$work/target/wasm32-unknown-unknown/release/wc_${name}_template.wasm" "$WC_NEAR_WASM/$actor.wasm"
done
cargo test --manifest-path "$here/Cargo.toml" --locked --offline --test sandbox -- --nocapture
