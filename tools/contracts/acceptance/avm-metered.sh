#!/usr/bin/env bash
# Build one guest and use a separate local journal per SDK and order.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
new=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to AVM SDK 0.7.7}")
old=$(realpath -e "${SDK_074:?Set SDK_074 to AVM SDK 0.7.4}")
driver=$(realpath -e "${WC_DRIVER:-$here/../target/debug/rattle-contract}")
python3 -B -c 'import blake3'
mkdir -- "${1:?Pass a new output directory}"
out=$(realpath -e "$1")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
unset CARGO_TARGET_DIR
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=1.99.1
verify() (
  cd "$1"
  printf '%s  SHA256SUMS\n' "$2" | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
)
verify "$new" c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff
verify "$old" 7c1225e19d394a1129c7a49cf76f6caefa5c6f679e136c19d1ac877dfb64459d
for build in first second; do
  mkdir -p "$build/examples/metered/src"
  cp -R "$new/crates" "$new/Cargo.lock" "$new/Cargo.toml" "$build/"
  guest="$work/$build/examples/metered"
  for path in Cargo.toml Cargo.lock avm-contract.toml src/lib.rs src/price.rs; do
    cp "$here/../adapters/acki/metered/$path" "$guest/$path"
  done
  CARGO="$(rustup which --toolchain 1.99.1 cargo)" RUSTC="$(rustup which --toolchain 1.99.1 rustc)" \
    "$new/bin/avm-contract-build" build --manifest-path "$guest/Cargo.toml"
  cp "$guest/target/avm-build-provenance.txt" "$out/$build.txt"
done
for file in contract.wasm contract.descriptor contract.acab; do
  cmp "$guest/target/avm/$file" "first/examples/metered/target/avm/$file"
  cp "$guest/target/avm/$file" "$out"
done
"$driver" inspect --target acki-avm-v2 --wasm "$out/contract.wasm" --acab "$out/contract.acab" \
  --descriptor "$out/contract.descriptor" > "$out/inspect.json"
"$driver" audit metered-price --evidence "$out/contract.wasm" > "$out/price.json"
replay() {
  local version=$1 sdk=$2 dest="$out/$1" profile kind
  echo "Run $version"
  python3 -B "$here/meter_stand.py" "$sdk" "$out" "$dest"
  profile="$sdk/profiles/wasmtime-release-profile.v1"
  cp "$profile" "$sdk/SHA256SUMS" "$dest"
  for kind in replay controls overlap; do
    python3 -B "$here/meter_vectors.py" "$dest" "$kind" > "$dest/$kind.jsonl"
    AVM_COMBINED_EXECUTION_PATH="$dest/$kind.tsv" \
      "$sdk/bin/avm-local-stand" check-contract-tests --wasm "$out/contract.wasm" \
      --manifest-path "$guest/Cargo.toml" --tests "$dest/$kind.jsonl" \
      --wasmtime-profile "$profile" > "$dest/$kind-tests.json"
  done
  echo "Completed $version"
}

# Both hosts read the same guest. Wait for both before checking or removing it.
replay 0.7.4 "$old" &
old_pid=$!
replay 0.7.7 "$new" &
new_pid=$!
status=0
wait "$old_pid" || status=$?
wait "$new_pid" || status=$?
if (( status != 0 )); then exit "$status"; fi
python3 -B "$here/meter_check.py" "$out" > "$out/settlement.json"
