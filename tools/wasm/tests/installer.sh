# Extend the isolated Tolk installer fixture with a candidate and a rollback
mkdir -p wasm/bin
cp REVISION wasm/
cp rattle wasm/bin/rattle-wasm
tar -czf "$wasm" -C wasm REVISION bin
sha256sum "$wasm" > "$wasm_sums"
jq --arg w "$(cut -d' ' -f1 "$wasm_sums")" '
    .archives.wasm=$w | .proof="unchecked" |
    .cases=([range(41)|{name:tostring,status:"pass",suite:(if .<26 then "reference" elif .<39 then "diagnostic" else "counter" end)}])
' valid > "$wasm_report"
jq --args '.assets += [$ARGS.positional[]|{state:"uploaded",name:.}]' < original "$wasm" "$wasm_sums" "$wasm_report" > release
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
test "$("$RATTLE_PREFIX/bin/rattle-wasm")" = installed
bash -s -- --tag 1.0.0-alpha.2 < "$installer"
test ! -L "$RATTLE_PREFIX/bin/rattle-wasm"
test "$("$RATTLE_PREFIX/bin/rattle-tolk")" = installed
test "$("$RATTLE_PREFIX/bin/rattle")" = installed
