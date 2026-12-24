#!/usr/bin/env bash
# Run in a disposable pair project after a successful check
set -euo pipefail
tool=$1
rejected() {
  jq -e --arg lib "$2" --arg definition "$3" --arg goal "$4" '
      .modelProof == "rejected" and .error.code == "PROOF_REJECTED" and
      .error.kind == "transition" and .error.module == $lib and
      .error.definition == $definition and .error.goal == $goal
  ' "$1"
}
for row in \
 'P1|model|if !owner_matches|if q == 0 { panic!() } else if !owner_matches|counter|panic!abort-allowed' \
 'P2|model|n + delta|n|counter|returns' \
 'P3|model|!owner_matches|false|counter|returns' \
 'P4|relay|true, q, delta|true, q, 0|forward|returns' \
 'P5|relay|sender_matches &&||bounce|returns' \
 'P6|model|q <= last|q < last|counter|returns' \
 'P6-forward|relay|q <= issued|q < issued|forward|returns'
do
  IFS='|' read -r id lib old new definition goal <<<"$row"
  src="verification/$lib/src/lib.rt"
  cp "$src" original.rt
  trap 'cp original.rt "$src"' EXIT
  awk -v old="$old" -v new="$new" '
      { pos=index($0,old) }
      pos {
          rest=substr($0,pos+length(old))
          if (index(rest,old)) exit 1
          $0=substr($0,1,pos-1) new rest
          count++
      }
      { print }
      END { if (count!=1) exit 1 }
  ' original.rt > "$src"
  rc=0
  "$tool" prove --json > "$id.json" || rc=$?
  test "$rc" = 3
  rejected "$id.json" "$lib" "$definition" "$goal"
  mv original.rt "$src"
  trap - EXIT
  "$tool" prove --json > "$id-restored.json"
  jq -e '.modelProof=="proved"' "$id-restored.json"
done

# Both transitions leave a returns goal in the same module
if rejected P5.json relay forward returns; then
  echo 'The forward control accepted the bounce failure' >&2
  exit 1
fi
