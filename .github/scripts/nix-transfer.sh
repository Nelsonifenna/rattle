#!/usr/bin/env bash
# Move signed realizations between disposable protected main runners.
set -euo pipefail
umask 077
cd "${RUNNER_TEMP:?}"

normalize_receipt() {
  jq -er '
    def entries:
      [(.results[]? | . as $result
        | {out: $result.out, nar: $result.nar}
          + (if ($result | type) == "object" and ($result | has("bytes"))
             then {bytes: $result.bytes} else {} end))]
      + [(.results[]?.intermediates[]? | {out, nar, bytes})]
      + [(.intermediates[]? | {out, nar, bytes})];
    if type != "object" or ((.results | type) != "array" and (.results | type) != "object")
      or (has("intermediates") and (.intermediates | type) != "array") then
      error("invalid receipt result arrays")
    elif any(.results[]; type != "object"
      or (has("intermediates") and (.intermediates | type) != "array")) then
      error("invalid result intermediate arrays")
    else
      entries as $entries
      | if ($entries | length) == 0 then
          error("receipt has no outputs")
        elif any($entries[];
          (.out | type) != "string"
          or (.out | test("^/nix/store/[0123456789abcdfghijklmnpqrsvwxyz]{32}-[A-Za-z0-9+._?=-]+$") | not)
          or (.nar | type) != "string"
          or (.nar | test("^sha256-[A-Za-z0-9+/]{43}=$") | not)
          or (has("bytes") and ((.bytes | type) != "number" or .bytes <= 0 or (.bytes | floor) != .bytes))
        ) then
          error("invalid output metadata")
        else
          ($entries | group_by(.out) | map(
            . as $same
            | if (map(.nar) | unique | length) != 1
              or (map(select(has("bytes")) | .bytes) | unique | length) > 1 then
                error("conflicting metadata for a store path")
              else
                $same[0] + (if any($same[]; has("bytes"))
                  then {bytes: ($same | map(select(has("bytes")) | .bytes) | first)}
                  else {} end)
              end
          ) | .[] | [.out, .nar, (if has("bytes") then (.bytes | tostring) else "" end)] | @tsv)
        end
    end
  ' <<< "$1"
}

case "${1:?export or import}" in
  export)
    [[ $GITHUB_EVENT_NAME == push && $GITHUB_REF == refs/heads/main ]]
    [[ ${GROUP:?} =~ ^[0-9]+$ ]]
    bundle="transfer-$GROUP"
    mkdir "$bundle"
    key=$(mktemp)
    trap 'rm -f -- "$key"' EXIT
    nix-store --generate-binary-cache-key "rattle-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$GROUP" "$key" "$bundle/public"
    normalize_receipt "$(cat "group-$GROUP.json")" > "$bundle/entries"
    cut -f1 "$bundle/entries" | LC_ALL=C sort -u > "$bundle/outputs"
    mapfile -t roots < "$bundle/outputs"
    ((${#roots[@]} > 0))
    nix copy --to "file://$PWD/$bundle/cache?secret-key=$key" "${roots[@]}"
    jq --arg key "$(cat "$bundle/public")" '. + {transferKey:$key}' "group-$GROUP.json" > updated.json
    mv updated.json "group-$GROUP.json"
    ;;
  import)
    # The attested snapshot binds keys, path names and hashes to this attempt.
    jq -e '(.receipts | type == "array") and (.receipts | length > 0) and ([.receipts[].index] | length == (unique | length))' snapshot.json >/dev/null
    jq -er '.receipts[].index' snapshot.json > groups
    test -s groups
    entries=$(mktemp)
    unique_entries=$(mktemp)
    trap 'rm -f -- "$entries" "$unique_entries"' EXIT
    while read -r group; do
      [[ $group =~ ^[0-9]+$ ]]
      receipt=$(jq -ce --argjson id "$group" '.receipts[] | select(.index==$id)' snapshot.json)
      public=$(jq -er .transferKey <<< "$receipt")
      [[ $public =~ ^rattle-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$group:[A-Za-z0-9+/=]+$ ]]
      normalized=$(normalize_receipt "$receipt")
      while IFS=$'\t' read -r path expected bytes; do
        printf '%s\t%s\t%s\t%s\n' "$group" "$path" "$expected" "$bytes" >> "$entries"
      done <<< "$normalized"
    done < groups
    test -s "$entries"

    declare -A path_nar=() path_bytes=() path_group=()
    while IFS=$'\t' read -r group path expected bytes; do
      if [[ ${path_nar[$path]+present} ]]; then
        [[ ${path_nar[$path]} == "$expected" ]] || { printf 'nix-transfer: conflicting NAR hashes for %s\n' "$path" >&2; exit 1; }
        if [[ -n $bytes ]]; then
          [[ -z ${path_bytes[$path]:-} || ${path_bytes[$path]} == "$bytes" ]] || { printf 'nix-transfer: conflicting NAR sizes for %s\n' "$path" >&2; exit 1; }
          path_bytes[$path]=$bytes
        fi
      else
        path_nar[$path]=$expected
        path_bytes[$path]=$bytes
        path_group[$path]=$group
      fi
    done < "$entries"
    printf '%s\n' "${!path_nar[@]}" | LC_ALL=C sort > "$unique_entries"
    : > verified-paths
    while IFS= read -r path; do
      group=${path_group[$path]}
      receipt=$(jq -ce --argjson id "$group" '.receipts[] | select(.index==$id)' snapshot.json)
      public=$(jq -er .transferKey <<< "$receipt")
      nix copy --extra-trusted-public-keys "$public" --from "file://$PWD/transfer-$group/cache" "$path"
      info=$(nix path-info --json --json-format 1 "$path")
      actual=$(jq -er --arg path "$path" '.[$path].narHash' <<< "$info")
      [[ $actual == "${path_nar[$path]}" ]]
      if [[ -n ${path_bytes[$path]} ]]; then
        actual_bytes=$(jq -er --arg path "$path" '.[$path].narSize' <<< "$info")
        [[ $actual_bytes == "${path_bytes[$path]}" ]]
      fi
      printf '%s\n' "$path" >> verified-paths
    done < "$unique_entries"
    ;;
  *) exit 2 ;;
esac
