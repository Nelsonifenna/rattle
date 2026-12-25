#!/usr/bin/env bash
# A12 runs identical sources with distinct SDK roots, local states and journals.
set -euo pipefail
umask 077
test "$#" = 3 || { echo "Usage: $0 SDK_074 SDK_075 NEW_DIRECTORY" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
old=$(realpath -e "$1")
new=$(realpath -e "$2")
test "$old" != "$new"
for path in Cargo.toml avm-contract.toml src/lib.rs; do
  cmp "$old/examples/contract-a-v1/$path" "$new/examples/contract-a-v1/$path"
done
mkdir -- "$3"
out=$(realpath "$3")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
for version in 0.7.4 0.7.5; do
  sdk=$old
  if [[ $version == 0.7.5 ]]; then sdk=$new; fi
  dir="$out/$version"
  WC_STAND_COPY="$work/$version.state" WC_AVM_BUNDLE="$version" SDK_SOURCE="$sdk" "$here/avm-stand.sh" "$dir"
  jq -e --arg v "$version" '.bundle_version==$v' "$dir/BUILD-MANIFEST.json" >/dev/null
  jq -e --slurpfile final "$dir/inspect.json" '.registry_root==$final[0].registry_root and .account_state_root==$final[0].account_state_root and .cumulative_fee_shells==$final[0].cumulative_fee_shells' "$dir/replay.json" >/dev/null
done
test "$(jq -er .state_path "$out/0.7.4/init.json")" != "$(jq -er .state_path "$out/0.7.5/init.json")"
test "$(jq -er .config_hash "$out/0.7.4/inspect.json")" != "$(jq -er .config_hash "$out/0.7.5/inspect.json")"
# Inspect and replay must both refuse the other SDK's journal.
for from in 0.7.4 0.7.5; do
  to=0.7.5
  sdk=$new
  if [[ $from == 0.7.5 ]]; then to=0.7.4; sdk=$old; fi
  for operation in inspect replay; do
    log="$out/$from-to-$to-$operation"
    cp "$work/$from.state" "$work/trial.state"
    rc=0
    "$sdk/bin/avm-local-stand" "$operation" --state "$work/trial.state" \
      --wasmtime-profile "$out/$to/wasmtime-release-profile.v1" >"$log.json" 2>"$log.stderr" || rc=$?
    printf '%s\n' "$rc" >"$log.exit"
    test "$rc" = 2
    jq -e '.status == "error" and (.error | contains("config hash") and contains("differs from active"))' "$log.json" >/dev/null
    cmp "$work/$from.state" "$work/trial.state"
  done
done
if cmp -s "$out/0.7.4/wasmtime-release-profile.v1" "$out/0.7.5/wasmtime-release-profile.v1"; then
  echo "Expected distinct runtime profiles" >&2
  exit 1
fi
echo "Replayed two independent stand journals"
