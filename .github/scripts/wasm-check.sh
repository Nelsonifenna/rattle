#!/usr/bin/env bash
# Run the same archive checks on pull requests and release candidates
set -euo pipefail
root=$PWD
work=$(realpath "$1")
check_notices() {
    diff -qr "$work/stage/notices" "$work/prefix/wasm/notices/rattle/notices"
}

check_vectors() {
    mkdir -p "$work/vector-access"
    bash tools/wasm/tests/vector-access.sh "$work/stage" "$work/vector-access"
}

check_linked() {
    # Each linked proof loads all seven MIR libraries. Run at most two at once.
    RATTLE_HOST_HOME="$work/prefix/wasm" node --test --test-concurrency=2 \
        tools/wasm/tests/{mir,statics,divergence,word-proof,counter-proof}.test.mjs
}

check_finite() {
    # Check writes before and after the first allocation, including a refused allocation.
    for example in tickets order; do
        cmp "tools/wasm/examples/$example/main.rt" "$work/prefix/wasm/examples/$example/main.rt"
    done
    env -u RATTLE_WASM_STAGE RATTLE_HOST_HOME="$work/prefix/wasm" node --test "$@" tools/wasm/tests/finite-proof.test.mjs
}

check_execution() {
    RATTLE_HOST_HOME="$work/prefix/wasm" node --test tools/wasm/tests/{entry,proof,address,host-step,casts}.test.mjs
}

check_counter() {
    # Keep the expensive linked runs separate from the comparison report.
    # Use the checker and all proof inputs from this archive.
    (
        unset RATTLE_WASM_STAGE
        export RATTLE_HOST_HOME="$work/prefix/wasm"
        node tools/wasm/tests/counter/refinement.mjs "$work/counter-proof"
        cd "$work/counter-proof"
        "$RATTLE_HOST_HOME/support/antt/target/debug/antt" check --no-cache -j 2 \
            --process-memory 12GiB --step-limit 1200000000 src
    )
}

# PR matrix suites always run. Only the combined build can reuse prior proof runs.
suite=${2:-all}
extended=${3:-run}
case "$suite" in
    stage)
        export RATTLE_WASM_STAGE="$work/prefix/wasm/stage"
        check_notices
        check_vectors
        exit ;;
    finite|orders)
        # Complementary filters keep new tests in the default partition.
        orders='^Keep the (order number when|diagnostic separate from stdout when)'
        if [[ $suite == orders ]]; then
            check_finite --test-name-pattern="$orders"
        else
            check_finite --test-skip-pattern="$orders"
        fi
        exit ;;
    linked|execution|counter)
        export RATTLE_WASM_STAGE="$work/prefix/wasm/stage"
        "check_$suite"
        exit ;;
    all|integration) ;;
    *) echo "Unknown WASM suite $suite" >&2; exit 2 ;;
esac

node --test tools/wasm/tests/stage.test.mjs .github/scripts/release.test.mjs
if [[ $suite == all ]]; then check_notices; fi
mkdir -p "$work/external project"
GOBIN="$work" go install github.com/tetratelabs/wazero/cmd/wazero@v1.9.0
# A valid certificate from another build cannot supply a missing theorem.
reject_translation() {
    local reason='No translation theorem for this profile' action
    cp "$work/entry.json" .rattle-wasm/certificate.json
    for action in verify prove; do
        if "$cli" "$action" 2> rejection; then
            echo "Unexpected success for $action in $PWD" >&2
            exit 1
        else
            test "$?" -eq 2
        fi
        if ! grep -Fq "$reason" rejection; then
            echo "Unexpected error from $action in $PWD" >&2
            cat rejection >&2
            exit 1
        fi
    done
    test ! -e .rattle-wasm/certificate.json
}

