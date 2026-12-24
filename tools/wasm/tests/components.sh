#!/usr/bin/env bash
# Run the prebuilt driver outside its checkout
set -euo pipefail

tests=$(cd "$(dirname "$0")" && pwd)
cli=$(realpath -e "${1:?Pass the path to rattle-wasm}")
adapter=$(realpath -e "${2:?Pass the Wasmtime Preview 1 command adapter}")
wit=$(realpath -e "${3:?Pass the WASI 0.3 CLI WIT directory}")
export PATH="${cli%/*}:$PATH"
unset RATTLE_WASM_STAGE RATTLE_HOST_HOME
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"

adapt() {
    "$cli" build --wasi > build.json
    wasm-tools validate .rattle-wasm/program.wasi.wasm
    wasm-tools component new .rattle-wasm/program.wasi.wasm \
        --adapt "wasi_snapshot_preview1=$adapter" -o component.wasm
    wasm-tools validate component.wasm
    wasm-tools component wit component.wasm > component.wit
    grep -Fq 'export wasi:cli/run@0.2.12;' component.wit
}

mkdir counter
(
    cd counter
    cp "$tests/counter/main.rt" .
    adapt
    for target in .rattle-wasm/program.wasi.wasm component.wasm; do
        wasmtime run "$target" > actual
        cmp "$tests/counter/expected.txt" actual
    done
    echo 'WASI 0.1 and 0.2 wrote the same three Counter results'
)

mkdir -p files/input
(
    cd files
    cp "$tests"/wasi/{main.rt,wasi.json} .
    printf hello > input/note.txt
    adapt
    for target in .rattle-wasm/program.wasi.wasm component.wasm; do
        wasmtime run "$target" foo bar > actual
        printf 'args 3\nenvironment 0\npreopen false\n' | cmp - actual
        wasmtime run --dir "$PWD/input::/input" --env TEST=yes "$target" foo bar > actual
        printf 'args 3\nenvironment 1\npreopen true\nread 5 bytes\n' | cmp - actual
    done
    echo 'WASI 0.1 and 0.2 read note.txt only with a preopen'
)

mkdir 'key value'
cd 'key value'
cp "$tests"/../examples/pairs/{main.rt,ffi.json,command.wat,build.sh} .
bash build.sh > build.log
component=.rattle-wasm/command.wasm
tail -1 build.log | jq -e \
    '.scope == "pure-u32" and .exports == ["unpaired"] and .proof == "unchecked"' > /dev/null
wasm-tools component targets "$wit" --world command "$component"
wasm-tools component wit "$component" > command.wit
grep -E '^  (import|export) ' command.wit > interfaces
printf '  import wasi:cli/environment@0.3.0;\n  export wasi:cli/run@0.3.0;\n' | cmp - interfaces
grep -Fq 'get-arguments: func() -> list<string>;' command.wit
grep -Fq 'run: async func() -> result;' command.wit

# A valid component with another interface cannot satisfy the 0.3 world.
wasm-tools print "$component" | sed 's|wasi:cli/run@0\.3\.0|wasi:cli/run@0.2.12|' > changed.wat
wasm-tools validate changed.wat
if wasm-tools component targets "$wit" --world command changed.wat 2> error; then
    echo 'Accepted a different command interface' >&2
    exit 1
fi
grep -Fq "missing export named \`wasi:cli/run@0.3.0\`" error

check_pairs() {
    local expected=$1 status=0
    shift
    wasmtime run "$component" "$@" > stdout 2> stderr || status=$?
    test "$status" -eq "$expected"
    test ! -s stdout
    test ! -s stderr
}
check_pairs 0
check_pairs 1 port
check_pairs 0 port 8080
check_pairs 1 port 8080 host
check_pairs 0 port 8080 host 'local demo'
check_pairs 0 name 'Rattle ✓' value ''
echo 'WASI 0.3 accepted complete pairs and rejected missing values'
