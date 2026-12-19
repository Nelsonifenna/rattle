#!/bin/bash
set -euo pipefail

usage='usage: scripts/page.sh MODULE.wasm SITE_DIR'
module=${1:?$usage}
site=${2:?$usage}
here=$(cd "$(dirname "$0")/.." && pwd)
source "$here/scripts/pins.sh"
commit=${RATTLE_WASM_COMMIT:-$(git -C "$here" rev-parse HEAD 2> /dev/null || echo unknown)}

mkdir -p "$site/host"
cp "$here"/web/play/{index.html,style.css,play.js,sw.js} "$site/"
cp "$here"/host/{host,files,streams,worker,frames,threads}.mjs "$site/host/"
cp "$module" "$site/lanternwold.wasm"
touch "$site/.nojekyll"
cat > "$site/build.json" <<JSON
{
  "module": "lanternwold.wasm",
  "module_sha256": "$(sha256sum "$module" | cut -d ' ' -f 1)",
  "module_bytes": $(wc -c < "$module" | tr -d ' '),
  "game": "$game_url",
  "game_commit": "$game_commit",
  "upstream_commit": "$upstream_commit",
  "compiler_sha256": "$compiler_sha256",
  "toolchain": "$release_url",
  "rattle_wasm_commit": "$commit",
  "wasm_opt": "$binaryen $wasm_opt_options",
  "pinned": "$pinned"
}
JSON
cat "$site/build.json"
