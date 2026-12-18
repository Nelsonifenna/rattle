#!/bin/bash
source "$(dirname "$0")/common.sh"

out=${1:?usage: TREE=... STAGE=... scripts/build-with-rattle.sh OUT_DIR}
mkdir -p "$out/objects"

direct=(library/std compiler/base compiler/limits compiler/mir compiler/backend/abi/layout
  compiler/backend/codegen compiler/backend/bodies:mir_library compiler/cli)

options=(--interface "$STAGE/core.interface" --codegen-interface "$STAGE/core.codegen-interface")
for crate in "${direct[@]}"; do
  name=$(crate_name "$crate")
  options+=(--interface "$STAGE/$name.interface" --codegen-interface "$STAGE/$name.codegen-interface")
done

step() {
  "$RATTLE" "$1" --library-crates "$LIBRARY" --crate-name rattle_wasm --output "$out/rattle_wasm.$1" "${@:2}"
}

step interface "${options[@]}" "$HERE/src/main.rs" &
step codegen-interface "${options[@]}" "$HERE/src/main.rs" &
step object --baseline "${options[@]}" "$HERE/src/main.rs"
wait

rm -f "$out"/objects/*.object
for crate in $(crate_closure "${direct[@]}"); do
  ln -sf "$(realpath "$STAGE/$(crate_name "$crate").object")" "$out/objects/"
done
cp "$out/rattle_wasm.object" "$out/objects/"

step link --unproved "$out"/objects/*.object
mv --no-target-directory "$out/rattle_wasm.link" "$out/rattle-wasm"
chmod +x "$out/rattle-wasm"
echo "$out/rattle-wasm"
