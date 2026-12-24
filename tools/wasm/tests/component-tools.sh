#!/usr/bin/env bash
# Fetch the Linux x86-64 tools for the component tests
set -euo pipefail

dest=${1:?Pass a new directory for the component tools}
mkdir -m 700 "$dest"
cd "$dest"
fetch() {
    local url=$1 digest=$2 file=${1##*/}
    curl --proto '=https' --proto-redir '=https' --retry 3 -fsSL "$url" -o "$file"
    printf '%s  %s\n' "$digest" "$file" | sha256sum --check
}

runtime=https://github.com/bytecodealliance/wasmtime/releases/download/v52.0.1
tools=https://github.com/bytecodealliance/wasm-tools/releases/download/v1.264.0
interfaces=https://github.com/WebAssembly/WASI/releases/download/v0.3.0
fetch "$runtime/wasmtime-v52.0.1-x86_64-linux.tar.xz" \
    d9ba28a44c5eef07c6ca9290264433087895a601aef48ba7ea37d92922fdca9b
fetch "$tools/wasm-tools-1.264.0-x86_64-linux.tar.gz" \
    cd8f0476b2cf39b5ea938b1617cfd26b288323049ba623db111b49da718fd4a1
fetch "$runtime/wasi_snapshot_preview1.command.wasm" \
    e4ce74157b24d8cfee1c110bf43fa4b036c61483796f7fe6311d42bd818128a6
fetch "$interfaces/wasi-wit-0.3.0.tar.gz" \
    596182ecd79311c8d010389b78b0253d54bee596254002df504ea5cf0124b894

tar -xJf wasmtime-v52.0.1-x86_64-linux.tar.xz --strip-components=1 wasmtime-v52.0.1-x86_64-linux/wasmtime
tar -xzf wasm-tools-1.264.0-x86_64-linux.tar.gz --strip-components=1 wasm-tools-1.264.0-x86_64-linux/wasm-tools
tar -xzf wasi-wit-0.3.0.tar.gz --strip-components=1 wasi-wit-0.3.0/cli
./wasmtime --version
./wasm-tools --version
