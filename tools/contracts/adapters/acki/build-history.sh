#!/usr/bin/env bash
# Build the SDK block reader once. Only the driver supplies review inputs at runtime.
set -euo pipefail
umask 077
if (( $# != 1 )) || [[ -e "$1" || -L "$1" ]]; then
  echo "usage: $0 NEW_EXECUTABLE" >&2
  exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
sdk=$(realpath -e "${SDK_SOURCE:?Set SDK_SOURCE to AVM SDK 0.7.7}")
out=$(realpath -m "$1")
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
python3 - "$sdk" "$here/history.rs" <<'PY'
import hashlib
from pathlib import Path
import sys

sdk = Path(sys.argv[1])
manifest = (sdk / "SHA256SUMS").read_bytes()
if hashlib.sha256(manifest).hexdigest() != "c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff":
    raise SystemExit("Expected the AVM SDK 0.7.7 checksum manifest")
# Copy only pinned build inputs. Ignore other files in the SDK checkout.
for line in manifest.decode().splitlines():
    expected, name = line.split("  ", 1)
    if name.startswith(("host/", "profiles/")):
        data = (sdk / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise SystemExit(f"SDK file differs: {name}")
        path = Path(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

base = Path("host/verification-tests")
source = base / "tests/real_blocks.rs"
text = source.read_text()
needle = 'fn fixture(name: &str) -> Vec<u8> {'
root = 'env!("CARGO_MANIFEST_DIR")'
if text.count(needle) != 1 or text.count(root) != 1:
    raise SystemExit("Unknown SDK fixture reader")
# Run the SDK tests from the build root. Embedding the random work path changes
# the executable digest on every rebuild and prevents offline replay.
text = text.replace(root, '"host/verification-tests"')
text = text.replace(needle, needle + """
    if name == "../../../profiles/wasmtime-release-profile.v1" {
        return include_bytes!("../../../profiles/wasmtime-release-profile.v1").to_vec();
    }
    if name.starts_with("review/") {
        let root = std::env::var_os("WC_HISTORY_INPUT").expect("history input");
        return std::fs::read(PathBuf::from(root).join(name)).expect("staged input");
    }""")
source.write_text(text + '\n#[path = "wc/history.rs"]\nmod wc;\n')
extension = source.parent / "wc/history.rs"
extension.parent.mkdir()
extension.write_bytes(Path(sys.argv[2]).read_bytes())

# Reuse the versions already locked in the SDK workspace.
manifest = base / "Cargo.toml"
lock = Path("host/Cargo.lock")
head, package = lock.read_text().split('name = "avm-host-verification-tests"', 1)
for name, before in [("avm-account-codec", "avm-block"), ("avm-event-binary-codec", "avm-event-capnp-codec")]:
    with manifest.open("a") as out:
        out.write(f'\n{name} = {{ path = "../node/libs/{name}" }}\n')
    package = package.replace(f' "{before}",', f' "{name}",\n "{before}",', 1)
with manifest.open("a") as out:
    out.write('sha2 = "=0.10.9"\n')
package = package.replace(' "serde_json",', ' "serde_json",\n "sha2",', 1)
lock.write_text(head + 'name = "avm-host-verification-tests"' + package)
PY
export CARGO_TARGET_DIR="$work/target" CARGO_INCREMENTAL=0 CARGO_PROFILE_TEST_DEBUG=0
export WC_HISTORY_SOURCE_SHA256 WC_HISTORY_BUILDER_SHA256
WC_HISTORY_SOURCE_SHA256=$(sha256sum host/verification-tests/tests/wc/history.rs | cut -d' ' -f1)
WC_HISTORY_BUILDER_SHA256=$(sha256sum "$here/build-history.sh" | cut -d' ' -f1)
cargo +1.98.0 test --offline --locked --manifest-path host/Cargo.toml \
  --package avm-host-verification-tests --test real_blocks --no-run --message-format=json > build.json
runner=$(jq -ers '[.[] | select(.reason=="compiler-artifact" and .target.name=="real_blocks")
  | .executable | strings] | if length==1 then .[0] else error("Expected one SDK test binary") end' build.json)
prlimit --as=2147483648 --cpu=90 -- "$runner" --skip wc::wc_event_membership >&2
python3 - "$runner" "$out" <<'PY'
from pathlib import Path
import os
import shutil
import sys
with Path(sys.argv[1]).open('rb') as source, Path(sys.argv[2]).open('xb') as target:
    shutil.copyfileobj(source, target)
    os.fchmod(target.fileno(), 0o500)
PY
sha256sum "$out"
