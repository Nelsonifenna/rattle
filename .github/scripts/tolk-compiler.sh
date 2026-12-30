#!/usr/bin/env bash
# A comparison error must stop the job before either toolchain is selected
set -euo pipefail

ci_manifest=$(realpath "$(dirname "${BASH_SOURCE[0]}")/../../tools/ci/Cargo.toml")
compiler_matches() {
    cargo run -q --locked --offline --manifest-path "$ci_manifest" --bin rattle-native-ci -- compiler "$@"
}

compiler_inputs() {
    cargo run -q --locked --offline --manifest-path "$ci_manifest" --bin rattle-native-ci -- compiler-inputs
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
    if [[ ${1:-} == --inputs ]]; then
        compiler_inputs
        exit
    fi
    revision=$(cargo run -q --locked --offline --manifest-path "$ci_manifest" --bin rattle-native-ci -- compiler-reference)
    matching=$(compiler_matches "$revision")
    if [[ ${1:-} == --bootstrap-only && $matching == true ]]; then
        echo "matching=true" >> "$GITHUB_OUTPUT"
        exit 0
    fi
    prefix="$RUNNER_TEMP/rattle-reference"
    bash docs/install --tag 1.0.0-alpha.1 --prefix "$prefix"
    src="$prefix/share/rattle/1.0.0-alpha.1/source"
    test "$(git -C "$src" rev-parse HEAD)" = "$revision"
    echo "f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0  $src/rattle/build/rattle" | sha256sum --check
    echo "RATTLE_SOURCE=$src" >> "$GITHUB_ENV"
    echo "matching=$matching" >> "$GITHUB_OUTPUT"
fi
