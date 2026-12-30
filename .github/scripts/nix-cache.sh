#!/usr/bin/env bash
# Configure read-only Attic substitution or publish a verified main result set.
set -euo pipefail
set +x
umask 077
export LC_ALL=C
private_attic_config=''
trap '[[ -z $private_attic_config ]] || rm -rf -- "$private_attic_config"' EXIT

die() {
  printf 'nix-cache: %s\n' "$1" >&2
  exit 1
}

valid_https_url() {
  [[ $1 =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~/-]*)?$ && $1 != *..* && $1 != */../* ]]
}

valid_cache_name() {
  [[ $1 =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}:[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$ ]]
}

valid_store_path() {
  [[ $1 =~ ^/nix/store/[0123456789abcdfghijklmnpqrsvwxyz]{32}-[A-Za-z0-9+._?=-]+$ ]]
}

read_cache() {
  local substituter=${RATTLE_ATTIC_SUBSTITUTER:-}
  local public_key=${RATTLE_ATTIC_PUBLIC_KEY:-}
  valid_https_url "$substituter" || die 'RATTLE_ATTIC_SUBSTITUTER must be an HTTPS cache URL'
  [[ $public_key =~ ^[A-Za-z0-9_.-]+:[A-Za-z0-9+/=]+$ ]] || die 'RATTLE_ATTIC_PUBLIC_KEY has invalid format'

  local config
  config="${NIX_CONFIG:-}"
  [[ -z $config || $config == *$'\n' ]] || config+=$'\n'
  config+="extra-substituters = $substituter
extra-trusted-public-keys = $public_key
require-sigs = true
"
  if [[ -n ${GITHUB_ENV:-} ]]; then
    [[ -d $(dirname "$GITHUB_ENV") ]] || die 'GITHUB_ENV parent directory is missing'
    local delimiter=RATTLE_NIX_CACHE_CONFIG
    while [[ $config == *"$delimiter"* ]]; do delimiter="${delimiter}_X"; done
    {
      printf 'NIX_CONFIG<<%s\n' "$delimiter"
      printf '%s\n' "$config"
      printf '%s\n' "$delimiter"
    } >> "$GITHUB_ENV"
  else
    printf '%s' "$config"
  fi
}

validate_publisher() {
  [[ ${GITHUB_ACTIONS:-} == true ]] || die 'publishing is restricted to GitHub Actions'
  [[ ${GITHUB_REPOSITORY:-} == ever-guild/rattle ]] || die 'publishing repository is not trusted'
  [[ ${GITHUB_EVENT_NAME:-} == push ]] || die 'only a protected main push can publish'
  [[ ${GITHUB_REF:-} == refs/heads/main && ${GITHUB_REF_PROTECTED:-} == true ]] || die 'main must be reported as protected'
  [[ ${GITHUB_WORKFLOW_REF:-} == ever-guild/rattle/.github/workflows/checks.yml@refs/heads/main ]] || die 'untrusted publisher workflow'
  [[ ${GITHUB_SHA:-} =~ ^[0-9a-f]{40}$ ]] || die 'invalid source revision'
  [[ ${GITHUB_RUN_ID:-} =~ ^[1-9][0-9]*$ && ${GITHUB_RUN_ATTEMPT:-} =~ ^[1-9][0-9]*$ ]] || die 'invalid workflow run identity'
  [[ ${CI_NIX_GATE_VERDICT:-} == verified ]] || die 'the current workflow must report a verified gate'
  [[ -n ${RATTLE_ATTIC_SERVER:-} && ${RATTLE_ATTIC_SERVER} =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$ ]] || die 'invalid Attic server name'
  [[ -n ${RATTLE_ATTIC_CACHE:-} && ${RATTLE_ATTIC_CACHE} =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$ ]] || die 'invalid Attic cache name'
  valid_https_url "${RATTLE_ATTIC_ENDPOINT:-}" || die 'RATTLE_ATTIC_ENDPOINT must be HTTPS'
  [[ -n ${ATTIC_TOKEN:-} ]] || die 'Attic publish token is missing'
  [[ -n ${RATTLE_NIX_VERIFIED_PATHS:-} && -f $RATTLE_NIX_VERIFIED_PATHS && ! -L $RATTLE_NIX_VERIFIED_PATHS ]] || die 'verified paths file is missing or unsafe'
}

publish_cache() {
  local paths_file=${1:-}
  [[ -n $paths_file ]] || die 'usage: nix-cache.sh publish PATHS_FILE'
  RATTLE_NIX_VERIFIED_PATHS=$paths_file
  validate_publisher
  [[ -s $paths_file ]] || die 'refusing to publish an empty path set'

  local bytes
  bytes=$(wc -c < "$paths_file")
  (( bytes <= 16777216 )) || die 'verified paths file exceeds 16 MiB'
  [[ $(tail -c 1 "$paths_file" | od -An -t x1 | tr -d '[:space:]') == 0a ]] || die 'verified paths file must end with LF'
  local -a paths=()
  local path previous=''
  while IFS= read -r path; do
    [[ -n $path ]] || die 'empty line in verified paths file'
    valid_store_path "$path" || die 'invalid Nix store path in verified paths file'
    [[ $path > $previous ]] || die 'store paths must be unique and sorted'
    paths+=("$path")
    previous=$path
    (( ${#paths[@]} <= 100000 )) || die 'verified paths file has too many entries'
  done < "$paths_file"
  ((${#paths[@]} > 0)) || die 'refusing to publish an empty path set'

  local nix_info
  nix_info=$(nix path-info --json --json-format 1 "${paths[@]}") || die 'could not validate local Nix store paths'
  [[ -n $nix_info ]] || die 'Nix did not confirm the requested paths'
  local expected_json
  expected_json=$(printf '%s\n' "${paths[@]}" | jq -Rsc 'split("\n")[:-1]') || die 'could not encode the verified path set'
  jq -e --argjson expected "$expected_json" '(if type == "object" then keys else [.[].path] end) | sort == ($expected | sort)' <<<"$nix_info" >/dev/null || die 'Nix confirmed a different store path set'

  private_attic_config=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/rattle-attic.XXXXXX") || die 'could not create private Attic configuration'
  export XDG_CONFIG_HOME=$private_attic_config
  # Attic takes its token as a positional argument. Keep xtrace disabled and
  # suppress both output streams so it cannot enter Actions logs or artifacts.
  if ! attic login "$RATTLE_ATTIC_SERVER" "$RATTLE_ATTIC_ENDPOINT" "$ATTIC_TOKEN" >/dev/null 2>/dev/null; then
    die 'Attic authentication failed'
  fi
  unset ATTIC_TOKEN
  if ! attic push "$RATTLE_ATTIC_SERVER:$RATTLE_ATTIC_CACHE" "${paths[@]}" >/dev/null 2>/dev/null; then
    die 'Attic publication failed'
  fi
  printf 'Published %s verified Nix store paths for %s at %s.\n' "${#paths[@]}" "$GITHUB_REF" "$GITHUB_SHA"
}

case ${1:-} in
  read) read_cache ;;
  publish) shift; publish_cache "${1:-}" ;;
  *) die 'usage: nix-cache.sh read | publish PATHS_FILE' ;;
esac
