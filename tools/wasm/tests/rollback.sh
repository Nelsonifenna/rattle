#!/usr/bin/env bash
# Exercise the candidate launcher and roll back through the signed installer
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
# shellcheck source=docs/install
source "$root/docs/install"
rollback_token=${GH_TOKEN:-}
unset GH_TOKEN GITHUB_TOKEN
artifacts=$(realpath "$1")
revision=$2
verify_wasm "$artifacts" "$revision"
prefix=$(mktemp -d)
trap 'rm -rf -- "$prefix"' EXIT
base=$prefix/share/rattle
mkdir -p "$prefix/bin" "$base/candidate/bin" "$base/candidate/wasm" "$prefix/project"
tar -xzf "$artifacts/$wasm" -C "$base/candidate/wasm"
ln -s ../wasm/bin/rattle-wasm "$base/candidate/bin/rattle-wasm"
ln -s candidate "$base/current"
ln -s "$base/current/bin/rattle-wasm" "$prefix/bin/rattle-wasm"
cp "$root/tools/wasm/tests/counter/main.rt" "$prefix/project/"
cd "$prefix/project"
unset RATTLE_WASM_STAGE
"$prefix/bin/rattle-wasm" build > build.json
"$prefix/bin/rattle-wasm" run > actual
cmp actual "$root/tools/wasm/tests/counter/expected.txt"
GH_TOKEN="$rollback_token" bash "$root/docs/install" --prefix "$prefix" --tag 1.0.0-alpha.2
test "$(readlink "$base/current")" = 1.0.0-alpha.2
test ! -L "$prefix/bin/rattle-wasm"
test -x "$prefix/bin/rattle"
echo "f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0  $prefix/bin/rattle" | sha256sum --check
"$prefix/bin/rattle-tolk" --help | jq -e '.commands | length > 0'
