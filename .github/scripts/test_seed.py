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


class PriorBuildTest(unittest.TestCase):
    def setUp(self):
        self.run_info = dict(id=11, head_sha="a" * 40, path=".github/workflows/release.yml",
                             event="workflow_dispatch", head_branch="main", conclusion="success",
                             head_repository={"full_name": "owner/repo"})

    def choose(self, runs, artifacts, match=True, ancestor=True):
        from seed import previous
        def api(repo, path):
            if path.startswith("workflows/"):
                return {"workflow_runs": runs}
            return {"artifacts": artifacts[int(path.split("/")[1])]}
        with patch("seed.api", side_effect=api), patch("seed.inputs", return_value="key" if match else "other"), \
                patch("seed.subprocess.run") as git:
            git.return_value.returncode = 0 if ancestor else 1
            return previous("owner/repo", "99", "key", "stage1-match")

    def test_require_trusted_run_and_same_inputs(self):
        for change in (dict(id=99), dict(head_branch="dev"), dict(conclusion="failure"),
                       dict(event="pull_request"), dict(path="other.yml"), dict(head_repository=None),
                       dict(head_repository={"full_name": "fork/repo"})):
            self.assertIsNone(self.choose([self.run_info | change], {}))
        self.assertIsNone(self.choose([self.run_info], {}, match=False))
        self.assertIsNone(self.choose([self.run_info], {}, ancestor=False))
        self.assertIsNone(self.choose([self.run_info], {11: [dict(name="compiler", expired=True)]}))

    def test_resume_only_matching_checkpoint_and_prefer_finished_compiler(self):
        interrupted = self.run_info | dict(id=12, conclusion="cancelled")
        compiler = dict(name="compiler", expired=False)
        files = {12: [compiler, dict(name="stage1-wrong", expired=False)]}
        self.assertIsNone(self.choose([interrupted], files))
        files[12].append(dict(name="stage1-match", expired=False))
        self.assertEqual(self.choose([interrupted], files), ("stage1", 12, "a" * 40))
        files[11] = [compiler]
        self.assertEqual(self.choose([interrupted, self.run_info], files), ("compiler", 11, "a" * 40))

    @patch("seed.verify")
    @patch("seed.subprocess.run")
    def test_run_download_requires_attestation(self, run, verify):
        run.side_effect = [None, None, subprocess.CalledProcessError(1, "gh")]
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work) / "seed"
            with self.assertRaises(subprocess.CalledProcessError):
                fetch("owner/repo", "", "a" * 40, folder, "11")
            self.assertEqual(run.call_args_list[0].args[0][:4], ["gh", "run", "download", "11"])
            self.assertEqual([call.args[0][3].split("/")[-1] for call in run.call_args_list[1:]],
                             ["rattle-linux-x86_64.tar.gz", "SHA256SUMS"])
            verify.assert_not_called()
            self.assertFalse((folder / "rattle").exists())


class DispatchTest(unittest.TestCase):
    def test_compare_inputs_without_promoting_an_older_revision(self):
        from seed import matching_build
        head = "b" * 40
        run = dict(id=14, path=".github/workflows/release.yml", event="workflow_dispatch",
                   head_branch="main", display_title="Build", head_sha="a" * 40,
                   head_repository={"full_name": "owner/repo"}, status="completed", conclusion="success")
        files = [dict(name=name, expired=False) for name in ("compiler", "tolk")]
        with patch("seed.api", return_value={"artifacts": files}), patch("seed.subprocess.run") as git, \
                patch("seed.release_inputs", return_value=b"same") as inputs:
            git.return_value.returncode = 0
            def find(**changes):
                return matching_build("owner/repo", head, [run | changes])
            self.assertEqual(find(), run)
            self.assertIsNone(find(conclusion="cancelled"))
            self.assertIsNone(find(head_branch="other"))
            self.assertIsNone(find(head_repository=None))
            files[0]["expired"] = True
            self.assertIsNone(find())
            self.assertIsNotNone(find(status="in_progress", conclusion=None))
            inputs.side_effect = [b"new", b"old"]
            self.assertIsNone(find(status="in_progress", conclusion=None))
