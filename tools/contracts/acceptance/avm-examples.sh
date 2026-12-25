#!/usr/bin/env bash
# Run the SDK's deployment scenarios locally. Keep generated keys in the temporary tree.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
sdk=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to AVM SDK 0.7.7}")
mkdir -- "$1"
out=$(realpath -e "$1")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp -R "$sdk" "$work/sdk"
(
  cd "$work/sdk"
  printf '%s  SHA256SUMS\n' c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
)
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=1.99.1
unset PYTHONOPTIMIZE
CARGO=$(rustup which --toolchain 1.99.1 cargo)
RUSTC=$(rustup which --toolchain 1.99.1 rustc)
export CARGO RUSTC
python3 -B "$work/sdk/scripts/tests/packaged_lifecycle.py" --bundle "$work/sdk" \
  --evidence "$work/receipts" --source-deployment
profile="$work/sdk/profiles/wasmtime-release-profile.v1"
stand="$work/sdk/bin/avm-local-stand"
reads="$work/reads"
mkdir "$out/reads"
bash "$work/sdk/examples/internal-event-reads/reads.sh" --builder "$work/sdk/bin/avm-contract-build" \
  --stand "$stand" --profile "$profile" --out "$reads" | tee "$out/reads/log.txt"
cp "$reads"/*.json "$reads"/source/examples/internal-event-reads/target/avm/contract.* "$out/reads"
cp "$reads/reads.state" "$work/review.state"
args=(--state "$work/review.state" --wasmtime-profile "$profile")
"$stand" inspect "${args[@]}" > "$out/reads/final.json"
"$stand" inspect "${args[@]}" --account "$(jq -er .address "$reads/funding.json")" > "$out/reads/reader.json"
"$stand" replay "${args[@]}" > "$out/reads/replay.json"
python3 -B "$here/examples.py" "$work/receipts" "$work/sdk" "$out"
