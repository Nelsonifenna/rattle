#!/usr/bin/env bash
# A comparison error must stop the job before either toolchain is selected
set -euo pipefail

compiler_matches() {
    local status=0
    git diff --quiet "$1" HEAD -- antt rattle x86-model || status=$?
    case $status in
        0) echo true ;;
        1) echo false ;;
        *) return "$status" ;;
    esac
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
    revision=669308c93895f194ade562d7de490e4549706eea
    matching=$(compiler_matches "$revision")
    prefix="$RUNNER_TEMP/rattle-reference"
    bash docs/install --tag 1.0.0-alpha.1 --prefix "$prefix"
    src="$prefix/share/rattle/1.0.0-alpha.1/source"
    test "$(git -C "$src" rev-parse HEAD)" = "$revision"
    echo "f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0  $src/rattle/build/rattle" | sha256sum --check
    echo "RATTLE_SOURCE=$src" >> "$GITHUB_ENV"
    echo "matching=$matching" >> "$GITHUB_OUTPUT"
fi
