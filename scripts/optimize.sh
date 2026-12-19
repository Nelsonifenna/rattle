#!/bin/bash
set -euo pipefail

usage='usage: scripts/optimize.sh IN.wasm OUT.wasm [LEVEL] [WASM_OPT_OPTION]...'
input=${1:?$usage}
output=${2:?$usage}
shift 2
[ $# -gt 0 ] || set -- -O2
wasm-opt "$@" --enable-bulk-memory --enable-threads --enable-nontrapping-float-to-int --enable-sign-ext \
  --enable-multivalue --debuginfo "$input" -o "$output"
