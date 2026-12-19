#!/bin/bash
set -euo pipefail

usage='usage: scripts/site.sh WORK_DIR SITE_DIR'
work=${1:?$usage}
site=${2:?$usage}
here=$(cd "$(dirname "$0")/.." && pwd)

source "$here/scripts/pins.sh"

mkdir -p "$work" "$site"
site=$(cd "$site" && pwd)
cd "$work"

fetch() {
  [ -f "$2" ] && echo "$3  $2" | sha256sum --check --status || curl -sSL --fail -o "$2" "$1"
  echo "$3  $2" | sha256sum --check --status || { echo "$2 has another sha256 than $3" >&2; exit 1; }
}

if [ ! -x release/bin/rattle ]; then
  fetch "$release_url" release.tar.zst "$release_sha256"
  mkdir -p release
  zstd -dc release.tar.zst | tar xf - -C release --strip-components 1 --wildcards \
    '*/bin/rattle' '*/lib' '*/toolchain/root/bazel-out/k8-fastbuild/bin/library/*/*.rt[ico]'
fi
echo "$compiler_sha256  release/bin/rattle" | sha256sum --check --status ||
  { echo "release/bin/rattle has another sha256 than $compiler_sha256" >&2; exit 1; }

if [ ! -x binaryen/bin/wasm-opt ]; then
  fetch "$binaryen_url" binaryen.tar.gz "$binaryen_sha256"
  mkdir -p binaryen
  tar xzf binaryen.tar.gz -C binaryen --strip-components 1
fi

checkout() {
  [ -d "$1/.git" ] || { git init -q "$1" && git -C "$1" remote add origin "$2"; }
  [ "$(git -C "$1" rev-parse -q --verify HEAD 2> /dev/null || true)" = "$3" ] && return
  [ $# -lt 4 ] || git -C "$1" sparse-checkout set --no-cone "${@:4}"
  git -C "$1" fetch -q --depth 1 --filter=blob:none origin "$3"
  git -C "$1" checkout -q FETCH_HEAD
}

checkout upstream "$upstream_url" "$upstream_commit" /rattle/library /rattle/compiler/limits /rattle/compiler/base \
  /rattle/compiler/encoding /rattle/compiler/mir /rattle/compiler/backend/abi/layout /rattle/compiler/cli/header \
  /rattle/compiler/lemmas /rattle/third_party
checkout game "$game_url" "$game_commit"

export TREE=upstream/rattle STAGE=stage RATTLE=release/bin/rattle
"$here/scripts/stage.sh" release stage > /dev/null
"$here/scripts/build-with-rattle.sh" tool > /dev/null
"$here/scripts/mir.sh" mir library > /dev/null
"$here/scripts/mir.sh" mir cellindex game/cellindex/src/lib.rt > /dev/null
"$here/scripts/mir.sh" mir halfblock game/halfblock/src/lib.rs > /dev/null
"$here/scripts/mir.sh" mir wold game/wold/src/lib.rs cellindex halfblock > /dev/null
"$here/scripts/mir.sh" mir lanternwold game/lanternwold/src/main.rs halfblock wold > /dev/null
tool/rattle-wasm --crate-name lanternwold --output lanternwold.plain.wasm \
  mir/{core,os,access,global,alloc,heap,std,cellindex,halfblock,wold,lanternwold}.rtm 2> report.txt
PATH=$PWD/binaryen/bin:$PATH "$here/scripts/optimize.sh" lanternwold.plain.wasm lanternwold.wasm $wasm_opt_options

for module in lanternwold.plain.wasm lanternwold.wasm; do
  last=$(node "$here/host/node.mjs" $module --hashes --script reel --size 64x36 --samples 1 --threads 1 | tail -n 1)
  [ "$last" = "$pinned" ] || { echo "$module prints '$last', not '$pinned'" >&2; exit 1; }
done
last=$(node "$here/host/node.mjs" lanternwold.wasm --hashes --script reel --size 64x36 --samples 1 --threads 4 | tail -n 1)
[ "$last" = "$pinned" ] || { echo "lanternwold.wasm on four threads prints '$last', not '$pinned'" >&2; exit 1; }

"$here/scripts/page.sh" lanternwold.wasm "$site"
