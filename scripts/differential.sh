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

standard=" core os access global alloc heap std "
same=()

others() {
  local dependency name
  for dependency in $(crate_dependencies "$1"); do
    name=$(basename "${dependency%:*}")
    [[ $standard == *" $name "* ]] || echo "$dependency"
  done
}

block_of() {
  awk -v crate="$1" '
    /^program_test\(/ || /^\[/ { text = ""; open = 1 }
    open { text = text "\n" $0 }
    open && (/^\)/ || /^\]/) {
      open = 0
      if (!index(text, "program_test(")) next
      if (index(text, "name = \"" crate "\",") || index(text, "\"" crate "\",") || index(text, "\"" crate ".rt\",") \
        || index(text, "\"" crate ".rs\",") || index(text, "glob([\"*.rt\"])")) { print text; exit }
    }' "$2/BUILD.bazel"
}

links_c() {
  grep '^ *cc_deps = \[' <<< "$1" | grep -qv 'cc_deps = \[\]'
}

declared() {
  local name=$1 crate=$2 relative=$3 folder=$4 block="" wanted input output status=0 words=()
  [ -z "$relative" ] || block=$(block_of "$crate" "$folder")
  if [ -z "$block" ]; then
    echo "$name: no outcome from the interpreter and no test in its BUILD.bazel"
    return
  fi
  if links_c "$block"; then
    echo "$name: no outcome from the interpreter; its BUILD.bazel links code written in C"
    return
  fi
  if grep -Eq '^ *(variables|signal|ulimits|loopback) = ' <<< "$block"; then
    echo "$name: no outcome from the interpreter; its BUILD.bazel asks for variables, a signal, limits or a network"
    return
  fi
  wanted=$(sed -En 's/^ *status = ([0-9A-Z]+),.*/\1/p' <<< "$block" | head -n 1)
  wanted=${wanted:-0}
  case "$wanted" in
    PANICKED | OVERFLOWED) wanted=132 ;;
    *[!0-9]*)
      echo "$name: no outcome from the interpreter; its BUILD.bazel gives its status as $wanted"
      return
      ;;
  esac
  input=$(sed -En 's/^ *input = "([^"]*)",.*/\1/p' <<< "$block" | head -n 1)
  output=$(sed -En 's/^ *output = "([^"]*)",.*/\1/p' <<< "$block" | head -n 1)
  if [ -z "$output" ] && grep -q '^ *output = name + ".stdout",' <<< "$block"; then
    output=$crate.stdout
  fi
  if grep -q '^ *arguments = ' <<< "$block"; then
    while read -r word; do
      [ -z "$word" ] || words+=("${word#=}")
    done < <(awk '/^ *arguments = \[/ { open = 1 } open { print } open && /\]/ { exit }' <<< "$block" | tr ',' '\n' | sed -En 's/^[^"]*"([^"]*)".*$/=\1/p')
  else
    words=(/work)
  fi
  node "$HERE/host/node.mjs" --dir /work "$work/$name.wasm" "${words[@]}" > "$work/$name.actual" 2> "$work/$name.actual-errors" \
    < "${input:+$folder/}${input:-/dev/null}" || status=$?
  if [ "$status" = 133 ]; then
    echo "$name: trapped: $(tail -n 1 "$work/$name.actual-errors" | cut -c -160)"
  elif [ "$status" = "$wanted" ] && cmp -s "${output:+$folder/}${output:-/dev/null}" "$work/$name.actual"; then
    echo "$name: as declared (status $wanted; the interpreter does not run it)"
  else
    echo "$name: differs from its BUILD.bazel (declared status: $wanted, wasm status: $status)"
  fi
}

