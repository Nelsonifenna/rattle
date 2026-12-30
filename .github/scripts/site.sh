#!/usr/bin/env bash
# Build the public tree once. The publisher never runs scripts from a PR archive.
set -euo pipefail

site=${1:?Pass a new output directory}
test ! -e "$site"
bash -n docs/install
if [[ -d guide ]]; then
    bash guide/ci.sh "$site"
else
    cp -R docs "$site"
fi
test -s "$site/index.html"
test -f "$site/.nojekyll"
test ! -e "$site/preview/data"
if [[ -d guide ]]; then
    test -s "$site/guide/index.html"
fi
