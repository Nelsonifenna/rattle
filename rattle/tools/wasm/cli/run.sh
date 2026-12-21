#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

set -euo pipefail

runner="$1"
file="$TEST_TMPDIR/module.wasm"
out="$TEST_TMPDIR/out"
err="$TEST_TMPDIR/err"

invoke() {
    PATH=/nonexistent "$runner" run "$@" >"$out" 2>"$err"
}

reject() {
    local reason="$1"
    shift
    if invoke "$@"; then
        exit 1
    fi
    test ! -s "$out"
    grep -F -- "$reason" "$err" > /dev/null
}

expect() {
    local result="$1"
    shift
    invoke --invoke "$@"
    test ! -s "$err"
    printf '%s\n' "$result" | cmp - "$out"
}

printf '\0asm\x01\0\0\0\x01\x08\x02\x60\0\0\x60\0\x01\x7f\x03\x03\x02\0\x01\x07\x0e\x02\x06_start\0\0\x01x\0\x01\x0a\x0a\x02\x03\0\0\x0b\x04\0\x41\x2a\x0b' >"$file"
cp "$file" "$file.original"
reject 'usage:' "$file"
reject 'usage:' --invoke x
reject 'missing export' --invoke unknown "$file"
reject 'wrong number' --invoke x "$file" 1
reject 'unreachable in function 0 at byte 0x2c' --invoke _start "$file"
expect 42 x "$file"
cmp "$file" "$file.original"

printf '\0asm\x01\0\0\0\x01\x07\x01\x60\x02\x7f\x7f\x01\x7f\x03\x02\x01\0\x07\x07\x01\x03add\0\0\x0a\x09\x01\x07\0\x20\0\x20\x01\x6a\x0b' >"$file"
reject 'wrong number' --invoke add "$file" 1
reject 'invalid i32' --invoke add "$file" 2147483648 0
reject 'invalid i32' --invoke add "$file" -2147483649 0
expect -2147483648 add "$file" 2147483647 1
expect -1 add "$file" -1 0

printf '\0asm\x01\0\0\0\x01\x05\x01\x60\0\x01\x7f\x03\x02\x01\0\x07\x05\x01\x01x\0\0\x0a\x10\x01\x0e\x02\x0a\x7f\x01\x7e\x41\x2a\x21\0\x20\0\x0f\0\x0b' >"$file"
expect 42 x "$file"

printf '\0asm\x01\0\0\0\x01\x0d\x02\x60\x02\x7f\x7f\x01\x7f\x60\x02\x7f\x7f\x01\x7f\x03\x03\x02\0\x01\x07\x0d\x02\x03add\0\0\x03sub\0\x01\x0aE\x02\x21\x02\x0a\x7f\x01\x7e\x20\0\xac\x20\x01\xac\x7c\x22\x0c\xa7\xac\x20\x0cR\x04\x40\0\x0b\x20\x0c\xa7\x21\x02\x20\x02\x0f\0\x0b\x21\x02\x0a\x7f\x01\x7e\x20\0\xac\x20\x01\xac\x7d\x22\x0c\xa7\xac\x20\x0cR\x04\x40\0\x0b\x20\x0c\xa7\x21\x02\x20\x02\x0f\0\x0b' >"$file"
expect 8 add "$file" 5 3
expect 2 sub "$file" 5 3
reject 'unreachable in function 0 at byte 0x44' --invoke add "$file" 2147483647 1

printf '\0asm\x01\0\0\0\x01\x07\x01\x60\x02\x7f\x7f\x01\x7f\x03\x02\x01\0\x07\x05\x01\x01x\0\0\x0a\x09\x01\x07\0\x20\0\x20\x01\x6e\x0b' >"$file"
reject 'integer divide by zero in function 0 at byte 0x25' --invoke x "$file" 17 0
expect 3 x "$file" 17 5

printf '\0asm\x01\0\0\0\x01\x06\x01\x60\x01\x7e\x01\x7e\x03\x02\x01\0\x07\x05\x01\x01i\0\0\x0a\x06\x01\x04\0\x20\0\x0b' >"$file"
reject 'invalid i64' --invoke i "$file" 9223372036854775808
expect -9223372036854775808 i "$file" -9223372036854775808

printf '\0asm\x01\0\0\0\x01\x04\x01\x60\0\0\x03\x02\x01\0\x07\x05\x01\x01r\0\0\x0a\x06\x01\x04\0\x10\0\x0b' >"$file"
reject 'call frame limit' --invoke r "$file"
printf '\0asm\x01\0\0\0\x01\x04\x01\x60\0\0\x03\x02\x01\0\x07\x05\x01\x01v\0\0\x0a\x04\x01\x02\0\x0b' >"$file"
invoke --invoke v "$file"
test ! -s "$out"
test ! -s "$err"

for pages in 1 0; do
    printf '\0asm\x01\0\0\0\x01\x06\x01\x60\x01\x7f\x01\x7f\x03\x02\x01\0\x05\x03\x01\0%b\x07\x05\x01\x01x\0\0\x0a\x09\x01\x07\0\x20\0\x28\x02\0\x0b\x0b\x08\x01\0\x41\0\x0b\x02\x2a\0' "\\x$pages" >"$file"
    if ((pages)); then
        expect 42 x "$file" 0
        reject 'out of bounds memory access in function 0 at byte 0x27' --invoke x "$file" 65533
    else
        reject 'data segment 0 is out of bounds' --invoke x "$file" 0
    fi
done

printf '\0asm' >"$file"
reject 'malformed module' --invoke x "$file"
truncate -s 1048577 "$file"
reject 'module exceeds' --invoke x "$file"