(
    cd "$work/external project"
    unset RATTLE_WASM_STAGE
    printf 'fn main() -> u8 { 20 + 22 }\n' > main.rt
    "$work/prefix/wasm/bin/rattle-wasm" build
    cli="$work/prefix/wasm/bin/rattle-wasm"
    RATTLE_WASM_CLI="$cli" node --test "$root/tools/wasm/tests/source.test.mjs"
    "$cli" prove
    "$cli" verify
    cp .rattle-wasm/certificate.json "$work/entry.json"
    for fault in lossy-cast overflow division-by-zero shift-out-of-range; do
        (
            mkdir "$fault"
            cd "$fault"
            if [[ "$fault" == lossy-cast ]]; then
                cp "$root/tools/wasm/tests/casts/loss.rt" main.rt
            else
                cp "$root/tools/wasm/tests/arithmetic/$fault.rt" main.rt
            fi
            "$cli" build
            if "$cli" run > actual 2> reason; then
                echo "Expected the guest to stop on $fault" >&2
                exit 1
            else
                test "$?" -eq 1
            fi
            printf 'before\n' | cmp - actual
            printf '%s\n' "$fault" | cmp - reason
            jq -e --arg fault "$fault" '.reason == $fault and .code == 1' .rattle-wasm/run.json
        )
    done
    mkdir profiles
    cd profiles
    cp "$root/tools/wasm/tests/counter/main.rt" .
    "$work/prefix/wasm/bin/rattle-wasm" build
    cmp main.rt "$work/prefix/wasm/examples/counter/main.rt"
    cmp "$root/tools/wasm/tests/counter/expected.txt" "$work/prefix/wasm/examples/counter/expected.txt"
    cp "$work/entry.json" .rattle-wasm/certificate.json
    if "$cli" verify --emit-antt early > rejection 2>&1; then
        echo 'Counter accepted an entry certificate' >&2
        exit 1
    else
        test "$?" -eq 2
    fi
    test ! -e early
    grep -Fq 'Certificate differs from fresh evidence' rejection
    "$work/prefix/wasm/bin/rattle-wasm" check-memory | jq -e '.guards == 811 and .loads == 487 and .stores == 163 and .otherIntegerMemoryOperations == 1968 and .proof == "unchecked"'
    "$work/prefix/wasm/bin/rattle-wasm" run > actual
    cmp actual "$root/tools/wasm/tests/counter/expected.txt"
    "$work/prefix/wasm/bin/rattle-wasm" build --wasi
    "$work/wazero" run .rattle-wasm/program.wasi.wasm > actual
    cmp actual "$root/tools/wasm/tests/counter/expected.txt"
    cp "$root"/tools/wasm/tests/wasi/{main.rt,wasi.json} .
    "$work/prefix/wasm/bin/rattle-wasm" build --wasi
    "$work/wazero" run .rattle-wasm/program.wasi.wasm foo bar > actual
    reject_translation
    printf 'args 3\nenvironment 0\npreopen false\n' | cmp - actual
    mkdir input
    printf hello > input/note.txt
    "$work/wazero" run -mount="$PWD/input:/input:ro" -env=TEST=yes .rattle-wasm/program.wasi.wasm foo bar > actual
    printf 'args 3\nenvironment 1\npreopen true\nread 5 bytes\n' | cmp - actual
    cp "$root"/tools/wasm/tests/ffi/{main.rt,ffi.json,ffi.mjs} .
    "$work/prefix/wasm/bin/rattle-wasm" build --ffi
    reject_translation
    "$work/prefix/wasm/bin/rattle-wasm" run --ffi > actual
    printf '42 7\n' | cmp - actual
    (
        mkdir nested
        cd nested
        cp "$root"/tools/wasm/tests/ffi-nested/{main.rt,ffi.json,ffi.mjs} .
        "$cli" build --ffi
        reject_translation
        code=0
        "$cli" run --ffi > actual || code=$?
        test "$code" -eq 42
        test ! -s actual
        jq -e '.code == 42 and .reason == "return" and .proof == "unchecked"' .rattle-wasm/run.json
    )
    (
        mkdir "$work/external project/echo"
        cd "$work/external project/echo"
        cp "$work"/prefix/wasm/examples/echo/{main.rt,ffi.json,ffi.mjs} .
        "$cli" build --ffi
        "$cli" run --ffi
        RATTLE_ECHO_PROJECT="$PWD" node --test "$root/tools/wasm/tests/echo.test.mjs"
        RATTLE_HOST_HOME="$work/prefix/wasm" node --test "$root/tools/wasm/tests/echo-proof.test.mjs"
    )
    (
        mkdir threads
        cd threads
        printf '#![dialect(Rust)]\n' > main.rt
        cat "$root/tools/wasm/vendor/diagnostic/threads/main.rs" >> main.rt
        "$cli" build --threads
        reject_translation
        "$cli" check-memory | jq -e '(.allocatorLocks | map(.body)) == [0, 1, 13, 14]
            and .initializer.body == 17 and .initializer.pages >= 130
            and (.initializer.writes | length) > 0 and .proof == "unchecked"'
    )
    cd "$work/external project"
    RATTLE_HOST_HOME="$work/prefix/wasm" node --test "$root"/tools/wasm/tests/{arithmetic,pure}.test.mjs
    mkdir credit
    cd credit
    cp "$work"/prefix/wasm/examples/credit/{main.rt,ffi.json} .
    "$cli" build --library
    "$cli" prove
    "$cli" verify
    # A weaker contract must fail even when there is no old certificate to compare.
    altered="$work/changed contract"
    cp -R "$work/prefix/wasm" "$altered"
    terms="$altered/support/tools/wasm/proofs/contracts.json"
    jq 'del(.credit.assumptions[-1])' "$terms" > "$terms.new"
    mv "$terms.new" "$terms"
    if "$altered/bin/rattle-wasm" prove 2> rejection; then
        echo 'Accepted credit without a host commit' >&2
        exit 1
    else
        test "$?" -eq 2
    fi
    grep -q 'TypeMismatch.*checked' rejection
    test ! -e .rattle-wasm/certificate.json
)
bash tools/wasm/tests/hosts.sh "$work/prefix/wasm/bin/rattle-wasm"
components="$work/component-tools"
bash tools/wasm/tests/component-tools.sh "$components"
PATH="$components:$PATH" bash tools/wasm/tests/components.sh "$work/prefix/wasm/bin/rattle-wasm" \
    "$components/wasi_snapshot_preview1.command.wasm" "$components/cli"
