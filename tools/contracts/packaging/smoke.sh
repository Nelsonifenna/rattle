#!/usr/bin/env bash
# Exercise installed files with no package manager or host adapter on PATH.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
source_dir=$(dirname "$here")
old=${1:-"$source_dir"}
old=$(realpath -e "$old")
profile=${WC_PROFILE:-debug}
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
bundle() { python3 "$here/bundle.py" "$@"; }
expect_exit() {
  local expected=$1 actual=0
  shift
  "$@" > result.json || actual=$?
  test "$actual" -eq "$expected"
}
driver() { env -i PATH=/nonexistent HOME="$work" ./install/current/bin/rattle-contract "$@"; }

first=$(bundle pack "$old" v1 fixture-1 --legacy --profile "${WC_PREVIOUS_PROFILE:-debug}")
bundle install install v1 "$first"
driver init --target near-wasm-v1 --reference --out project >/dev/null
driver lock --project project --update >/dev/null
jq '.steps[0].free="5"' install/current/templates/common/observations.json > wrong.json
expect_exit 4 driver compare --project project --evidence wrong.json --bundle run
index=$(jq -er .indexSha256 result.json)
difference=$(jq -ce .firstMismatch result.json)
test "$difference" != null
replay() {
  expect_exit 4 driver replay --bundle run --index-sha256 "$index"
  test "$(jq -ce .firstMismatch result.json)" = "$difference"
}
replay
mv install/current/bin/wc-oracle saved
expect_exit 5 driver replay --bundle run --index-sha256 "$index"
jq -e '.error.code=="REPLAY_TOOL_MISSING"' result.json >/dev/null
mv saved install/current/bin/wc-oracle

second=$(bundle pack "$source_dir" v2 fixture-2 --profile "$profile")
mv v2/model/specs/Lib.antt saved
expect_exit 2 bundle install install v2 "$second"
mv saved v2/model/specs/Lib.antt
mv v2/templates/acki-worker/src/lib.rs saved
expect_exit 2 bundle install install v2 "$second"
mv saved v2/templates/acki-worker/src/lib.rs
mv v2/adapters/near/tests/fork.rs saved
expect_exit 2 bundle install install v2 "$second"
mv saved v2/adapters/near/tests/fork.rs
mv v2/schemas/wc.json saved
expect_exit 2 bundle install install v2 "$second"
mv saved v2/schemas/wc.json
for part in adapters/acki/build-history.sh adapters/acki/history.rs schemas/avm-history.json schemas/avm-settlement.json; do
  mv "v2/$part" saved
  expect_exit 2 bundle install install v2 "$second"
  mv saved "v2/$part"
done
touch v2/extra
expect_exit 2 bundle install install v2 "$second"
mv v2/extra extra
expect_exit 2 bundle install install v2 "$(printf '%064d' 0)"
test "$(readlink install/current)" = versions/fixture-1
bundle install install v2 "$second"
test -x install/current/adapters/acki/build-history.sh
driver history --help > history-help.txt
grep -q 'require-settlement' history-help.txt
grep -q 'expect-payments' history-help.txt
driver settlement --help > settlement-help.txt
grep -q 'sdk-run' settlement-help.txt
grep -q 'router-run' settlement-help.txt
expect_exit 5 driver audit avm-settlement --evidence run --index-sha256 "$index"
grep -q 'expect-callback' history-help.txt
grep -q 'event-source' history-help.txt
grep -q 'require-event-link' history-help.txt
expect_exit 2 driver history --target near-wasm-v1 --snapshot run --index-sha256 "$index" --out attempt
test ! -e attempt
expect_exit 5 driver audit avm-history --evidence run --index-sha256 "$index"
printf '\x00asm\x01\x00\x00\x00' > empty.wasm
expect_exit 4 driver audit metered-price --evidence empty.wasm
jq -e '.error.code == "METERED_PRICE_MISMATCH" and .implementationEquivalence == "not-proved"' result.json >/dev/null
fee="$source_dir/tests/fixtures/avm/router-fee.json"
expect_exit 0 driver audit resources --evidence "$fee"
jq -e '.findings | .route == "local-router-rules" and .charged == "1" and .unusedShells == "7"
  and .resource_execution == "not-established"' result.json >/dev/null
jq '.routing.receiver.thread = .routing.sender.thread | .local_free = true | .charged = "0" | .receiver = "8"' "$fee" > forged.json
expect_exit 4 driver audit resources --evidence forged.json
jq -e '.error.code == "RESOURCE_CONTRADICTION"' result.json >/dev/null
rent="$source_dir/tests/fixtures/avm/frozen-rent.json"
expect_exit 0 driver audit resources --evidence "$rent"
jq -e '.findings | .rejectionFee == "3" and .receiverFuel == "0" and .returned == "0"
  and .senderRent == "127" and .externalFee == "1000" and .deliveryFee == "1" and .callbackFee == "0"
  and .expectedStatus == 12 and .callbackStatus == null and .resource_execution == "not-established"' result.json >/dev/null
jq '.receiver.after = "3" | .receiver.charged = "0"' "$rent" > credited.json
expect_exit 4 driver audit resources --evidence credited.json
jq '.sender.after = "1865450" | .sender.charged = "1127"' "$rent" > refund.json
expect_exit 4 driver audit resources --evidence refund.json
jq 'del(.guest)' "$rent" > missing.json
expect_exit 5 driver audit resources --evidence missing.json
driver init --target acki-avm-v2 --out next >/dev/null
cmp next/contracts/worker/src/lib.rs install/current/templates/acki-worker/src/lib.rs
cmp next/contracts/worker/avm-contract.toml install/current/templates/acki-worker/avm-contract.toml
expect_exit 3 driver check --project next
driver lock --project next --update >/dev/null
driver compare --project next --evidence install/current/templates/common/observations.json --bundle current-run > current.json
driver replay --bundle current-run --index-sha256 "$(jq -er .indexSha256 current.json)" > replayed.json
jq -e '.traceCheck == "matched" and .coverage == "partial" and .modelProof == "unproved"' replayed.json >/dev/null
expect_exit 2 bundle rollback install fixture-1 "$second"
test "$(readlink install/current)" = versions/fixture-2
bundle rollback install fixture-1 "$first"
replay
echo "Installed tools preserved the first mismatch across rollback"
