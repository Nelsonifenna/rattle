#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/../../../../.github/scripts/tolk-compiler.sh"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
git init -q
snapshot() {
    git add .
    git -c user.name=Rattle -c user.email=ci@example.org -c commit.gpgsign=false commit -qm "$1"
}
mkdir -p tools/tolk
echo contract > tools/tolk/example
snapshot reference
ref=$(git rev-parse HEAD)
echo changed >> tools/tolk/example
snapshot contract
test "$(compiler_matches "$ref")" = true
for dir in antt rattle x86-model; do
    ref=$(git rev-parse HEAD)
    mkdir "$dir"
    echo changed > "$dir/input"
    snapshot "$dir"
    test "$(compiler_matches "$ref")" = false
done
if compiler_matches missing 2>/dev/null; then exit 1; fi
echo 'Compiler selection passed'
