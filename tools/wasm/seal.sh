#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source_tree=$(realpath "$1")
out=$(realpath "$2")
revision=$(git -C "$source_tree" rev-parse HEAD)
test "$(cat "$source_tree/rattle/build/REVISION")" = "$revision"
git -C "$source_tree" diff --quiet HEAD -- rattle
test "$(git -C "$source_tree" rev-parse HEAD:rattle)" = 2d295ef1b13ca03a0868d0ac61e4f2f8fe92d9a5
cd "$out"
printf '%s\n' "$revision" > REVISION
cp -R "$source_tree/rattle/build/notices" notices
cp "$source_tree/rattle/build/rattle" compiler
cp "$here/host.mjs" host.mjs
sha256sum compiler generator host.mjs REVISION {core,os,access,global,alloc,heap,std}.{rtm,interface,codegen-interface,object} > SHA256SUMS
