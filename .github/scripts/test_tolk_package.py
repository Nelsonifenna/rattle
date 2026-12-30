"""Exercise Tolk package dispatch using tiny archives and reporting stand-ins."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github/scripts/tolk-package.sh"


class TolkPackageTests(unittest.TestCase):
    def run_package(self, *args, release=False, fail="", wrong_digest=False):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name in ("bin", "docs", "incoming", "tools/tolk/tests/compat",
                         ".github/scripts", "extended-checks"):
                (root / name).mkdir(parents=True)
            shutil.copyfile(ROOT / "docs/install", root / "docs/install")
            revision = "a" * 40
            (root / "incoming/REVISION").write_text(revision + "\n")
            (root / "incoming/rattle").write_bytes(b"fixture compiler")
            subprocess.run(["bash", "-ec", """
                tar -czf rattle-linux-x86_64.tar.gz REVISION rattle
                sha256sum rattle-linux-x86_64.tar.gz > SHA256SUMS
            """], cwd=root / "incoming", check=True)

            def program(name, text):
                path = root / name
                path.write_text(f"#!{shutil.which('bash')}\nset -euo pipefail\n" + text)
                path.chmod(0o700)

            program("bin/git", """
                case "$*" in
                    'rev-parse HEAD') echo "$GITHUB_SHA" ;;
                    "archive $GITHUB_SHA") tar -cf - --files-from /dev/null ;;
                    *) exit 2 ;;
                esac
            """)
            program("tools/tolk/package.sh", """
                mkdir -p "$1/install" "$2"
                cp "$1/source/rattle/build/REVISION" "$1/install"
                tar -C "$1/install" -czf "$2/rattle-tolk-linux-x86_64.tar.gz" .
                (cd "$2" && sha256sum rattle-tolk-linux-x86_64.tar.gz > SHA256SUMS.tolk)
            """)
            program("tools/tolk/tests/compat/installer.sh", """
                source docs/install
                if (($#)); then verify_pair "$1" "$2"; fi
            """)
            program("bin/npm", """
                [[ "$*" == "--prefix tools/tolk run acceptance" ]]
                cd tools/tolk
                node tests/acceptance.ts
            """)
            program("bin/node", """
                case "$1" in
                    tests/acceptance.ts)
                        echo acceptance >> "$RUNNER_TEMP/executed"
                        [[ $FAIL != acceptance ]]
                        jq -n --arg rev "$GITHUB_SHA" --arg c "$(cut -d' ' -f1 ../../incoming/SHA256SUMS)" \\
                            --arg t "$(cut -d' ' -f1 ../../candidate/SHA256SUMS.tolk)" '{
                            revision:$rev,status:"pass",skipped:[],archives:{compiler:$c,tool:$t},
                            tests:([range(1;21)|{key:("T"+(if . < 10 then "0" else "" end)+tostring),
                                value:{status:"pass"}}]|from_entries)
                        }' > verification-summary.json ;;
                    tests/compat/settlement.ts)
                        echo accounting >> "$RUNNER_TEMP/executed"
                        [[ $FAIL != accounting ]]
                        digest=$(sha256sum < "$RATTLE_TOLK_HOME/../source/rattle/build/rattle")
                        if [[ $WRONG_DIGEST == yes ]]; then digest=wrong; fi
                        jq -n --arg rev "$GITHUB_SHA" --arg hash "${digest%% *}" \\
                            '{packaged:true,revision:$rev,compiler:$hash,status:"pass"}' > accounting-summary.json ;;
                    *) exit 2 ;;
                esac
            """)
            (root / ".github/scripts/release_evidence.py").write_text("print('reuse')\n")
            (root / "extended-checks/tolk.json").write_text("{}")
            (root / "executed").touch()
            output = root / "outputs"
            output.touch()
            env = dict(os.environ, GITHUB_SHA=revision, GITHUB_OUTPUT=str(output),
                       RUNNER_TEMP=temp, TMPDIR=temp, PATH=str(root / "bin") + os.pathsep + os.environ["PATH"],
                       RECORD_RELEASE_CHECKS="true" if release else "false", FAIL=fail,
                       WRONG_DIGEST="yes" if wrong_digest else "no")
            result = subprocess.run(["bash", SCRIPT, *args], cwd=temp, env=env,
                                    capture_output=True, text=True)
            if result.returncode:
                self.assertEqual(output.read_text(), "")
            return result, (root / "executed").read_text().splitlines(), output.read_text()

    def test_exact_selection(self):
        for acceptance, accounting in ((True, False), (False, True), (True, True)):
            with self.subTest(acceptance=acceptance, accounting=accounting):
                result, ran, outputs = self.run_package("--checks", str(acceptance).lower(),
                                                       str(accounting).lower())
                self.assertEqual(result.returncode, 0, result.stderr)
                suites = {"acceptance": acceptance, "accounting": accounting}
                self.assertEqual(ran, [key for key, active in suites.items() if active])
                self.assertEqual(outputs, "".join(f"{key}={'success' if active else 'skipped'}\n"
                                                  for key, active in suites.items()))

    def test_failure_or_unrelated_compiler_blocks_receipt(self):
        for options in (dict(fail="acceptance"), dict(fail="accounting"), dict(wrong_digest=True)):
            with self.subTest(options=options):
                result, _, _ = self.run_package("--checks", "true", "true", **options)
                self.assertNotEqual(result.returncode, 0)

    def test_empty_invalid_or_partial_release_selection_fails_before_execution(self):
        for args, release in ((("false", "false"), False), (("unknown", "true"), False),
                              (("true",), False), (("true", "false"), True)):
            result, ran, _ = self.run_package("--checks", *args, release=release)
            self.assertEqual((result.returncode, ran), (2, []))

    def test_release_still_requires_both_suites(self):
        result, ran, outputs = self.run_package(release=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(ran, ["acceptance", "accounting"])
        self.assertEqual(outputs, "")
