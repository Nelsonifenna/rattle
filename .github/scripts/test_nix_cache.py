"""Exercise the Attic cache boundary without credentials or network access."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("nix-cache.sh")
STORE_A = "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-a"
STORE_B = "/nix/store/1123456789abcdfghijklmnpqrsvwxyz-b"


class NixCache(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.calls = self.root / "calls"
        self.envfile = self.root / "env"
        self.paths = self.root / "paths"
        self.paths.write_text(f"{STORE_A}\n{STORE_B}\n")
        bash = shutil.which("bash")
        if bash is None:
            raise RuntimeError("bash is required for the Nix cache tests")

        nix = self.bin / "nix"
        nix.write_text(
            f"#!{bash}\n"
            "printf 'nix %s\\n' \"$*\" >> \"$CALLS\"\n"
            "[[ $1 == path-info && $2 == --json ]] || exit 7\n"
            f"if [[ ${{NIX_MISMATCH:-}} == true ]]; then printf '{{\"{STORE_A}\":{{}}}}'; else printf '{{\"{STORE_A}\":{{}},\"{STORE_B}\":{{}}}}'; fi\n"
        )
        attic = self.bin / "attic"
        attic.write_text(
            f"#!{bash}\n"
            "if [[ $1 == login ]]; then\n"
            "  [[ $4 == \"$SECRET\" ]] || exit 9\n"
            "  printf 'login %s %s <secret>\\n' \"$2\" \"$3\" >> \"$CALLS\"\n"
            "elif [[ $1 == push ]]; then\n"
            "  printf 'push %s\\n' \"$*\" >> \"$CALLS\"\n"
            "else exit 8; fi\n"
        )
        for executable in (nix, attic):
            executable.chmod(0o755)
        self.base = dict(
            PATH=f"{self.bin}:{os.environ['PATH']}",
            CALLS=str(self.calls),
            SECRET="test-secret-token",
            ATTIC_TOKEN="test-secret-token",
            GITHUB_ACTIONS="true",
            GITHUB_REPOSITORY="ever-guild/rattle",
            GITHUB_EVENT_NAME="push",
            GITHUB_REF="refs/heads/main",
            GITHUB_REF_PROTECTED="true",
            GITHUB_WORKFLOW_REF="ever-guild/rattle/.github/workflows/checks.yml@refs/heads/main",
            GITHUB_SHA="0123456789abcdef0123456789abcdef01234567",
            GITHUB_RUN_ID="12",
            GITHUB_RUN_ATTEMPT="1",
            NIX_CONFIG="experimental-features = nix-command flakes\nsandbox = true\n",
            CI_NIX_GATE_VERDICT="verified",
            RATTLE_ATTIC_SERVER="trusted",
            RATTLE_ATTIC_CACHE="main",
            RATTLE_ATTIC_ENDPOINT="https://attic.example.org",
            RATTLE_ATTIC_SUBSTITUTER="https://attic.example.org/main",
            RATTLE_ATTIC_PUBLIC_KEY="main:0123456789abcdef+/=",
            RATTLE_NIX_VERIFIED_PATHS=str(self.paths),
            GITHUB_ENV=str(self.envfile),
            RUNNER_TEMP=str(self.root),
        )

    def tearDown(self):
        self.tmp.cleanup()

    def call_script(self, *args, **changes):
        return subprocess.run(
            ["bash", str(SCRIPT), *args],
            env=dict(self.base, **changes),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )

    def test_read_exports_only_public_signed_configuration(self):
        result = self.call_script("read")
        self.assertEqual(result.returncode, 0, result.stderr)
        output = self.envfile.read_text()
        self.assertIn("extra-substituters = https://attic.example.org/main", output)
        self.assertIn("extra-trusted-public-keys = main:0123456789abcdef+/=", output)
        self.assertIn("NIX_CONFIG<<RATTLE_NIX_CACHE_CONFIG\nexperimental-features = nix-command flakes\nsandbox = true\n", output)
        self.assertTrue(output.endswith("RATTLE_NIX_CACHE_CONFIG\n"))
        self.assertIn("require-sigs = true", output)
        self.assertNotIn("test-secret-token", output)

    def test_read_rejects_http_or_injected_cache_settings(self):
        self.assertNotEqual(self.call_script("read", RATTLE_ATTIC_SUBSTITUTER="http://attic.example.org").returncode, 0)
        self.assertNotEqual(self.call_script("read", RATTLE_ATTIC_PUBLIC_KEY="bad\nrequire-sigs = false").returncode, 0)

    def test_publish_validates_store_paths_then_pushes(self):
        result = self.call_script("publish", str(self.paths))
        self.assertEqual(result.returncode, 0, result.stderr)
        calls = self.calls.read_text()
        self.assertIn("nix path-info --json", calls)
        self.assertIn("nix path-info --json --json-format 1", calls)
        self.assertIn("login trusted https://attic.example.org <secret>", calls)
        self.assertIn(f"push trusted:main {STORE_A} {STORE_B}", calls)
        self.assertNotIn("test-secret-token", result.stdout + result.stderr)

    def test_publish_refuses_untrusted_events_and_workflows(self):
        for env in (
            {"GITHUB_EVENT_NAME": "pull_request"},
            {"GITHUB_REF": "refs/heads/feature"},
            {"GITHUB_REF_PROTECTED": "false"},
            {"GITHUB_WORKFLOW_REF": "ever-guild/rattle/.github/workflows/nix-cache-publish.yml@refs/heads/main"},
            {"GITHUB_REPOSITORY": "fork/rattle"},
            {"CI_NIX_GATE_VERDICT": "failed"},
        ):
            with self.subTest(env=env):
                result = self.call_script("publish", str(self.paths), **env)
                self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.calls.exists())

    def test_publish_rejects_empty_duplicate_unsorted_and_malformed_paths(self):
        invalid = ["", f"{STORE_B}\n{STORE_A}\n", f"{STORE_A}\n{STORE_A}\n", f"{STORE_A}/subpath\n", "/tmp/out\n", f"{STORE_A}\n{STORE_B}"]
        for contents in invalid:
            with self.subTest(contents=contents):
                self.paths.write_text(contents)
                result = self.call_script("publish", str(self.paths))
                self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.calls.exists())

    def test_publish_rejects_incomplete_store_realization(self):
        result = self.call_script("publish", str(self.paths), NIX_MISMATCH="true")
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("login", self.calls.read_text())

    def test_publish_rejects_missing_secret_and_symlink_paths_file(self):
        self.assertNotEqual(self.call_script("publish", str(self.paths), ATTIC_TOKEN="").returncode, 0)
        alias = self.root / "paths-link"
        alias.symlink_to(self.paths)
        self.assertNotEqual(self.call_script("publish", str(alias)).returncode, 0)
        self.assertFalse(self.calls.exists())


if __name__ == "__main__":
    unittest.main()
