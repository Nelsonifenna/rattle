#!/usr/bin/env bash
# Exercise the compiler-only installation with the first published toolchain
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
# Follow the compiler-only instructions against the candidate as well
mkdir "$work/candidate"
cp "$RATTLE_ARCHIVE" "$(dirname "$RATTLE_ARCHIVE")/SHA256SUMS" "$work/candidate/"
(
    cd "$work/candidate"
    sha256sum --check SHA256SUMS
    tar -xzf rattle-linux-x86_64.tar.gz
    test -x rattle
    printf '%s\n' "$1" | cmp - REVISION
)
cd "$work"
tag=1.0.0-alpha.0
base="https://github.com/ever-guild/rattle/releases/download/$tag"
curl -fsSLO --retry 3 "$base/rattle-linux-x86_64.tar.gz"
curl -fsSLO --retry 3 "$base/SHA256SUMS"
echo 'c55c445ee580b55338c522e347ae7a381e5dfd47c84de68c897e65f52ab7f265  rattle-linux-x86_64.tar.gz' | sha256sum --check
sha256sum --check SHA256SUMS
tar -xzf rattle-linux-x86_64.tar.gz
test -x rattle
test "$(cat REVISION)" = a5c84c96fff6722989846b0dcffe656132887cf6
cat REVISION