run() {
  local name=$1 root=$2 out=$work/$1.d crate=${3:-$1} folder="" relative="" dependency block features=""
  local units=() direct=() names
  mkdir -p "$out"
  case "$root" in
    */src/main.rt | */src/main.rs)
      folder=$(dirname "$(dirname "$root")")
      crate=$(basename "$folder")
      ;;
  esac
  if [ -n "${3:-}" ]; then
    relative=$(dirname "$root")
    relative=${relative#"$TREE"/}
  elif [ -n "$folder" ] && [ "${folder#"$TREE"/}" != "$folder" ] && [ -f "$folder/BUILD.bazel" ]; then
    relative=${folder#"$TREE"/}
    for dependency in $(crate_closure $(others "$relative")); do
      names=$(crate_name "$dependency")
      [[ $standard == *" $names "* ]] && continue
      names=()
      for inner in $(others "$dependency"); do
        names+=("$(crate_name "$inner")")
      done
      if ! "$(dirname "$0")/mir.sh" "$out" "$(crate_name "$dependency")" "$(crate_root "$dependency")" "${names[@]}" \
        > /dev/null 2> "$work/$name.mir-errors"; then
        echo "$name: no MIR for $dependency: $(head -n 1 "$work/$name.mir-errors" | cut -c -120)"
        return
      fi
      units+=("$out/$(crate_name "$dependency").rtm")
    done
    for dependency in $(others "$relative"); do
      direct+=("$(crate_name "$dependency")")
    done
  fi
  [ -z "$relative" ] || features=$(block_of "$crate" "$TREE/$relative" | sed -En 's/^ *crate_features = \[(.*)\],.*/\1/p' | tr -d '",')
  if ! FEATURES=$features "$(dirname "$0")/mir.sh" "$out" "$crate" "$root" "${direct[@]}" > /dev/null 2> "$work/$name.mir-errors"; then
    echo "$name: no MIR: $(head -n 1 "$work/$name.mir-errors" | cut -c -120)"
    return
  fi
  units+=("$out/$crate.rtm")

  rm -f "$work/$name.outcome"
  "$RATTLE" interpret --library-crates "$LIBRARY" --crate-name "$crate" --output "$work/$name.outcome" "${library[@]}" "${units[@]}" \
    > "$work/$name.expected" 2> "$work/$name.expected-errors" || true
  outcome=$(head -n 1 "$work/$name.outcome" 2> /dev/null || echo none)

  if ! "$TOOL" --crate-name "$crate" --output "$work/$name.wasm" --census "$work/$name.census" \
    "${library[@]}" "${units[@]}" 2> "$work/$name.report"; then
    echo "$name: did not compile: $(grep -m 1 '^error' "$work/$name.report" | cut -c -120)"
    return
  fi
  status=0
  node "$HERE/host/node.mjs" "$work/$name.wasm" > "$work/$name.actual" 2> "$work/$name.actual-errors" < /dev/null || status=$?

  case "$outcome" in
    "returned "*) wanted=${outcome#returned } ;;
    aborted*) wanted=132 ;;
    *) wanted=unknown ;;
  esac
  if [ "$wanted" != unknown ] && [ -n "$relative" ]; then
    block=$(block_of "$crate" "$TREE/$relative")
    if grep -q '^ *interpret = False,' <<< "$block" && ! links_c "$block" &&
      ! grep -Eq '^ *(variables|signal|ulimits|loopback) = ' <<< "$block"; then
      wanted=unknown
    fi
  fi

  if [ "$status" = 133 ]; then
    echo "$name: trapped: $(tail -n 1 "$work/$name.actual-errors" | cut -c -160)"
  elif [ "$wanted" = unknown ]; then
    declared "$name" "$crate" "$relative" "$TREE/$relative"
  elif cmp -s "$work/$name.expected" "$work/$name.actual" && [ "$status" = "$wanted" ]; then
    echo "$name: same ($outcome)"
    same+=("$work/$name.census")
  else
    echo "$name: differs (interpreter: $outcome, wasm status: $status)"
  fi
}

loose_roots() {
  local file
  [ -f "$1/BUILD.bazel" ] || return 0
  for file in "$1"/*.rt "$1"/*.rs; do
    [ -f "$file" ] || continue
    file=$(basename "$file")
    [ -z "$(block_of "${file%.*}" "$1")" ] || echo "$1/$file"
  done
}

for program; do
  program=${program%/}
  base=$(basename "$program")
  found=no
  direct=$(ls "$program"/{main,app,"$base"}.rt "$program"/src/main.rt "$program"/main.rs "$program"/src/main.rs 2> /dev/null | head -n 1 || true)
  if [ -n "$direct" ]; then
    found=yes
    run "$base" "$direct"
  fi
  while read -r nested; do
    [ -n "$nested" ] || continue
    found=yes
    inner=${nested#"$program"/}
    inner=${inner%/src/main.r?}
    run "$base.${inner//\//.}" "$nested"
  done < <(find "$program" -mindepth 3 \( -path '*/src/main.rt' -o -path '*/src/main.rs' \) | sort)
  if [ $found = no ]; then
    while read -r loose; do
      [ -n "$loose" ] || continue
      found=yes
      inner=$(basename "${loose%.*}")
      run "$base.$inner" "$loose" "$inner"
    done < <(loose_roots "$program")
  fi
  [ $found = yes ] || echo "$base: no root file"
done

if [ ${#same[@]} -gt 0 ]; then
  cat "${same[@]}" | awk -F '\t' '{ times[$1] += $2; programs[$1] += 1 }
    END { for (name in times) print name "\t" times[name] "\t" programs[name] }' | sort > "$work/census.tsv"
fi
