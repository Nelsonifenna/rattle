#!/usr/bin/env bash
# Keep the specification fixed when changing the minimum output rule
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
source_tree=$(realpath "${RATTLE_SOURCE:?Set RATTLE_SOURCE to the matching release source directory}")
work=$(mktemp -d /tmp/rattle-moon-rule.XXXXXXXX)
echo "Rule evidence $work" >&2
cd "$work"
cp "$root/fixtures/MODULE.bazel" "$source_tree/rattle/MODULE.bazel.lock" .
cp -R "$root/research/moon/rule" .
ln -s "$source_tree" .rattle
export ANTT_CACHE_DIR="$work/antt-cache"

build_rule() {
    bazel --batch --ignore_all_rc_files build --define checked=off --jobs=1 //rule:rule
}

build_rule >original.log 2>&1
test -s bazel-bin/rule/rule.theorem
test -s bazel-bin/rule/rule.typing
cp rule/src/lib.rt original.rt
sed -i 's/paid >= minimum/paid > minimum/' rule/src/lib.rt
status=0
build_rule >control.log 2>&1 || status=$?
cp original.rt rule/src/lib.rt
test "$status" = 1
grep -q 'accepts.*has goals' control.log
grep -q 'goal returns' control.log
build_rule >restored.log 2>&1
printf '{"property":"accepts","inputs":["paid: u64","minimum: u64"],"assumptions":["quote supplied separately"],"source":"%s","spec":"%s","theorem":"%s","typing":"%s","control":"rejected","modelProof":"unproved"}\n' \
    "$(sha256sum original.rt | cut -d' ' -f1)" "$(sha256sum rule/specs/Lib.antt | cut -d' ' -f1)" \
    "$(sha256sum bazel-bin/rule/rule.theorem | cut -d' ' -f1)" "$(sha256sum bazel-bin/rule/rule.typing | cut -d' ' -f1)"
