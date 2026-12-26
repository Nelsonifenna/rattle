#!/usr/bin/env bash
# Package the same stage used by the installed checks
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
stage=$(realpath "$1")
source "$here/stage.sh"
check_notices "$stage/notices"
mkdir -p "$2"
out=$(realpath "$2")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/stage" "$work/notices/rattle"
cp "$here"/{cli,driver,inspect,host,wasi}.mjs "$here/index.html" "$work/"
cp -R "$here/bin" "$work/"
# Include only the source and manifests needed to run each example.
mkdir -p "$work/examples/"{echo,counter}
cp "$here"/tests/counter/{main.rt,expected.txt} "$work/examples/counter/"
cp "$here"/tests/echo/{main.rt,ffi.json,ffi.mjs} "$work/examples/echo/"
(
    cd "$here/examples"
    cp --parents tickets/main.rt order/main.rt {seconds,sequence,credit}/{main.rt,ffi.json,main.mjs} credit/{main.cpp,main.swift} \
        credit/go/{go.mod,go.sum,main.go} credit/rust/{Cargo.toml,Cargo.lock,credit.h,src/lib.rs,src/main.rs} \
        "$work/examples/"
)
repo=$(realpath "$here/../..")
mkdir -p "$work/proofs" "$work/support/antt/target/debug"
cp "$here"/proofs/{certificate,entry,deposit,address,pure,libraries,echo,artifact,project,counter,finite,heap,image,routes}.mjs "$work/proofs/"
cp "$repo/antt/target/debug/antt" "$work/support/antt/target/debug/"
cp "$repo/antt/LICENSE" "$work/notices/AnTT"
(
    cd "$repo"
    cp --parents antt/third_party/*/LICENSE* rattle/third_party/{lean4,minirust,rust}/LICENSE* "$work/notices/"
    while IFS= read -r -d "" file; do
        case $(realpath "$file") in
            "$repo/antt/third_party/"*.antt|"$repo/rattle/third_party/"*.antt) ;;
            *) exit 1 ;;
        esac
        cp -L --parents "$file" "$work/support/"
    done < <(find antt/lib rattle/logic/semantics -type l -name "*.antt" -print0)
    find antt/lib rattle/logic/semantics tools/wasm/proofs -type f \
        \( -name '*.antt' -o -name antt-project.json -o -name contracts.json -o -name credit.mir.txt -o -name LICENSE -o -name NOTICE \) \
        -exec cp --parents '{}' "$work/support/" \;
)
# The source tree mounts AnTT through a symlink. Keep the archive link free.
semantics="$work/support/rattle/logic/semantics"
sed -i 's@"../../../antt/lib@"../../../../antt/lib@g' "$semantics"/*/antt-project.json
sed -i 's@"../../../../antt/lib@"../../../../../antt/lib@g' "$semantics"/{machine,language}/tests/antt-project.json
cp "$here"/vendor/{LICENSE,NOTICE} "$work/notices/"
cp -R "$stage/notices" "$work/notices/rattle/notices"
cp "$stage/REVISION" "$work/"
node --version > "$work/NODE_VERSION"
(cd "$stage" && sha256sum --check --quiet SHA256SUMS)
cp "$stage"/{compiler,generator,REVISION,SHA256SUMS,host.mjs} "$stage"/{core,os,access,global,alloc,heap,std}.{rtm,interface,codegen-interface,object} "$work/stage/"
cmp "$work/host.mjs" "$work/stage/host.mjs"
cd "$out"
asset=rattle-wasm-linux-x86_64.tar.gz
tar --sort=name --mtime=@0 --owner=0 --group=0 -czf "$asset" -C "$work" REVISION NODE_VERSION bin examples stage notices proofs support cli.mjs driver.mjs inspect.mjs host.mjs wasi.mjs index.html
sha256sum "$asset" > SHA256SUMS.wasm
