#!/usr/bin/env bash
# Exercise the real two-process orchestration with disposable fake tools.
# No SDK, contract build, network access, or modified production check is used.
set -euo pipefail

if [[ $# != 1 || ! -f $1 ]]; then
  printf 'usage: %s PATH/TO/avm-metered.sh\n' "$0" >&2
  exit 2
fi

python3 - "$1" <<'PY'
from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

source = Path(sys.argv[1]).resolve()
if not __debug__:
    raise SystemExit("These checks require Python assertions")
bash = shutil.which("bash")
assert bash is not None
cases = {
    "success": ({"TEST_OLD_DELAY": "0.15", "TEST_NEW_DELAY": "0.15"}, 0),
    "old-late": ({"TEST_OLD_DELAY": "0.55", "TEST_NEW_DELAY": "0.05"}, 0),
    "new-late": ({"TEST_OLD_DELAY": "0.05", "TEST_NEW_DELAY": "0.55"}, 0),
    "old-fails": ({"TEST_OLD_DELAY": "0.05", "TEST_NEW_DELAY": "0.55",
                    "TEST_FAIL_VERSION": "0.7.4"}, 17),
    "new-fails": ({"TEST_OLD_DELAY": "0.55", "TEST_NEW_DELAY": "0.05",
                    "TEST_FAIL_VERSION": "0.7.7"}, 17),
}


def write(path: Path, text: str, mode: int = 0o644) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.replace("#!/usr/bin/env bash", "#!" + bash))
    path.chmod(mode)


def assert_case(name: str, extra: dict[str, str], expected_status: int) -> None:
    with tempfile.TemporaryDirectory(prefix="rattle-metered-test-") as temporary:
        root = Path(temporary)
        repo = root / "repo"
        acceptance = repo / "tools/contracts/acceptance"
        sdk_old = root / "sdk074"
        sdk_new = root / "sdk077"
        out = root / "result"
        tempdir = root / "temporary"
        events = root / "events.log"
        shim = root / "bin"
        shim.mkdir()
        tempdir.mkdir()
        acceptance.mkdir(parents=True)
        shutil.copy2(source, acceptance / "avm-metered.sh")

        # SDK fixture contents are intentionally synthetic. The checksum shim
        # accepts only `--check`, isolating orchestration from SDK provenance.
        for sdk in (sdk_old, sdk_new):
            write(sdk / "profiles/wasmtime-release-profile.v1", "fixture profile\n")
            write(sdk / "SHA256SUMS", "fixture checksum manifest\n")
            write(sdk / "bin/avm-local-stand", '''#!/usr/bin/env bash
set -euo pipefail
exit 0
''', 0o755)

        write(shim / "sha256sum", '''#!/usr/bin/env bash
set -euo pipefail
# The manifest is synthetic, so bypass only these production SDK digest checks.
case "$*" in
    --check) cat >/dev/null ;;
    "--quiet --check SHA256SUMS") test -s SHA256SUMS ;;
    *) exit 2 ;;
esac
''', 0o755)
        write(shim / "python3", '''#!/usr/bin/env bash
set -euo pipefail
if [[ ${1:-} == -B && ${2:-} == -c ]]; then
  exit 0
fi
exec "$TEST_REAL_PYTHON" "$@"
''', 0o755)

        write(acceptance / "metered-guest.sh", '''#!/usr/bin/env bash
set -euo pipefail
dir=$1/examples/metered/target/avm
mkdir -p "$dir"
printf 'guest\n' > "$dir/contract.wasm"
printf 'descriptor\n' > "$dir/contract.descriptor"
printf 'acab\n' > "$dir/contract.acab"
printf 'provenance\n' > "$1/examples/metered/target/avm-build-provenance.txt"
''', 0o755)
        write(repo / "tools/contracts/target/debug/rattle-contract", '''#!/usr/bin/env bash
set -euo pipefail
[[ $1 == inspect || $1 == audit ]]
printf '{}\\n'
''', 0o755)
        write(acceptance / "meter_stand.py", '''import os
from pathlib import Path
import sys
import time

sdk, _out, destination = sys.argv[1:]
version = "0.7.4" if "sdk074" in sdk else "0.7.7"
events = Path(os.environ["TEST_EVENTS"])
with events.open("a") as f:
    f.write(f"start:{version}\\n")
time.sleep(float(os.environ.get("TEST_" + ("OLD" if version == "0.7.4" else "NEW") + "_DELAY", "0")))
if os.environ.get("TEST_FAIL_VERSION") == version:
    with events.open("a") as f:
        f.write(f"fail:{version}\\n")
    raise SystemExit(17)
Path(destination).mkdir(parents=True, exist_ok=True)
with events.open("a") as f:
    f.write(f"done:{version}\\n")
''')
        write(acceptance / "meter_vectors.py", '''print("[]")
''')
        write(acceptance / "meter_check.py", '''import os
from pathlib import Path

with Path(os.environ["TEST_EVENTS"]).open("a") as f:
    f.write("compare\\n")
print('{"status":"pass"}')
''')

        env = os.environ.copy()
        env.update({
            "PATH": str(shim) + os.pathsep + env["PATH"],
            "SDK_SOURCE": str(sdk_new),
            "SDK_074": str(sdk_old),
            "WC_DRIVER": str(repo / "tools/contracts/target/debug/rattle-contract"),
            "TMPDIR": str(tempdir),
            "TEST_EVENTS": str(events),
            "TEST_REAL_PYTHON": sys.executable,
            **extra,
        })
        started = time.monotonic()
        result = subprocess.run(
            ["bash", str(acceptance / "avm-metered.sh"), str(out)],
            env=env,
            cwd=root,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=30,
        )
        elapsed = time.monotonic() - started
        assert result.returncode == expected_status, (
            f"{name}: expected status {expected_status}, got {result.returncode}\\n"
            f"stdout:\\n{result.stdout}\\nstderr:\\n{result.stderr}"
        )
        rows = events.read_text().splitlines() if events.exists() else []
        starts = [row for row in rows if row.startswith("start:")]
        finishes = [row for row in rows if row.startswith("done:")]
        assert set(starts) == {"start:0.7.4", "start:0.7.7"}, (name, rows)
        assert not list(tempdir.iterdir()), f"{name}: temporary replay work was not removed"
        assert out.is_dir(), f"{name}: output directory is missing"
        assert len(finishes) == (1 if expected_status else 2), (name, rows)
        compare_count = rows.count("compare")
        assert compare_count == (1 if expected_status == 0 else 0), (name, rows)
        if expected_status:
            late = "0.7.7" if "old-fails" in name else "0.7.4"
            assert f"done:{late}" in rows, f"{name}: second child was not awaited: {rows}"
            assert elapsed >= 0.48, f"{name}: returned before the healthy child finished"
        else:
            assert rows.index("compare") > max(rows.index("done:0.7.4"), rows.index("done:0.7.7")), rows
            if name == "old-late":
                assert rows.index("done:0.7.4") > rows.index("done:0.7.7"), rows
            if name == "new-late":
                assert rows.index("done:0.7.7") > rows.index("done:0.7.4"), rows


for case, (settings, status) in cases.items():
    assert_case(case, settings, status)
    print(f"PASS {case}")
print(f"PASS all {len(cases)} metered orchestration cases")
PY
