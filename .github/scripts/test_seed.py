import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from seed import fetch, plan


class SeedTest(unittest.TestCase):
    def test_ineligible(self):
        for tag in ("1.0.0-alpha.0", "main", "1.0.0\n", "--help", "1.0.0^{tree}"):
            self.assertIsNone(plan(tag))

    def test_compiler_inputs(self):
        with tempfile.TemporaryDirectory() as work:
            previous = os.getcwd()
            try:
                os.chdir(work)
                def git(*args):
                    return subprocess.check_output(
                        ["git", "-c", "user.name=Test", "-c", "user.email=test@example.org",
                         "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", *args],
                        text=True).strip()

                git("init", "--quiet")
                git("commit", "-qm", "base", "--allow-empty")
                tag = "1.0.0-alpha.1"
                git("tag", tag)
                head = git("rev-parse", "HEAD")
                Path("README.md").touch()
                git("add", "README.md")
                git("commit", "-qm", "docs")
                self.assertEqual(plan(tag), (head, "reuse"))
                git("tag", "1.0.0-beta.0", head)
                self.assertEqual(plan("1.0.0-beta.0"), (head, "reuse"))
                for tree in ["antt", "rattle", "x86-model"]:
                    Path(tree).mkdir()
                    (Path(tree) / "source").touch()
                    git("add", tree)
                    git("commit", "-qm", tree)
                    self.assertEqual(plan(tag), (head, "bootstrap"))
                    changed = git("rev-parse", "HEAD")
                    git("checkout", "-q", "--detach", head)
                git("tag", "1.0.0-alpha.2", changed)
                self.assertIsNone(plan("1.0.0-alpha.2"))
            finally:
                os.chdir(previous)

    @patch("seed.verify")
    @patch("seed.subprocess.run")
    def test_both_attestations_required_before_extraction(self, run, verify):
        with tempfile.TemporaryDirectory() as work:
            for index in (1, 2):
                run.reset_mock()
                folder = Path(work) / str(index)
                run.side_effect = [None] * index + [subprocess.CalledProcessError(1, "gh")]
                with self.assertRaises(subprocess.CalledProcessError):
                    fetch("owner/repo", "1.0.0-alpha.1", "a" * 40, folder)
                for call in run.call_args_list[1:]:
                    args = call.args[0]
                    self.assertEqual(args[:3], ["gh", "attestation", "verify"])
                    self.assertIn("owner/repo/.github/workflows/release.yml", args)
                    self.assertIn("refs/heads/main", args)
                    self.assertIn("a" * 40, args)
                    self.assertIn("--deny-self-hosted-runners", args)
                    self.assertTrue(call.kwargs["check"])
                verify.assert_not_called()
                self.assertFalse((folder / "rattle").exists())
