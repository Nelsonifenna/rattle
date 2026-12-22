#!/usr/bin/env bash
# Keep the pilot independent of the model and its comparison code
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
spec="$root/../../spec/tolk.spec.md"
work=$(mktemp -d "${TMPDIR:-/tmp}/rattle tolk.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
cd "$work"
mapfile -t blocks < <(awk -F'`' '/^#### `.*`$/ {print $2}' "$spec")
test "${#blocks[@]}" = 11
for name in "${blocks[@]}"; do
    case "$name" in
        inspect.cjs) continue ;;
        pilot/*) file="$root/examples/pair/${name#pilot/}" ;;
        *) file="$root/fixtures/$name" ;;
    esac
    awk -v name="$name" '
        $0 == "#### `" name "`" { start=NR+3 }
        start && NR>=start && /^```$/ {exit}
        start && NR>=start {print}
    ' "$spec" | cmp - "$file"
done
for file in consecutive.tolk counter.schema.json; do
    awk 'NR==FNR {wanted=wanted $0 ORS; next} {doc=doc $0 ORS} END {exit !index(doc,wanted)}' "$root/fixtures/$file" "$spec"
done
lock="$root/fixtures/baseline.json"
while read -r frame; do grep -Fq "$frame" "$spec"; done < <(jq -r '.frames[]' "$lock")
test "$(sha256sum < "$(command -v acton)" | cut -d' ' -f1)" = "$(jq -r .actonSha256 "$lock")"
[[ $(node --version) == v24.* ]]
acton new skeleton --template empty --name skeleton

run_suite() {
    local suite=$1 status=0 failures=0 cases=1
    local output="build/$suite"
    local names=('test single')
    if [[ $variant != single ]]; then
        names+=('test relay ok' 'test relay bounce')
        cases=3
    fi
    if [[ $suite == extended ]]; then
        names+=('test consecutive ids')
        cases=4
        if [[ $variant == mutant ]]; then failures=1; fi
    fi
    acton test --fuzz-seed 42 --reporter junit --junit-path "$output" \
        --save-test-trace "$output/traces" --no-studio-reporting || status=$?
    test "$status" = "$failures"
    local reports=("$output"/*.xml)
    test "${#reports[@]}" = 1
    local query="count(//testcase)=$cases and not(//error|//skipped) and count(//failure)=$failures"
    for name in "${names[@]}"; do query+=" and count(//testcase[@name='$name'])=1"; done
    if ((failures)); then
        query+=" and //testcase[@name='test consecutive ids']/failure[contains(., 'exit_code=402 aborted')]"
    fi
    test "$(xmllint --nonet --xpath "$query" "${reports[0]}")" = true
}

for variant in single pair mutant; do
    cp -R "$root/examples/${variant/mutant/pair}" "$variant"
    cp -R skeleton/.acton "$variant/"
    (
        cd "$variant"
        mkdir wrappers
        if [[ $variant == mutant ]]; then
            test "$(grep -Fo 's.last = a.q;' contracts/Counter.tolk | wc -l)" = 1
            sed -i 's/s\.last = a\.q;/s.last = a.q + 1;/' contracts/Counter.tolk
        fi
        acton build --clear-cache --out-dir build --output-abi build/abi --output-boc build/boc
        acton wrapper --all
        run_suite baseline
        node "$root/tests/inspect.cjs" "$PWD" "$variant"
        if [[ $variant != single ]]; then
            cat "$root/fixtures/consecutive.tolk" >> tests/flow.test.tolk
            run_suite extended
        fi
    )
done
cmp pair/build/abi/Counter.json mutant/build/abi/Counter.json
echo 'Both variants pass the three baseline tests with the same ABI'
echo 'Only the mutant rejects the first use of request 2 with exit 402'
