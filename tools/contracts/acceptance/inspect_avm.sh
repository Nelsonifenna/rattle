#!/usr/bin/env bash
# Read the published probe once. Reuse its indexed blocks for the other selectors.
set -euo pipefail
umask 077
driver=${1:?expected rattle-contract path}
minters=${2:?expected Shellnet minter registry}
run=${3:?expected fresh result directory}
mkdir "$run"
plan=$(dirname "$0")/shellnet-boundaries.json
sender=$(jq -er .actors.sender.address "$plan")
inspect() { "$driver" inspect avm --system-minters "$minters" "$@"; }
audit() {
  local name=$1 expected=$2 status=0
  "$driver" audit avm-history --evidence "$run/$name" \
    --index-sha256 "$(jq -er .indexSha256 "$run/$name.json")" > "$run/$name.audit" || status=$?
  test "$status" = "$expected"
  jq -e --slurpfile saved "$run/$name.json" \
    '.operation == "audit" and del(.operation) == ($saved[0] | del(.operation))' "$run/$name.audit"
}
inspect --endpoint https://shellnet.ackinacki.org --account "$sender" \
  --from 1798445344 --to 1798445368 --out "$run/account" > "$run/account.json"
jq -e --slurpfile plan "$plan" '
  (.graph.calls | map(.messageId) | sort) == ($plan[0].calls | map(.messageId) | sort)
  and (.graph.calls | all(.callback.bothDelivered))
  and ([.graph.observations[] |
      (select(.message.location != "consumed") | [.block, .message.source]),
      (select(.message.location != "produced") | [.block, .message.destination])] | unique)
    == ([.economics.balances[] | [.block, .account]] | sort)
  and (.graph.observations | map(select(.message.kind == "external") | .message.messageId) | sort)
      == ($plan[0].calls | map(.originId) | sort)' "$run/account.json"
audit account 0

snapshot=("$run/account/captures/000" --index-sha256 "$(jq -er '.captures[0]' "$run/account/request.json")")
status=0
inspect --snapshot "${snapshot[@]}" --from 1798445344 --account "$sender" --reconcile \
  --out "$run/balances" > "$run/balances.json" || status=$?
test "$status" = 5
jq -e --slurpfile saved "$run/account.json" '
  .graph == $saved[0].graph and (.economics | del(.reconciliation)) == $saved[0].economics
  and .economics.reconciliation.matched == 16
  and .economics.reconciliation.unresolvedTransfers == 4
  and .economics.reconciliation.differences == 0
  and (.gaps | length == 4 and all(.[]; .code == "UNRESOLVED_INCOMING_VALUE"))' "$run/balances.json"
python3 -B "$(dirname "$0")/inspect_balances.py" "$run/balances" "$driver"
audit balances 5

inspect --snapshot "${snapshot[@]}" --from 1798445344 --dapp "${sender%:*}" --find-splits > "$run/routes.json"
jq -e '.routing.sameThread == 4 and .routing.candidates == [] and .routing.split == "unverified"
  and .settlement == "unknown"' "$run/routes.json"

# Stop before the callback arrives. The partial result must replay with the same gap.
status=0
inspect --snapshot "${snapshot[@]}" --message "$(jq -er '.calls[4].originId' "$plan")" \
  --to 1798445357 --out "$run/partial" > "$run/partial.json" || status=$?
test "$status" = 5
jq -e --arg id "$(jq -er '.calls[4].messageId' "$plan")" '
  .graph.calls[0].callback.messageId as $reply | .graph.calls[0].messageId == $id and (.graph.calls[0].callback.bothDelivered == false)
  and any(.gaps[]; .code == "DELIVERY_UNOBSERVED" and .messageId == $reply)' "$run/partial.json"
audit partial 5

python3 -B "$(dirname "$0")/inspect_retention.py" "$driver" "$run"
audit retained 5
audit short 0
audit short-partial 5

# Keep missing account images distinct from balances omitted in known images.
status=0
inspect --snapshot "${snapshot[@]}" --from 1798445282 --account "$sender" --reconcile \
  --out "$run/incomplete" > "$run/incomplete.json" || status=$?
test "$status" = 5
jq -e '.economics.reconciliation.missingAccountImages == 2
  and ([.gaps[] | select(.code == "ACCOUNT_IMAGE_UNAVAILABLE")] | length) == 2
  and any(.gaps[]; .code == "WINDOW_START_UNCOVERED")' "$run/incomplete.json"
python3 -B "$(dirname "$0")/inspect_balances.py" "$run/incomplete"
audit incomplete 5
