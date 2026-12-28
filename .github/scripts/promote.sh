#!/usr/bin/env bash
# Restore only a completed full build of this exact main revision.
set -euo pipefail
source docs/install
[[ $CANDIDATE_RUN =~ ^[1-9][0-9]*$ ]]
repo=$GITHUB_REPOSITORY
gh api "repos/$repo/actions/runs/$CANDIDATE_RUN" |
    jq -e --arg sha "$GITHUB_SHA" --arg repo "$repo" --arg id "$CANDIDATE_RUN" '
        (.id | tostring) == $id and .head_repository.full_name == $repo and
        .head_sha == $sha and .head_branch == "main" and .event == "workflow_dispatch" and
        .path == ".github/workflows/release.yml" and .display_title == "Build" and
        .status == "completed" and .conclusion == "success"'
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
for artifact in compiler tolk full-provenance; do
    gh run download "$CANDIDATE_RUN" -R "$repo" -n "$artifact" -D "$work/$artifact"
done
bundle="$work/full-provenance/provenance.json"
mkdir incoming candidate
for file in "$compiler" SHA256SUMS "$driver" SHA256SUMS.tolk "$report" "$wasm" "$wasm_sums" "$wasm_report"; do
    case "$file" in
        "$compiler"|SHA256SUMS) src=compiler; dest=incoming ;;
        *) src=tolk; dest=candidate ;;
    esac
    gh attestation verify "$work/$src/$file" --bundle "$bundle" -R "$repo" \
        --signer-workflow "$repo/.github/workflows/release.yml" --source-digest "$GITHUB_SHA" \
        --source-ref refs/heads/main --deny-self-hosted-runners
    cp "$work/$src/$file" "$dest/"
done
for summary in "$report" "$wasm_report"; do
    jq -e --arg sha "$GITHUB_SHA" --arg run "$CANDIDATE_RUN" '
        .extendedChecks | .executedAt == $sha and .run == $run' "candidate/$summary"
done
jq -e '.extendedChecks.passed | sort == ["counter","execution","finite","integration","linked","orders"]' "candidate/$wasm_report"
jq -e '.extendedChecks.suites == ["snapshot"]' "candidate/$report"
echo "Verified full build [$CANDIDATE_RUN]($GITHUB_SERVER_URL/$repo/actions/runs/$CANDIDATE_RUN) at $GITHUB_SHA" >> "$GITHUB_STEP_SUMMARY"