export RATTLE_WASM_STAGE="$work/prefix/wasm/stage"
RATTLE_HOST_HOME="$work/prefix/wasm" node --test tools/wasm/tests/{foreign,preview}.test.mjs
if [[ $suite == all ]]; then check_vectors; fi
node --test tools/wasm/tests/{counter/test,profile.test,threads.test,ffi.test,wasi.test,fma.test,library.test}.mjs
RATTLE_HOST_HOME="$work/prefix/wasm" node --test tools/wasm/tests/exports.test.mjs
(
    cd tools/wasm
    npm ci --ignore-scripts --no-audit --no-fund
    node_modules/.bin/playwright-core install --with-deps chromium firefox
    node tests/browser.mjs
)
(
    cd "$work/prefix/wasm/support/rattle/logic/semantics/machine/tests"
    "$work/prefix/wasm/support/antt/target/debug/antt" check --no-cache -j 2 src
)
for project in . shared model core output; do
    (cd "tools/wasm/proofs/$project" && "$root/antt/target/debug/antt" check --no-cache src)
done
node tools/wasm/proofs/check.mjs
if [[ $suite == all && $extended != reuse ]]; then check_linked; fi
if [[ $suite == all && $extended != reuse ]]; then check_finite; fi
RATTLE_HOST_HOME="$work/prefix/wasm" node tools/wasm/tests/mir-libraries.mjs
node tools/wasm/proofs/check-entry.mjs "$work/external project"
if [[ $suite == all && $extended != reuse ]]; then check_execution; fi
(cd "$work" && node "$root/tools/wasm/tests/acceptance.mjs")
(cd "$work" && node --test "$root/tools/wasm/tests/results.test.mjs")
PATH="$components:$PATH" node tools/wasm/tests/commands.mjs "$work/prefix/wasm/bin/rattle-wasm" \
    "$components/wasi_snapshot_preview1.command.wasm" "$work/wasm-summary.json"

if [[ $suite == all && $extended != reuse ]]; then check_counter; fi
