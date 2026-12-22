#!/usr/bin/env bash
# Test the public pipe entry point against isolated release metadata and real tar files
set -euo pipefail
installer=$(realpath "$(dirname "$0")/../../../../docs/install")
# shellcheck source=docs/install
source "$installer"
if (($# == 2)); then
    verify_pair "$1" "$2"
    exit
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
export fixture_tree="${installer%/docs/install}"
export work RATTLE_PREFIX="$work/user install"
unset RATTLE_TAG GH_TOKEN
mkdir bin tool tool/src
printf '%040d\n' 1 > REVISION
cp REVISION tool/
printf '#!/bin/sh\necho installed\n' > rattle
cp rattle tool/src/cli.ts
chmod +x rattle tool/src/cli.ts
tar -czf "$compiler" REVISION rattle
tar -czf "$driver" -C tool .
sha256sum "$compiler" > SHA256SUMS
sha256sum "$driver" > SHA256SUMS.tolk
jq -n --arg rev "$(cat REVISION)" --arg c "$(cut -d' ' -f1 SHA256SUMS)" \
    --arg t "$(cut -d' ' -f1 SHA256SUMS.tolk)" '{
        revision:$rev,status:"pass",skipped:[],archives:{compiler:$c,tool:$t},
        tests:([range(1;21)|{key:("T"+(if . < 10 then "0" else "" end)+tostring),value:{status:"pass"}}]|from_entries)
    }' > "$report"
jq -n --args '{draft:false,tag_name:"1.0.0-alpha.2",assets:[$ARGS.positional[]|{state:"uploaded",name:.}]}' \
    "$compiler" SHA256SUMS "$driver" SHA256SUMS.tolk "$report" > release
cat > bin/curl <<'SH'
#!/usr/bin/env bash
set -eu
while [[ $1 != https:* ]]; do shift; done
case "$1" in
    */releases/latest) cp release "$3" ;;
    */releases/tags/*) jq --arg tag "${1##*/}" '.tag_name=$tag' release > "$3" ;;
    */releases/download/*) cp "${1##*/}" "$3" ;;
    *) exit 1 ;;
esac
SH
cat > bin/git <<'SH'
#!/usr/bin/env bash
set -eu
if [[ $1 == init ]]; then
    mkdir -p "$3/rattle/tests"
    ln -s "$fixture_tree/tools" "$3/tools"
    ln -s "$fixture_tree/spec" "$3/spec"
    ln -s "$fixture_tree/rattle/tests/first_programs" "$3/rattle/tests/first_programs"
elif [[ $3 == rev-parse ]]; then cat REVISION
fi
SH
cat > bin/gh <<'SH'
#!/usr/bin/env bash
set -eu
if [[ $1 == api ]]; then
    test "$*" = 'api --hostname github.com repos/ever-guild/rattle/releases/tags/1.0.0-alpha.2'
    test "$GH_TOKEN" = test-token
    touch authenticated
    cat release
    exit
fi
test "$1 $2" = 'attestation verify'
asset=${3##*/}
shift 3
test "$*" = "-R ever-guild/rattle --signer-workflow ever-guild/rattle/.github/workflows/release.yml --source-digest $(cat REVISION) --source-ref refs/heads/main --deny-self-hosted-runners"
echo "$asset" >> signatures
test "$asset" != "${REJECT:-}"
SH
cat > bin/tar <<'SH'
#!/usr/bin/env bash
set -eu
touch accessed
exec /usr/bin/tar "$@"
SH
chmod +x bin/*
export PATH="$work/bin:$PATH"

reject() {
    if bash -s -- "$@" < "$installer" > log 2>&1; then
        echo 'Unexpected installation' >&2
        exit 1
    fi
}
reject --tag ../main
cp release original
jq '.draft=true' original > release
reject
for i in {0..4}; do
    jq "del(.assets[$i])" original > release
    reject
done
cp original release
REJECT=$report reject
test ! -e accessed
cmp signatures <(jq -r '.assets[].name' release)
test ! -e "$RATTLE_PREFIX/bin/rattle"
cp "$report" valid
for filter in 'del(.tests.T20)' '.archives.tool="wrong"' '.skipped=["T20"]' '.tests.T12.status="fail"'; do
    jq "$filter" valid > "$report"
    reject
done
cp valid "$report"
if (verify_pair . wrong) 2>/dev/null; then exit 1; fi
cp SHA256SUMS.tolk pristine
echo extra >> SHA256SUMS.tolk
reject
cp pristine SHA256SUMS.tolk
touch "$RATTLE_PREFIX/bin/rattle"
reject
unlink "$RATTLE_PREFIX/bin/rattle"
source "$(dirname "$installer")/../tools/wasm/tests/installer.sh"
for tag in latest latest 1.0.0-beta.0 1.0.0; do
    if [[ $tag == latest ]]; then
        bash < "$installer"
        tag=1.0.0-alpha.2
    else
        bash -s -- --tag "$tag" < "$installer"
    fi
    test "$(readlink "$RATTLE_PREFIX/share/rattle/current")" = "$tag"
    test "$("$RATTLE_PREFIX/bin/rattle")" = installed
    test "$("$RATTLE_PREFIX/bin/rattle-tolk")" = installed
done
GITHUB_ACTIONS=true GH_TOKEN=test-token bash -s -- --tag 1.0.0-alpha.2 < "$installer"
test -e authenticated
bash -s -- --tag 1.0.0 < "$installer"
echo altered >> "$driver"
reject
test "$(readlink "$RATTLE_PREFIX/share/rattle/current")" = 1.0.0
echo 'Installer checks passed'
