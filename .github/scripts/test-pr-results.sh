#!/usr/bin/env bash
# Run the real selector against GitHub-shaped responses without network access.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export GITHUB_EVENT_NAME=push GITHUB_REF=refs/heads/main GITHUB_RUN_ATTEMPT=1
export GITHUB_REPOSITORY=owner/project GITHUB_SERVER_URL=https://github.com
export GITHUB_OUTPUT="$tmp/out" GITHUB_STEP_SUMMARY="$tmp/summary"
export BASE_SHA=1111111111111111111111111111111111111111
export GITHUB_SHA=2222222222222222222222222222222222222222
git() { [[ $1 == merge-base && ${CASE:-} != divergent ]]; }
gh() {
    [[ $CASE != unavailable ]] || return 1
    if [[ $2 == *'/jobs?'* ]]; then
        local base=$BASE_SHA marker=changes
        if [[ $CASE == stale ]]; then base=$GITHUB_SHA; fi
        if [[ $CASE == cargo ]]; then
            echo "{\"jobs\":[{\"name\":\"metadata\",\"status\":\"completed\",\"conclusion\":\"success\",\"steps\":[{\"name\":\"PR base $base\",\"conclusion\":\"success\"}]}]}"
            return
        fi
        cat <<JSON
{"jobs":[
 {"name":"$marker","status":"completed","conclusion":"success","steps":[{"name":"PR base $base","conclusion":"success"}]},
 {"name":"checks","status":"completed","conclusion":"success"},
 {"name":"contracts","status":"completed","conclusion":"failure"},
 {"name":"caller-contracts","status":"completed","conclusion":"skipped"},
 {"name":"tvm","status":"in_progress","conclusion":null},
 {"name":"tolk / unit","status":"completed","conclusion":"success"}]}
JSON
    else
        local sha=$GITHUB_SHA repo=$GITHUB_REPOSITORY workflow=checks.yml
        if [[ $CASE == cargo ]]; then workflow=cargo-workspaces.yml; fi
        if [[ $CASE == wrong_head ]]; then sha=$BASE_SHA; fi
        if [[ $CASE == fork ]]; then repo=other/project; fi
        echo "{\"workflow_runs\":[{\"id\":42,\"head_sha\":\"$sha\",\"event\":\"pull_request\",\"path\":\".github/workflows/$workflow\",\"head_repository\":{\"full_name\":\"$repo\"},\"status\":\"in_progress\"}]}"
    fi
}
export -f gh git
check() {
    : > "$GITHUB_OUTPUT"
    CASE=$1 bash .github/scripts/pr-results.sh "${3:-checks.yml}"
    [[ $(cat "$GITHUB_OUTPUT") == "$2" ]] || { echo "Unexpected reuse for $1"; exit 1; }
}
check active 'passed=checks unit'
check cargo 'passed=metadata' cargo-workspaces.yml
for scenario in stale wrong_head fork unavailable divergent; do check "$scenario" ''; done
GITHUB_RUN_ATTEMPT=2 check rerun ''
GITHUB_EVENT_NAME=workflow_dispatch check manual ''

# A moving base must change the reuse marker, never the expected PR head.
export PR_HEAD_SHA=$GITHUB_SHA
git() { echo "$PARENTS"; }
export -f git
PARENTS="$BASE_SHA $PR_HEAD_SHA" bash .github/scripts/pr-base.sh
grep -qx "sha=$BASE_SHA" "$GITHUB_OUTPUT"
for parents in "$BASE_SHA" "$BASE_SHA $BASE_SHA" "$BASE_SHA $PR_HEAD_SHA $BASE_SHA"; do
    if PARENTS="$parents" bash .github/scripts/pr-base.sh 2>/dev/null; then exit 1; fi
done
