#!/usr/bin/env bash
# Set TVM_SOURCES to a dedicated directory outside the Rattle checkout.
# CI restores only the verified archive, Lake build outputs and Fift.
set -euo pipefail

: "${TVM_SOURCES:?set TVM_SOURCES to an external directory}"
mkdir -p "$TVM_SOURCES"
sources=$(realpath "$TVM_SOURCES")
lock=tvm-model/sources.lock.json
for name in tvm-lean catalogue ton; do
    repo=$(jq -er --arg name "$name" '.repositories[$name].repository' "$lock")
    commit=$(jq -er --arg name "$name" '.repositories[$name].revision' "$lock")
    dir="$sources/$name"
    if [[ ! -d "$dir/.git" ]]; then
        git init -q "$dir"
        git -C "$dir" fetch --no-tags --depth 1 "https://github.com/$repo.git" "$commit"
        git -C "$dir" checkout --detach FETCH_HEAD
    fi
    test "$(git -C "$dir" rev-parse HEAD)" = "$commit"
    test -z "$(git -C "$dir" status --porcelain --untracked-files=no)"
done
node tools/tvm/cli.ts inventory --check --sources "$sources" --json

version=$(jq -er .lean.version "$lock")
release="lean-$version-linux"
archive="$sources/$release.tar.zst"
if [[ ! -f "$archive" ]]; then
    curl -fsSL --retry 4 "https://github.com/leanprover/lean4/releases/download/v$version/$release.tar.zst" -o "$archive"
fi
printf '%s  %s\n' "$(jq -er .lean.archiveSha256 "$lock")" "$archive" | sha256sum --check
if [[ ! -d "$sources/$release" ]]; then
    tar --zstd -xf "$archive" -C "$sources"
fi
for name in lean lake; do
    pin=$(jq -er --arg key "${name}Sha256" '.lean[$key]' "$lock")
    printf '%s  %s\n' "$pin" "$sources/$release/bin/$name" | sha256sum --check
done

export TON_FIFT_BIN="$sources/build/crypto/fift"
export TON_FIFT_LIB="$sources/ton/crypto/fift/lib"
if [[ ! -x "$TON_FIFT_BIN" ]]; then
    git -C "$sources/ton" submodule update --init --depth 1 --jobs 3
    git -C "$sources/ton/third-party/ngtcp2" submodule update --init --depth 1 --jobs 3
    cmake -S "$sources/ton" -B "$sources/build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DTON_ARCH=x86-64
    cmake --build "$sources/build" --target fift -j3
fi
test -x "$TON_FIFT_BIN"
test -d "$TON_FIFT_LIB"
sha256sum "$TON_FIFT_BIN"

export PATH="$sources/$release/bin:$PATH"
cd "$sources/tvm-lean"
lake build TvmLeanModel TvmLeanSemantics TvmLeanValidation tvm-lean-tests
lake exe tvm-lean-tests -- --filter ADD --unit-only
lake exe tvm-lean-tests -- --filter ADD --oracle-only
