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

wasi=.rattle-wasm/program.wasi.wasm
component=.rattle-wasm/program.component.wasm
interface=.rattle-wasm/program.component.wit
adapt() {
    "$cli" build --wasi --component "$adapter" > build.json
    cmp build.json <(jq -c . .rattle-wasm/build.json)
    jq -e '.proof == "unchecked" and (.wasmTools | startswith("wasm-tools "))' build.json > /dev/null
    printf '%s  %s\n' "$(jq -er .wasi build.json)" "$wasi" \
        "$(jq -er .component build.json)" "$component" \
        "$(jq -er .componentWit build.json)" "$interface" \
        "$(jq -er .componentAdapter build.json)" "$adapter" | sha256sum --check --quiet
    wasm-tools validate "$wasi"
    wasm-tools validate "$component"
    wasm-tools component wit "$component" | cmp - "$interface"
    grep -Fq 'export wasi:cli/run@0.2.12;' "$interface"
}

mkdir code
(
    cd code
    printf 'fn main() -> u8 { 20 + 22 }\n' > main.rt
    adapt
    first=0
    second=0
    wasmtime run "$wasi" > p1.out 2> p1.err || first=$?
    wasmtime run "$component" > p2.out 2> p2.err || second=$?
    test "$first" -eq 42
    test "$second" -eq 1
    test ! -s p1.err
    test ! -s p2.err
    test ! -s p1.out
    test ! -s p2.out
    node "$tests/component-pages.mjs" "$cli" "$component"
    cp "$wasi" before.wasm
    "$cli" build --wasi > plain.json
    cmp before.wasm "$wasi"
    test ! -e "$component"
    test ! -e "$interface"
    jq -e 'has("component") | not' plain.json > /dev/null
    echo 'Preview 1 returned 42 and the adapter reported failure'
)

mkdir collections
(
    cd collections
    printf '#![dialect(Rust)]\n' > main.rt
    cat "$tests/../vendor/diagnostic/collections/main.rs" >> main.rt
    adapt
    expected=$(awk -F '\t' '$2 == "collections" { print $4 }' "$tests/../../../spec/wasm/pilot.tsv")
    for target in "$wasi" "$component"; do
        wasmtime run "$target" > actual
        printf '%s  actual\n' "$expected" | sha256sum --check --quiet
    done
    echo 'The adapter and the collections example used separate pages'
)

mkdir counter
(
    cd counter
    cp "$tests/counter/main.rt" .
    adapt
    for target in "$wasi" "$component"; do
        wasmtime run "$target" > actual
        cmp "$tests/counter/expected.txt" actual
    done
    cp "$adapter" changed.wasm
    printf x >> changed.wasm
    if "$cli" build --wasi --component changed.wasm > output 2> error; then
        echo 'Accepted a different command adapter' >&2
        exit 1
    fi
    grep -Fq 'Expected the Wasmtime 52.0.1 command adapter' error
    test ! -e "$component"
    test ! -e "$interface"
    test ! -e .rattle-wasm/build.json
    echo 'WASI 0.1 and 0.2 wrote the same three Counter results'
)

mkdir -p files/input
(
    cd files
    cp "$tests"/wasi/{main.rt,wasi.json} .
    printf hello > input/note.txt
    adapt
    for target in "$wasi" "$component"; do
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
