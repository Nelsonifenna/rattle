#!/usr/bin/env bash
# A10. Resolve indexed events in the pinned SDK corpus or a saved capture.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
sdk=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to AVM SDK 0.7.7}")
if (( $# != 1 && ($# < 3 || $# % 3 != 0) )); then
  echo "usage: $0 OUT [SNAPSHOT INDEX_SHA256 [--base SNAPSHOT INDEX_SHA256]...]" >&2
  exit 2
fi
(
  cd "$sdk"
  printf '%s  SHA256SUMS\n' c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff | sha256sum --check
  sha256sum --quiet --check SHA256SUMS
)
mkdir -- "$1"
out=$(realpath -e "$1")
shift
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cp -R "$sdk/host" "$sdk/profiles" "$work/"
base="$work/host/verification-tests"
mkdir "$base/fixtures/review"
if (( $# >= 2 )); then
  "${WC_DRIVER:-rattle-contract}" audit avm-events --evidence "$1" --index-sha256 "$2" > "$out/audit.json"
  python3 -B "$here/history.py" "$base/fixtures" "$out" "$@" || exit 5
else
  python3 -B "$here/history.py" "$base/fixtures" "$out"
fi
cd "$work"
# Reuse the release's block parser and the exact binary field codec it already locks.
printf '\n#[path = "wc/history.rs"]\nmod wc;\n' >> "$base/tests/real_blocks.rs"
mkdir "$base/tests/wc"
cp "$here/../adapters/acki/history.rs" "$base/tests/wc/"
sed -i '/^\[dev-dependencies\]/a avm-account-codec = { path = "../node/libs/avm-account-codec" }' "$base/Cargo.toml"
sed -i '/^name = "avm-host-verification-tests"$/,/^\]$/ { / "avm-block",/i\ "avm-account-codec",
}' host/Cargo.lock
sed -i '/^\[dev-dependencies\]/a avm-event-binary-codec = { path = "../node/libs/avm-event-binary-codec" }' "$base/Cargo.toml"
sed -i '/^name = "avm-host-verification-tests"$/,/^\]$/ { / "avm-event-capnp-codec",/i\ "avm-event-binary-codec",
}' host/Cargo.lock
sed -i '/^\[dev-dependencies\]/a sha2 = "=0.10.9"' "$base/Cargo.toml"
sed -i '/^name = "avm-host-verification-tests"$/,/^\]$/ { / "serde_json",/a\ "sha2",
}' host/Cargo.lock
# SDK tests embed CARGO_MANIFEST_DIR. Never share that executable across captures.
export CARGO_TARGET_DIR="$work/target"
export WC_REPORT="$work/history.json"
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_RUNNER="prlimit --as=2147483648 --cpu=90 --"
if ! cargo +1.98.0 test --offline --locked --manifest-path host/Cargo.toml \
  --package avm-host-verification-tests --test real_blocks | tee "$out/tests.txt"; then
  if (( $# >= 2 )) && grep -q '^test wc::wc_event_membership ... FAILED' "$out/tests.txt"; then
    exit 5
  fi
  exit 1
fi
python3 -B "$here/blocks.py" "$work/history.json" "$base/fixtures/review/events.json" || exit 5
jq -e --slurpfile source "$out/source.json" '.source == $source[0]' "$work/history.json" >/dev/null || exit 5
cp "$work/history.json" host/PROVENANCE.md "$out/"
cat "$out/history.json"
if ! jq -e '.missingMessageLinks == 0' "$out/history.json" >/dev/null; then
  echo "Missing consumed or local messages for indexed events" >&2
  exit 5
fi
