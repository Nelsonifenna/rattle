#!/bin/bash
set -euo pipefail

usage='usage: scripts/files.sh WORK_DIR, after scripts/differential.sh WORK_DIR has built cp, save, replace and cat'
work=${1:?$usage}
here=$(cd "$(dirname "$0")/.." && pwd)
scratch=$work/files.d
mkdir -p "$scratch"
seq 3000 > "$scratch/short"
seq 4000 > "$scratch/long"
printf x > "$scratch/letter"
head -c 4096 /dev/zero > "$scratch/zeros"
failed=0

digest() {
  sha256sum "$1" | cut -c -64
}

listed() {
  awk -F '\t' -v name="$2" '$1 == name { print $3 }' "$1"
}

check() {
  local name=$1 wanted=$2 input=$3
  shift 3
  local status=0
  node "$here/host/node.mjs" --files "$scratch/$name.list" "$@" < "$input" > "$scratch/$name.output" 2> "$scratch/$name.errors" || status=$?
  if [ "$status" != "$wanted" ]; then
    echo "$name: status $status, wanted $wanted"
    failed=1
    return 1
  fi
}

holds() {
  local name=$1 file=$2 like=$3
  if [ "$(listed "$scratch/$name.list" "$file")" = "$(digest "$like")" ]; then
    return 0
  fi
  echo "$name: the file $file is not what it should be"
  failed=1
  return 1
}

lacks() {
  local name=$1 file=$2
  if [ -z "$(listed "$scratch/$name.list" "$file")" ]; then
    return 0
  fi
  echo "$name: the file $file is still there"
  failed=1
  return 1
}

check cp 0 /dev/null --file "in=$scratch/short" --file "out=$scratch/long" "$work/cp.wasm" \
  && holds cp out "$scratch/short" && holds cp in "$scratch/short" && echo "cp: copies a file over a longer one"
check cp.named 0 /dev/null --file "in=$scratch/short" --file "other=$scratch/long" "$work/cp.named.wasm" in other \
  && holds cp.named other "$scratch/short" && echo "cp.named: copies a file over a longer one"
check cp.missing 1 /dev/null "$work/cp.wasm" && lacks cp.missing out && echo "cp: fails without the file in"
check save 0 "$scratch/short" "$work/save.wasm" && holds save out "$scratch/short" && echo "save: writes its input to a file"
check replace 0 /dev/null --file "out=$scratch/long" "$work/replace.wasm" \
  && holds replace out "$scratch/letter" && lacks replace new && echo "replace: renames a new file over an old one"
check replace.durable 0 /dev/null --file "out=$scratch/long" "$work/replace.durable.wasm" \
  && holds replace.durable out "$scratch/zeros" && lacks replace.durable new && echo "replace.durable: sets a length, syncs and renames"
check cat.vectored 0 "$scratch/long" "$work/cat.vectored.wasm" \
  && cmp -s "$scratch/long" "$scratch/cat.vectored.output" && echo "cat.vectored: copies its input with readv and writev"
exit $failed
