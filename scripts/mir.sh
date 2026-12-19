#!/bin/bash
source "$(dirname "$0")/common.sh"

usage='usage: TREE=... STAGE=... scripts/mir.sh OUT_DIR library | scripts/mir.sh OUT_DIR NAME ROOT [DEPENDENCY...]'
out=${1:?$usage}
what=${2:?$usage}
mkdir -p "$out"

library=(library/core library/os library/access library/global library/alloc library/heap library/std)

if [ "$what" = library ] && [ $# -eq 2 ]; then
  for crate in "${library[@]}"; do
    name=$(crate_name "$crate")
    options=()
    for dependency in $(crate_dependencies "$crate"); do
      dependency=$STAGE/$(crate_name "$dependency")
      options+=(--interface "$dependency.interface" --codegen-interface "$dependency.codegen-interface")
    done
    "$RATTLE" mir --library-crates "$LIBRARY" --crate-name "$name" --output "$out/$name.rtm" \
      "${options[@]}" "$(crate_root "$crate")"
    echo "$out/$name.rtm"
  done
  exit
fi

root=${3:?$usage}
options=()
for crate in "${library[@]}"; do
  name=$(crate_name "$crate")
  options+=(--interface "$STAGE/$name.interface" --codegen-interface "$STAGE/$name.codegen-interface")
done
for dependency in "${@:4}"; do
  options+=(--interface "$out/$dependency.interface" --codegen-interface "$out/$dependency.codegen-interface")
done
[ -z "${EDITION:-}" ] || options+=(--edition "$what/$EDITION")
for feature in ${FEATURES:-}; do
  options+=(--feature "$what/$feature")
done

step() {
  "$RATTLE" "$1" --library-crates "$LIBRARY" --crate-name "$what" --output "$out/$what.$2" "${options[@]}" "$root"
}

step interface interface &
step codegen-interface codegen-interface &
step mir rtm
wait
echo "$out/$what.rtm"
