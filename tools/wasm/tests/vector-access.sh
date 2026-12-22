#!/usr/bin/env bash
# Build the MIR fixtures from the compiler objects left by prepare.sh.
set -euo pipefail
stage=$(realpath "$1")
out=$(realpath "$2")
here=$(cd "$(dirname "$0")" && pwd)
libraries=core,os,access,global,alloc,heap,std
options=(--library-crates "$libraries" --crate-name vector_access)
for crate in core std base encoding file_header limits mir; do
    options+=(--interface "$stage/$crate.interface" --codegen-interface "$stage/$crate.codegen-interface")
done
cd "$out"
"$stage/compiler" object --baseline "${options[@]}" --output vector_access.object "$here/vector-access.rt"
objects=()
for object in "$stage"/*.object; do
    if [[ $object != */rattle_wasm.object ]]; then objects+=("$object"); fi
done
"$stage/compiler" link --unproved --crate-name vector_access --library-crates "$libraries" \
    --output fixtures "${objects[@]}" vector_access.object
chmod +x fixtures
./fixtures
node "$here/vector-access.mjs"
