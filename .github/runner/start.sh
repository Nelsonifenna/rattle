#!/usr/bin/env bash
# Preserve the old launcher arguments while routing all requests through Release
set -euo pipefail
[[ $1 == "$(gh api user --jq .login)/rattle-builder" ]]
[[ $2 == "$(gh api repos/ever-guild/rattle/commits/main --jq .sha)" ]]
exec "$HOME/.local/bin/rattle-build" "${3:-5}"
