#!/usr/bin/env bash
# Build once and pass the exact same bytes to all five hosts
set -euo pipefail
unset RATTLE_WASM_STAGE
driver=$(realpath "${1:?Pass the path to rattle-wasm}")
example=$(realpath -e "$(dirname "$driver")/../examples/credit")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$work/target}"
export CARGO_PROFILE_DEV_DEBUG="${CARGO_PROFILE_DEV_DEBUG:-0}"
cd "$work"
cp "$example"/{main.rt,ffi.json} .
"$driver" build --library > build.json
module=$work/.rattle-wasm/program.wasm
digest=$(jq -er '.module' build.json)
printf '60\n60\n100\n0\n' > expected
check_host() {
    local name=$1
    shift
    printf '%s  %s\n' "$digest" "$module" | sha256sum --check --quiet
    "$@" "$module" > "$work/$name.out"
    diff -u "$work/expected" "$work/$name.out"
    echo "$name passed with $digest"
}
cd "$example"
check_host JavaScript node main.mjs
(cd go && check_host Go go run -mod=readonly .)
cargo build --locked --manifest-path rust/Cargo.toml
check_host Rust "$CARGO_TARGET_DIR/debug/credit-demo"
lib=$CARGO_TARGET_DIR/debug/libcredit.a
g++ -std=c++17 -Wall -Wextra -Werror main.cpp "$lib" -ldl -lpthread -lm -o "$work/cpp"
check_host C++ "$work/cpp"
swiftc -import-objc-header rust/credit.h main.swift "$lib" -ldl -lpthread -lm -o "$work/swift"
check_host Swift "$work/swift"
