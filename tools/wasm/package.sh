#!/usr/bin/env bash
# Package the same stage used by the installed checks
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
stage=$(realpath "$1")
mkdir -p "$2"
out=$(realpath "$2")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/stage" "$work/notices"
cp "$here"/{cli,driver,inspect,host,wasi}.mjs "$here/index.html" "$work/"
cp -R "$here/bin" "$work/"
cp "$here"/vendor/{LICENSE,NOTICE} "$work/notices/"
cp -R "$stage/notices" "$work/notices/rattle"
cp "$stage/REVISION" "$work/"
(cd "$stage" && sha256sum --check --quiet SHA256SUMS)
cp "$stage"/{compiler,generator,REVISION,SHA256SUMS,host.mjs} "$stage"/{core,os,access,global,alloc,heap,std}.{rtm,interface,codegen-interface,object} "$work/stage/"
cmp "$work/host.mjs" "$work/stage/host.mjs"
cd "$out"
asset=rattle-wasm-linux-x86_64.tar.gz
tar --sort=name --mtime=@0 --owner=0 --group=0 -czf "$asset" -C "$work" REVISION bin stage notices cli.mjs driver.mjs inspect.mjs host.mjs wasi.mjs index.html
sha256sum "$asset" > SHA256SUMS.wasm
