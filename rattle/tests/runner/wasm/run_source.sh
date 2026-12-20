#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# Tests that a Rattle source crate compiled by the wasm64 backend exits with main's status in wasmtime.
set -eu
bodies=$(realpath -s "$1")
fixtures=$(realpath -s "$2")
wasmtime=$(realpath -s "$3")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"$fixtures" "$tmp" "$bodies" hello_wasm
status=0
"$wasmtime" run "$tmp/source.wasm" > "$tmp/output" 2> "$tmp/errors" || status=$?
if [ "$status" != 42 ]; then
  echo "source: wasmtime exited $status, not 42"
  cat "$tmp/output" "$tmp/errors" >&2
  exit 1
fi
echo "a Rattle source crate compiles to wasm64 and exits with 42 in wasmtime"
