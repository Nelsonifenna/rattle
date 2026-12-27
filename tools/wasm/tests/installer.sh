# Extend the isolated Tolk installer fixture with a candidate and a rollback
mkdir -p wasm/bin wasm/stage
cp REVISION wasm/
echo v24.0.0 > wasm/NODE_VERSION
cp REVISION wasm/stage/
cp rattle wasm/bin/rattle-wasm
cp rattle wasm/stage/compiler
for file in driver.mjs inspect.mjs host.mjs index.html wasi.mjs; do
    printf '%s\n' "$file" > "wasm/$file"
done
cp wasm/host.mjs wasm/stage/
(
    cd wasm/stage
    printf generator > generator
    for file in {core,os,access,global,alloc,heap,std}.{rtm,interface,codegen-interface,object}; do
        printf '%s\n' "$file" > "$file"
    done
    sha256sum compiler generator host.mjs REVISION \
        {core,os,access,global,alloc,heap,std}.{rtm,interface,codegen-interface,object} > SHA256SUMS
)
tar -czf "$wasm" -C wasm REVISION NODE_VERSION bin stage driver.mjs inspect.mjs host.mjs index.html wasi.mjs
sha256sum "$wasm" > "$wasm_sums"
node "$fixture_tree/tools/wasm/tests/fixture.mjs" > "$wasm_report"
jq --args '.assets += [$ARGS.positional[]|{state:"uploaded",name:.}]' < original "$wasm" "$wasm_sums" "$wasm_report" > release
preview=1.0.0-alpha.3.preview.0
for tag in 1.0.0-alpha.3.preview.1 1.0.0-alpha.3-rc.0 1.0.0-alpha.2.preview.0 1.0.0-alpha.3.preview.00 1.0.0-alpha.3Xpreview.0; do
    reject --tag "$tag"
    grep -Fq 'Invalid release tag' log
done
cp release normal
jq --arg tag "$preview" '.tag_name=$tag' normal > release
: > signatures
REJECT=$wasm reject
grep -Fxq "$wasm" signatures
: > signatures
bash < "$installer"
cmp signatures <(jq -r '.assets[].name' release)
test "$(readlink "$RATTLE_PREFIX/share/rattle/current")" = "$preview"
test "$("$RATTLE_PREFIX/bin/rattle-wasm")" = installed
cp normal release
bash -s -- --tag "$preview" < "$installer"
test "$(readlink "$RATTLE_PREFIX/share/rattle/current")" = "$preview"

future=1.0.0-alpha.3
for file in "$wasm" "$wasm_sums" "$wasm_report"; do
    REJECT=$file reject --tag "$future"
done
cp "$wasm_report" good
for filter in '.revision="wrong"' '.proof="proved"' '.cases|=.[1:]' '.archives.wasm="wrong"' '.cases[0].status="fail"'; do
    jq "$filter" good > "$wasm_report"
    reject --tag "$future"
done
cp good "$wasm_report"
bash -s -- --tag "$future" < "$installer"
for filter in '.cases[0].name="unknown"' 'del(.cases[0].mir)' '.cases[0].node.reason="trap"' \
    '.cases[-1].firstDifference.request=3' 'del(.cases[0].interpreter)' 'del(.cases[0].node)' \
    'del(.cases[0].interpreter.stdout)' 'del(.cases[0].traps)' '.cases[1]=.cases[0]' \
    '.cases[0].node.stdout=.cases[2].node.stdout' '.cases[-1].native.code=1' \
    'del(.toolchain.generatorBinary)' '.toolchain.node="v24.99.0"' '.toolchain.compiler=.toolchain.host' '.limits.timeoutMs=1'; do
    jq "$filter" good > "$wasm_report"
    reject --tag "$future"
    grep -q 'Invalid case evidence' log
    test "$(readlink "$RATTLE_PREFIX/share/rattle/current")" = "$future"
done
cp good "$wasm_report"
bash -s -- --tag "$future" < "$installer"
test "$("$RATTLE_PREFIX/bin/rattle-wasm")" = installed
bash -s -- --tag 1.0.0-alpha.2 < "$installer"
test ! -L "$RATTLE_PREFIX/bin/rattle-wasm"
test "$("$RATTLE_PREFIX/bin/rattle-tolk")" = installed
test "$("$RATTLE_PREFIX/bin/rattle")" = installed
