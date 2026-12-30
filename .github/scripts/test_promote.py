"""Exercise release promotion offline with a fake GitHub CLI."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class PromoteTest(unittest.TestCase):
    def promote(self, *, reject="", missing="", origin=None, evidence_run="42", **changes):
        root = Path(__file__).resolve().parents[2]
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            (work / "docs").symlink_to(root / "docs")
            sha = "a" * 40
            run = dict(id=42, head_repository=dict(full_name="owner/repo"), head_sha=sha,
                       head_branch="main", event="workflow_dispatch", path=".github/workflows/release.yml",
                       display_title="Build", status="completed", conclusion="success")
            gh = work / "gh"
            bash = shutil.which("bash")
            if bash is None:
                raise RuntimeError("bash is required for the promotion tests")
            gh.write_text(f"#!{bash}\n" + """set -eu
case "$1" in
  api) echo "$RUN" ;;
  run)
    dir=${!#}
    mkdir -p "$dir"
    case "$dir" in
      */compiler) touch "$dir"/{rattle-linux-x86_64.tar.gz,SHA256SUMS} ;;
      */tolk)
        touch "$dir"/{rattle-tolk-linux-x86_64.tar.gz,SHA256SUMS.tolk,rattle-wasm-linux-x86_64.tar.gz,SHA256SUMS.wasm}
        echo "$SUMMARY" | tee "$dir/verification-summary.json" > "$dir/wasm-summary.json" ;;
      */full-provenance) test -z "$MISSING"; touch "$dir/provenance.json" ;;
      *) exit 1 ;;
    esac ;;
  attestation)
    test "$2" = verify && test -f "$3" && test "$4" = --bundle && test -f "$5" || exit 1
    test "${3##*/}" != "$REJECT"
    echo "${3##*/}" >> verified ;;
  *) exit 1 ;;
esac
""")
            gh.chmod(0o700)
            env = dict(os.environ, PATH=tmp + os.pathsep + os.environ["PATH"], CANDIDATE_RUN="42",
                       RUN=json.dumps(run | changes), GITHUB_SHA=sha, GITHUB_REPOSITORY="owner/repo",
                       GITHUB_SERVER_URL="https://github.com", GITHUB_STEP_SUMMARY=str(work / "summary"),
                       REJECT=reject, MISSING=missing, SUMMARY=json.dumps({"extendedChecks": {
                           "executedAt": origin or sha, "run": evidence_run, "suites": ["snapshot"],
                           "passed": ["integration", "linked", "finite", "orders", "execution", "counter"]}}))
            proc = subprocess.run(["bash", root / ".github/scripts/promote.sh"], cwd=tmp,
                                  env=env, text=True, capture_output=True)
            if proc.returncode == 0:
                self.assertEqual(len(set((work / "verified").read_text().splitlines())), 8)
            return proc

    def test_exact_build(self):
        result = self.promote()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_reject_incomplete_or_unrelated_builds(self):
        for change in (dict(evidence_run="41"), dict(id=41), dict(head_sha="b" * 40), dict(head_branch="topic"),
                       dict(conclusion="cancelled"), dict(display_title="alpha"), dict(missing="yes"),
                       dict(origin="b" * 40), dict(reject="wasm-summary.json"), dict(path="other.yml")):
            with self.subTest(change=change):
                self.assertNotEqual(self.promote(**change).returncode, 0)
