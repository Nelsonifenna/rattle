#!/usr/bin/env bash
# Create a single-purpose builder under the signed-in personal account
set -euo pipefail
cd "$(dirname "$0")"
repo="$(gh api user --jq .login)/rattle-builder"
target=ever-guild/rattle
policy=$(gh api "repos/$target/environments/private-builder/deployment-branch-policies" \
  --jq '.total_count == 1 and .branch_policies[0].name == "main" and .branch_policies[0].type == "branch"')
[[ $policy == true ]]

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
git init -q -b main "$work"
install -Dm644 build.yml "$work/.github/workflows/build.yml"
git -C "$work" add -- .github/workflows/build.yml
git -C "$work" commit -qm 'ci: build reviewed Rattle commits on a disposable runner'
gh repo create "$repo" --private --disable-issues --disable-wiki --source "$work" --push
pin=$(git -C "$work" rev-parse HEAD)
[[ $(gh api "repos/$repo/commits/main" --jq .sha) == "$pin" ]]
gh variable set BUILDER_REPO -R "$target" -e private-builder -b "$repo"
gh variable set BUILDER_SHA -R "$target" -e private-builder -b "$pin"
echo "Pinned $repo at $pin"
