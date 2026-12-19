#!/bin/bash
set -euo pipefail

input=${1:?usage: scripts/optimize.sh IN.wasm OUT.wasm [LEVEL]}
output=${2:?usage: scripts/optimize.sh IN.wasm OUT.wasm [LEVEL]}
wasm-opt "${3:--O2}" --enable-bulk-memory --enable-threads --enable-nontrapping-float-to-int --enable-sign-ext \
  --enable-multivalue --debuginfo "$input" -o "$output"
