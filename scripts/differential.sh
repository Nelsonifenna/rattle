#!/bin/bash
source "$(dirname "$0")/common.sh"

usage='usage: TREE=... STAGE=... TOOL=path/to/rattle-wasm scripts/differential.sh WORK_DIR PROGRAM_DIR...'
work=${1:?$usage}
shift
: "${TOOL:?$usage}"
mkdir -p "$work"

library=()
for name in core os access global alloc heap std; do
  [ -f "$work/$name.rtm" ] || "$(dirname "$0")/mir.sh" "$work" library > /dev/null
  library+=("$work/$name.rtm")
done

same=()
for program; do
  name=$(basename "$program")
  root=$(ls "$program"/{main,app,"$name"}.rt "$program"/src/main.rt "$program"/main.rs 2> /dev/null | head -n 1 || true)
  if [ -z "$root" ]; then
    echo "$name: no root file"
    continue
  fi
  if ! "$(dirname "$0")/mir.sh" "$work" "$name" "$root" > /dev/null 2> "$work/$name.mir-errors"; then
    echo "$name: no MIR: $(head -n 1 "$work/$name.mir-errors" | cut -c -120)"
    continue
  fi

  "$RATTLE" interpret --library-crates "$LIBRARY" --crate-name "$name" --output "$work/$name.outcome" "${library[@]}" "$work/$name.rtm" \
    > "$work/$name.expected" 2> "$work/$name.expected-errors" || true
  outcome=$(head -n 1 "$work/$name.outcome" 2> /dev/null || echo none)

  if ! "$TOOL" --crate-name "$name" --output "$work/$name.wasm" --census "$work/$name.census" \
    "${library[@]}" "$work/$name.rtm" 2> "$work/$name.report"; then
    echo "$name: did not compile: $(grep -m 1 '^error' "$work/$name.report" | cut -c -120)"
    continue
  fi
  status=0
  node "$HERE/host/node.mjs" "$work/$name.wasm" > "$work/$name.actual" 2> "$work/$name.actual-errors" < /dev/null || status=$?

  case "$outcome" in
    "returned "*) wanted=${outcome#returned } ;;
    aborted*) wanted=132 ;;
    *) wanted=unknown ;;
  esac

  if [ "$status" = 133 ]; then
    echo "$name: trapped: $(tail -n 1 "$work/$name.actual-errors" | cut -c -160)"
  elif cmp -s "$work/$name.expected" "$work/$name.actual" && [ "$status" = "$wanted" ]; then
    echo "$name: same ($outcome)"
    same+=("$work/$name.census")
  else
    echo "$name: differs (interpreter: $outcome, wasm status: $status)"
  fi
done

if [ ${#same[@]} -gt 0 ]; then
  cat "${same[@]}" | awk -F '\t' '{ times[$1] += $2; programs[$1] += 1 }
    END { for (name in times) print name "\t" times[name] "\t" programs[name] }' | sort > "$work/census.tsv"
fi
