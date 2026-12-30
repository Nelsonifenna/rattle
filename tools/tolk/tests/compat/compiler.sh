#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/../../../../.github/scripts/tolk-compiler.sh"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
git init -q
snapshot() {
    git add .
    git write-tree
}
mkdir -p tools/tolk
echo contract > tools/tolk/example
ref=$(snapshot)
echo changed >> tools/tolk/example
test "$(compiler_matches "$ref" "$(snapshot)")" = true
compiler_digest() {
    compiler_inputs | sha256sum
}
initial=$(compiler_digest)
mkdir -p rattle/tests/programs/hello
echo fixture > rattle/tests/programs/hello/output
test "$(compiler_matches "$ref" "$(snapshot)")" = true
test "$(compiler_digest)" = "$initial"
for file in antt/input rattle/input x86-model/input rattle/tests/defs.bzl; do
    ref=$(snapshot)
    before=$(compiler_digest)
    mkdir -p "$(dirname "$file")"
    echo changed > "$file"
    test "$(compiler_matches "$ref" "$(snapshot)")" = false
    test "$(compiler_digest)" != "$before"
done
# A revert can change the compiler relative to the branch base while
# restoring the reference compiler, even if the Tolk source still differs.
reference=$(snapshot)
echo another-change >> rattle/tests/defs.bzl
base=$(snapshot)
git show "$reference:rattle/tests/defs.bzl" > rattle/tests/defs.bzl
echo unrelated >> tools/tolk/example
reverted=$(snapshot)
test "$reference" != "$reverted"
test "$(compiler_matches "$base" "$reverted")" = false
test "$(compiler_matches "$reference" "$reverted")" = true
if compiler_matches missing "$(snapshot)" 2>/dev/null; then exit 1; fi
echo 'Compiler selection passed'
