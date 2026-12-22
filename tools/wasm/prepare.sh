#!/usr/bin/env bash
set -euo pipefail

usage='usage: prepare.sh SOURCE OUTPUT'
source_tree=$(realpath "${1:?$usage}")
out=$(realpath -m "${2:?$usage}")
repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
compiler="$source_tree/rattle/build/rattle"
[[ -x "$compiler" ]] || { echo "missing executable compiler: $compiler" >&2; exit 1; }
test "$(cat "$source_tree/rattle/build/REVISION")" = "$(git -C "$source_tree" rev-parse HEAD)"
git -C "$source_tree" diff --quiet HEAD -- rattle
if [[ $(cat "$source_tree/rattle/build/REVISION") == b49407d26f132d3c2dc5433d9f2c59a73d01c19c ]]; then
    echo "f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0  $compiler" | sha256sum --check
else
    test "$(git -C "$source_tree" rev-parse HEAD)" = "${GITHUB_SHA:?Expected a verified CI compiler}"
    tar -xOzf "$source_tree/incoming/rattle-linux-x86_64.tar.gz" rattle | cmp - "$compiler"
fi
test "$(git -C "$source_tree" rev-parse HEAD:rattle)" = 2d295ef1b13ca03a0868d0ac61e4f2f8fe92d9a5
[[ ! -e $out ]] || { echo "Use a fresh output directory" >&2; exit 1; }
mkdir -p "$out"
TREE="$source_tree/rattle"
LIBRARY=core,os,access,heap,global,alloc,std

crate_name() { echo "${1##*[/:]}"; }
crate_root() {
  { ls "$TREE/${1%:*}"/src/{lib,main}.rt "$TREE/build/${1%:*}/src/lib.rt" "$TREE/${1%:*}"/src/{lib,main}.rs 2>/dev/null || true; } | head -n 1
}
crate_dependencies() {
  [[ "$1" == library/core ]] || echo library/core
  sed -En 's|^ *(deps = \[)?"//([^"]*).*|\2|p' "$TREE/${1%:*}/BUILD.bazel"
}
crate_closure() (
  declare -A seen
  visit() {
    local dependency
    seen[$1]=yes
    for dependency in $(crate_dependencies "$1"); do
      [[ ${seen[$dependency]:-} ]] || visit "$dependency"
    done
    echo "$1"
  }
  for item; do [[ ${seen[$item]:-} ]] || visit "$item"; done
)
roots=(library/std compiler/base compiler/limits compiler/encoding compiler/mir compiler/backend/abi/layout compiler/cli/header:file_header)
objects=()
compile() {
    local name=$1 root=$2 dep base step
    shift 2
    local options=(--library-crates "$LIBRARY" --crate-name "$name")
    for dep; do
        base="$out/$(crate_name "$dep")"
        options+=(--interface "$base.interface" --codegen-interface "$base.codegen-interface")
    done
    echo "$name"
    for step in interface codegen-interface; do
        "$compiler" "$step" "${options[@]}" --output "$out/$name.$step" "$root"
    done
    "$compiler" object --baseline "${options[@]}" --output "$out/$name.object" "$root"
    objects+=("$out/$name.object")
    if [[ $root == "$TREE"/library/* ]]; then
        "$compiler" mir "${options[@]}" --output "$out/$name.rtm" "$root"
    fi
}
for crate in $(crate_closure "${roots[@]}"); do
    mapfile -t deps < <(crate_dependencies "$crate")
    compile "$(crate_name "$crate")" "$(crate_root "$crate")" "${deps[@]}"
done
# The compiler embeds source names in diagnostics. Keep the checkout path out of the binary.
cd "$repo/tools/wasm"
compile rattle_wasm vendor/src/main.rs library/core "${roots[@]}"
"$compiler" link --unproved --crate-name rattle_wasm --library-crates "$LIBRARY" --output "$out/generator" "${objects[@]}"
chmod +x "$out/generator"
if grep -aFq -- "$repo/tools/wasm/vendor/" "$out/generator"; then
    echo "The generator contains the checkout path" >&2
    exit 1
fi
bash "$repo/tools/wasm/seal.sh" "$source_tree" "$out"
