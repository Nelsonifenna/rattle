#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
rev=a5c84c96fff6722989846b0dcffe656132887cf6
archive=rattle-linux-x86_64.tar.gz
sha=c55c445ee580b55338c522e347ae7a381e5dfd47c84de68c897e65f52ab7f265
work=$(mktemp -d /tmp/rattle-tolk-guard.XXXXXXXX)
printf 'Guard workspace %s\n' "$work"
cp -R "$root"/fixtures/{guard,MODULE.bazel,.bazelversion} "$work/"
mkdir "$work/.rattle"
git -C "$root/../.." archive "$rev" | tar -xf - -C "$work/.rattle"
if [[ -n ${RATTLE_ARCHIVE:-} ]]; then
  cp "$RATTLE_ARCHIVE" "$work/$archive"
else
  curl -fsSL "https://github.com/ever-guild/rattle/releases/download/1.0.0-alpha.0/$archive" -o "$work/$archive"
fi
cd "$work"
echo "$sha  $archive" | sha256sum --check
mkdir -p .rattle/rattle/build
tar -xzf "$archive" -C .rattle/rattle/build
test "$(cat .rattle/rattle/build/REVISION)" = "$rev"
test "$(bazel --version)" = "bazel $(cat .bazelversion)"
cp .rattle/rattle/MODULE.bazel.lock .
export ANTT_CACHE_DIR="$work/antt-cache"

guard_bazel() {
  bazel --batch --ignore_all_rc_files --output_base="$work/bazel-cache" "$@"
}

build_guard() {
  guard_bazel build --define checked=off --jobs=1 //guard:guard
}

build_guard
test -s bazel-bin/guard/guard.theorem
test -s bazel-bin/guard/guard.typing
cp guard/src/lib.rt original.rt
sed -i 's/{ 1 } else { 0 }/{ 0 } else { 1 }/' guard/src/lib.rt
rc=0
build_guard >mutant.log 2>&1 || rc=$?
cp original.rt guard/src/lib.rt
if [[ $rc != 1 ]] || ! grep -Fq 'fresh-ensures-as-written' mutant.log || ! grep -Fq 'RattleTheorem' mutant.log; then
  cat mutant.log >&2
  exit 1
fi
build_guard
test -s bazel-bin/guard/guard.theorem
test -s bazel-bin/guard/guard.typing
guard_bazel clean --expunge
cd "$root"
rm -rf -- "$work"
echo 'PASS guard accepted, rejected at fresh-ensures-as-written and accepted after restoration'
