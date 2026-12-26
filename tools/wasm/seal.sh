#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source_tree=$(realpath "$1")
source "$here/stage.sh"
check_source "$source_tree"
out=$(realpath "$2")
cd "$out"
if [[ -e notices || -L notices ]]; then
    check_notices notices
    diff -qr "$source_tree/rattle/build/notices" notices
else
    cp -R "$source_tree/rattle/build/notices" notices
fi
cp "$source_tree/rattle/build/REVISION" REVISION
cp "$source_tree/rattle/build/rattle" compiler
cp "$here/host.mjs" host.mjs
sha256sum compiler generator host.mjs REVISION {core,os,access,global,alloc,heap,std}.{rtm,interface,codegen-interface,object} > SHA256SUMS
