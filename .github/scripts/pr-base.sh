#!/usr/bin/env bash
# The event can predate GitHub rebuilding the merge ref on a newer main.
set -euo pipefail
read -r base head extra <<< "$(git show -s --format=%P HEAD)"
if [[ -z $base || $head != "${PR_HEAD_SHA:?}" || -n $extra ]]; then
    echo "Expected a two-parent merge of $PR_HEAD_SHA" >&2
    exit 1
fi
echo "sha=$base" >> "$GITHUB_OUTPUT"
