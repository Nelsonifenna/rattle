#!/usr/bin/env bash
set -euo pipefail
work="$RUNNER_TEMP/wasm"
archive="${ARCHIVE_DIR:-$work}/rattle-wasm-linux-x86_64.tar.gz"
echo "$DIGEST  $archive" | sha256sum --check
mkdir -p "$work/prefix/wasm" antt/target/debug
tar -xzf "$archive" -C "$work/prefix/wasm"
cp "$work/prefix/wasm/support/antt/target/debug/antt" antt/target/debug/
bash .github/scripts/wasm-check.sh "$work" "$SUITE"
