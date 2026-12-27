#!/usr/bin/env bash
# A PR run checks GitHub's merge tree. Its head SHA alone doesn't identify the base.
set -euo pipefail

workflow=${1:?workflow filename}
[[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == refs/heads/main && $GITHUB_RUN_ATTEMPT == 1 ]] || exit 0
[[ $BASE_SHA =~ ^[0-9a-f]{40}$ && $GITHUB_SHA =~ ^[0-9a-f]{40}$ ]] || exit 0
git merge-base --is-ancestor "$BASE_SHA" "$GITHUB_SHA" || exit 0

api="repos/$GITHUB_REPOSITORY/actions"
# Only consider the newest run. Never fall back to an older pass after a failure.
run=$(gh api "$api/workflows/$workflow/runs?event=pull_request&head_sha=$GITHUB_SHA&per_page=1" |
    jq -er --arg repo "$GITHUB_REPOSITORY" --arg sha "$GITHUB_SHA" --arg path ".github/workflows/$workflow" '
        .workflow_runs[0] | select(.event == "pull_request" and .head_repository.full_name == $repo
          and .head_sha == $sha and .path == $path and (.status == "in_progress" or .conclusion == "success"))
        | .id | numbers') || exit 0

passed=$(gh api "$api/runs/$run/jobs?filter=latest&per_page=100" |
    jq -er --arg marker "PR base $BASE_SHA" '
        [.jobs[] | select(.status == "completed" and .conclusion == "success")]
        | select(any(.[]; (.name == "changes" or .name == "metadata")
          and any(.steps[]?; .name == $marker and .conclusion == "success")))
        | [.[].name | select(IN("checks", "antt", "contracts", "caller-contracts", "installer", "tolk / unit", "tvm", "metadata"))]
        | map(if . == "tolk / unit" then "unit" else . end) | join(" ")') || exit 0
[[ -n $passed ]] || exit 0
echo "passed=$passed" >> "$GITHUB_OUTPUT"
echo "Passed on [the same PR base and head]($GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$run): $passed" >> "$GITHUB_STEP_SUMMARY"
