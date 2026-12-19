#!/bin/bash
set -euo pipefail

usage='usage: scripts/release.sh WORK_DIR OUT_DIR VERSION'
work=${1:?$usage}
out=${2:?$usage}
version=${3:?$usage}
here=$(cd "$(dirname "$0")/.." && pwd)
source "$here/scripts/pins.sh"

"$here/scripts/site.sh" "$work" "$work/site"
mkdir -p "$out"
out=$(cd "$out" && pwd)
name=rattle-wasm-$version-x86_64-linux
rm -rf "$out/$name"
mkdir -p "$out/$name"/{bin,lib,host}
cp "$work/tool/rattle-wasm" "$here/scripts/rattle-wasm-build" "$out/$name/bin/"
cp "$work"/mir/{core,os,access,global,alloc,heap,std}.rtm "$out/$name/lib/"
cp "$here"/host/*.mjs "$out/$name/host/"
cp "$here/LICENSE" "$here/NOTICE" "$out/$name/"
zstd -dc "$work/release.tar.zst" | tar xf - -C "$out/$name" --strip-components 1 --wildcards \
  '*/notices/rattle/LICENSE' '*/notices/rattle/NOTICE' '*/notices/rattle/library' '*/notices/rattle/compiler' \
  '*/notices/rattle/third_party'
commit=${RATTLE_WASM_COMMIT:-$(git -C "$here" rev-parse HEAD)}
cat > "$out/$name/BUILD-INFO" <<INFO
rattle-wasm $version, commit $commit
bin/rattle-wasm: src/ of that commit, compiled by the Rattle compiler of $release_url
  (sha256 of the compiler $compiler_sha256) with scripts/build-with-rattle.sh
lib/*.rtm: the MIR that the same compiler writes for the library of $upstream_url
  at commit $upstream_commit (Copyright 2026 Anthropic PBC, Apache License 2.0), with scripts/mir.sh
notices/rattle: upstream's license and notices for its compiler and library, as that release carries them.
  bin/rattle-wasm is linked with objects of that library and of six crates of that compiler.
INFO
tar --sort=name --mtime='2026-12-17 00:00:00Z' --owner=0 --group=0 --numeric-owner -C "$out" -cf - "$name" |
  gzip -n > "$out/$name.tar.gz"
cp "$work/lanternwold.wasm" "$out/lanternwold.wasm"
(cd "$out" && sha256sum "$name.tar.gz" lanternwold.wasm > SHA256SUMS)
cat "$out/SHA256SUMS"
