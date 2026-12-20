#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# Tests that the test runner runs linked wasm64 modules in wasmtime and maps traps to 132 and 133.
set -eu
fixtures=$(realpath -s "$1")
wasmtime=$(realpath -s "$2")
runner=$(realpath -s "$3")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"$fixtures" "$tmp"
export WASMTIME="$wasmtime"

check_case() {
  local module=$1 test=$2 expected_status=$3 expected_report=$4
  printf '1 %s\n' "$test" > "$tmp/$test.tests"
  local status=0
  bash "$runner" "$tmp/$module.wasm" "$tmp/$module.wasm" "$tmp/$test.tests" 5 \
    > "$tmp/$test.report" 2> "$tmp/$test.errors" || status=$?
  if [ "$status" != "$expected_status" ]; then
    echo "$test: runner exited $status, not $expected_status"
    cat "$tmp/$test.report" "$tmp/$test.errors" >&2
    exit 1
  fi
  if ! diff -u <(printf '%s\n' "$expected_report") "$tmp/$test.report"; then
    cat "$tmp/$test.errors" >&2
    exit 1
  fi
}

check_case pass pass 0 $'ok      pass\n1 passed, 0 failed'
check_case panic panic 1 $'FAILED  panic: panicked\n0 passed, 1 failed'
check_case overflow overflow 1 $'FAILED  overflow: ran out of room\n0 passed, 1 failed'
check_case divide divide 1 $'FAILED  divide: ran out of room\n0 passed, 1 failed'
check_case stack stack 1 $'FAILED  stack: ran out of room\n0 passed, 1 failed'
echo "the wasm test runner maps traps to 132 and 133"
