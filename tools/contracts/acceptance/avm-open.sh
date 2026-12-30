#!/usr/bin/env bash
# Independent A06 experiment. No avm-local-stand executable or node required.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
adapter="$here/../adapters/acki"
sdk=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to the extracted Linux x86_64 SDK 0.7.7}")
if [[ $# != 1 && ! ( $# == 3 && ( $2 == --wasm || $2 == --reference || $2 == --reserves ) ) &&
      ! ( $# == 4 && $2 == --routes ) ]]; then
  echo "usage: $0 --fetch | --build-only | OUT [--wasm WASM | --reference ROUTING_DIR | --reserves PAYMENT_DIR | --routes HISTORY INDEX_SHA256]" >&2
  exit 2
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
# Stage only files covered by the pinned release manifest. Do not copy SDK binaries
# or Cargo configuration into the host build.
python3 - "$sdk" "$work" "$1" "$#" <<'PY'
import hashlib
from pathlib import Path
import sys
sdk, work = map(Path, sys.argv[1:3])
manifest = (sdk / "SHA256SUMS").read_bytes()
if hashlib.sha256(manifest).hexdigest() != "c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff":
    raise SystemExit("Unexpected SDK manifest")
build_guest = sys.argv[3] not in ("--fetch", "--build-only") and sys.argv[4] == "1"
for line in manifest.decode().splitlines():
    digest, name = line.split("  ", 1)
    if name.startswith("host/"):
        dest = work / name
    elif name == "profiles/wasmtime-release-profile.v1":
        dest = work / "profile"
    elif build_guest and (name.startswith("crates/") or name in {"Cargo.lock", "Cargo.toml", "bin/avm-contract-build"}):
        dest = work / "guest" / name
    else:
        continue
    data = (sdk / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit(f"SDK file changed: {name}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
PY
cp -R "$adapter/stand" "$work/stand"
chmod -R u+w "$work/stand"
python3 "$work/stand/profile.py" "$work/profile" > "$work/stand/src/prices.rs"
manifest="$work/stand/Cargo.toml"
host_cargo() {
  RUSTUP_HOME="${AVM_HOST_RUSTUP_HOME:-${RUSTUP_HOME:-$HOME/.rustup}}" cargo +1.98.0 "$@"
}
if [[ $1 == --fetch ]]; then
  host_cargo fetch --locked --target x86_64-unknown-linux-gnu --manifest-path "$manifest"
  exit
fi
target="${AVM_OPEN_TARGET_DIR:-$here/../target/avm-open}"
build_stand() {
  if [[ -n ${AVM_HOST_STAND:-} ]]; then
    mkdir -p "$target/debug"
    cp "$AVM_HOST_STAND" "$target/debug/rattle-avm-stand"
    return
  fi
  host_cargo build --locked --offline --manifest-path "$manifest" --target-dir "$target"
}
if [[ $1 == --build-only && $# == 1 ]]; then
  build_stand
  exit
fi
mkdir -- "$1"
out=$(realpath -e "$1")
control=()
case ${2:-} in
  --routes)
    audit=("${WC_DRIVER:-$here/../target/debug/rattle-contract}" audit avm-history --evidence "$3" --index-sha256 "$4")
    "${audit[@]}" > "$out/source.json"
    ;;
  --reserves)
    ref=$(realpath -e "$3")
    cp "$ref/base/contract.wasm" "$out/"
    ;;
  --reference)
    ref=$(realpath -e "$3")
    python3 -B "$here/routing.py" "$ref" > "$out/reference.json"
    python3 -B "$work/stand/capture.py" "$ref" > "$out/case.json"
    cp "$ref/contract.wasm" "$out/"
    control=("$ref")
    ;;
  --wasm) cp "$3" "$out/contract.wasm" ;;
  *)
    guest="$work/guest"
    mkdir -p "$guest/examples"
    cp -R "$adapter/routing" "$guest/examples/"
    chmod u+x "$guest/bin/avm-contract-build"
    (
      cd "$guest"
      export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=1.99.1
      CARGO="$(rustup which --toolchain 1.99.1 cargo)" RUSTC="$(rustup which --toolchain 1.99.1 rustc)" \
        bin/avm-contract-build build --manifest-path "$guest/examples/routing/Cargo.toml"
    )
    cp "$guest/examples/routing/target/avm/contract.wasm" "$out/"
    ;;
esac
build_stand
if [[ ${2:-} == --routes ]]; then
  "$target/debug/rattle-avm-stand" routes < "$out/source.json" > "$out/routes.json"
  "$target/debug/rattle-avm-stand" routes < "$out/source.json" > "$work/repeated.json"
  cmp "$out/routes.json" "$work/repeated.json"
  "${audit[@]}" --route-journal "$out/routes.json" > "$out/audit.json"
  cat "$out/audit.json"
elif [[ ${2:-} == --reserves ]]; then
  PYTHONPATH="$here" python3 -B "$work/stand/payments.py" "$target/debug/rattle-avm-stand" "$out" "$ref"
else
  if [[ ! -e $out/case.json ]]; then cp "$work/stand/case.json" "$out/"; fi
  python3 -B "$work/stand/check.py" "$target/debug/rattle-avm-stand" "$out" "${control[@]}"
fi
