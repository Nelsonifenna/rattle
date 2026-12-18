#!/bin/bash
set -euo pipefail

usage='usage: TREE=upstream/rattle scripts/stage.sh RELEASE_DIR STAGE_DIR'
release=${1:?$usage}
stage=${2:?$usage}
: "${TREE:?$usage}"
STAGE=$stage
RATTLE=$release/bin/rattle
source "$(dirname "$0")/common.sh"
mkdir -p "$stage"

roots=(compiler/base compiler/limits compiler/encoding compiler/mir compiler/backend/abi/layout
  compiler/cli/header:file_header)

for crate in $(crate_closure "${roots[@]}"); do
  name=$(crate_name "$crate")
  case $crate in
    library/*)
      ln -sf "$(realpath "$release/lib/$name.rti")" "$stage/$name.interface"
      ln -sf "$(realpath "$release/lib/$name.rtc")" "$stage/$name.codegen-interface"
      ln -sf "$(realpath "$release/lib/$name.rto")" "$stage/$name.object"
      continue
      ;;
  esac
  options=()
  for dependency in $(crate_dependencies "$crate"); do
    dependency=$stage/$(crate_name "$dependency")
    options+=(--interface "$dependency.interface" --codegen-interface "$dependency.codegen-interface")
  done
  root=$(crate_root "$crate")
  for step in interface codegen-interface object; do
    extra=()
    [ $step != object ] || extra=(--baseline)
    "$RATTLE" $step --library-crates "$LIBRARY" --crate-name "$name" --output "$stage/$name.$step" \
      "${options[@]}" "${extra[@]}" "$root"
  done
  echo "$stage/$name.object"
done
