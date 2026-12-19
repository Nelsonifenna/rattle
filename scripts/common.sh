set -euo pipefail

: "${TREE:?set TREE to the upstream source tree}"
: "${STAGE:?set STAGE to a stage directory of a finished bootstrap}"
RATTLE=${RATTLE:-$STAGE/rattle}
LIBRARY=core,os,access,heap,global,alloc,std
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

crate_name() {
  echo "${1##*[/:]}"
}

crate_root() {
  { ls "$TREE/${1%:*}"/src/{lib,main}.rt "$TREE/build/${1%:*}/src/lib.rt" "$TREE/${1%:*}"/src/{lib,main}.rs 2> /dev/null || true; } | head -n 1
}

crate_dependencies() {
  [ "$1" = library/core ] || echo library/core
  sed -En 's|^ *(deps = \[)?"//([^"]*).*|\2|p' "$TREE/${1%:*}/BUILD.bazel"
}

crate_closure() (
  declare -A seen
  visit() {
    local dependency
    seen[$1]=yes
    for dependency in $(crate_dependencies "$1"); do
      [ "${seen[$dependency]:-}" ] || visit "$dependency"
    done
    echo "$1"
  }
  for crate; do
    [ "${seen[$crate]:-}" ] || visit "$crate"
  done
)
