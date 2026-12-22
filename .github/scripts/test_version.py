import json
import subprocess
import unittest
from pathlib import Path
from textwrap import dedent
from unittest.mock import patch

from version import select, select_for_checkout


class VersionTest(unittest.TestCase):
    def test_only_untagged_builds_can_pass_the_wasm_gate(self):
        workflow = Path(__file__).parents[1] / "workflows" / "release.yml"
        validation = workflow.read_text().split("- name: Validate build inputs", 1)[1]
        script = dedent(validation.split("run: |\n", 1)[1].split("\n      - ", 1)[0])
        for channel in ("build", "alpha", "beta", "stable"):
            with self.subTest(channel=channel):
                result = subprocess.run(
                    ["bash", "-ec", script], capture_output=True, text=True,
                    env={"CHANNEL": channel, "SOURCE": "github", "RUN": "", "STAGE1": ""})
                self.assertEqual(result.returncode, 0 if channel == "build" else 1)
                if channel != "build":
                    self.assertIn("Publication blocked", result.stdout)

    def test_alpha(self):
        tags = ["1.0.1-alpha.9", "1.0.0-alpha.01", "1.0.0-rc.3"]
        self.assertEqual(select("alpha", "1.0.0", tags), "1.0.0-alpha.0")
        tags.append("1.0.0-alpha.0")
        self.assertEqual(select("alpha", "1.0.0", tags), "1.0.0-alpha.1")
        tags += ["1.0.0-alpha.11", "1.0.0-alpha.9"]
        self.assertEqual(select("alpha", "1.0.0", tags), "1.0.0-alpha.12")

    def test_stable(self):
        for tags in [[], ["1.0.0-alpha.0"]]:
            with self.assertRaises(ValueError):
                select("stable", "1.0.0", tags)
            self.assertEqual(select("stable", "1.0.1", tags), "1.0.1")

    def test_invalid(self):
        for channel in ["alpha", "stable"]:
            for core in ["1", "1.00.0", "v1.0.0", "1.0.0-rc.1", "1.0.0\n", "1.0.0"]:
                with self.assertRaises(ValueError):
                    select(channel, core, ["1.0.0"])

    def test_channels(self):
        tags = ["1.0.0-alpha.9"]
        self.assertEqual(select("build", "1.0.0", tags), "")
        for channel, expected in [("alpha", "1.0.0-alpha.10"), ("beta", "1.0.0-beta.0"),
                                  ("beta", "1.0.0-beta.1"), ("stable", "1.0.0")]:
            self.assertEqual(select(channel, "1.0.0", tags, expected, True), expected)
            tags.append(expected)
            with self.assertRaises(ValueError):
                select(channel, "1.0.0", tags, expected, True)
        for channel in ["alpha", "beta", "stable"]:
            with self.assertRaises(ValueError):
                select(channel, "1.0.0", tags, beta_ready=True)

    def test_exact_candidate(self):
        tags = ["1.0.0-alpha.1"]
        self.assertEqual(select("alpha", "1.0.0", tags, "1.0.0-alpha.2"), "1.0.0-alpha.2")
        for expected in ["", "1.0.0-alpha.02", "1.0.0-alpha.3", "1.0.0-alpha.1"]:
            with self.assertRaises(ValueError):
                select("alpha", "1.0.0", tags, expected)
        for channel in ["alpha", "stable"]:
            with self.assertRaises(ValueError):
                select(channel, "1.0.0", ["1.0.0-beta.0"])


@patch.dict("os.environ", GITHUB_SHA="a" * 40, GITHUB_REPOSITORY="owner/repo")
class RetryTest(unittest.TestCase):
    def test_retry_after_tag_creation(self):
        for channel, previous, tag in [
            ("alpha", "1.0.0-alpha.1", "1.0.0-alpha.2"),
            ("beta", "1.0.0-beta.0", "1.0.0-beta.1"),
            ("stable", "1.0.0-beta.1", "1.0.0"),
        ]:
            pages = [[{"tag_name": previous, "draft": False}]]
            if channel == "alpha":
                pages.append([{"tag_name": tag, "draft": True}])
            with self.subTest(channel=channel), patch("version.subprocess.check_output") as output, \
                    patch("version.subprocess.run") as run:
                output.side_effect = [f"{previous}\n{tag}\n", "a" * 40, json.dumps(pages)]
                self.assertEqual(select_for_checkout(channel, "1.0.0", tag, True), tag)
                self.assertEqual(output.call_args_list[1].args[0],
                                 ["git", "show-ref", "--verify", "--hash", f"refs/tags/{tag}"])
                self.assertEqual(output.call_args.args[0],
                                 ["gh", "api", "--paginate", "--slurp", "repos/owner/repo/releases?per_page=100"])
                if channel == "alpha":
                    run.assert_called_once_with(
                        ["git", "merge-base", "--is-ancestor", "refs/tags/1.0.0-alpha.1", "HEAD"], check=True)

    @patch("version.subprocess.check_output")
    def test_reject_other_commit_or_published_release(self, output):
        tag = "1.0.0-beta.0"
        output.side_effect = [tag, "b" * 40]
        with self.assertRaisesRegex(ValueError, "tested commit"):
            select_for_checkout("beta", "1.0.0", tag, False)
        pages = [[{"tag_name": tag, "draft": True}], [{"tag_name": tag, "draft": False}]]
        output.side_effect = [tag, "a" * 40, json.dumps(pages)]
        with self.assertRaisesRegex(ValueError, "already published"):
            select_for_checkout("beta", "1.0.0", tag, False)

    @patch("version.subprocess.check_output")
    def test_retry_requires_release_lookup(self, output):
        tag = "1.0.0-beta.0"
        output.side_effect = [tag, "a" * 40, subprocess.CalledProcessError(1, "gh")]
        with self.assertRaises(subprocess.CalledProcessError):
            select_for_checkout("beta", "1.0.0", tag, False)

    @patch("version.subprocess.check_output")
    def test_retry_still_enforces_version_and_readiness(self, output):
        for channel, tag, other in [
            ("alpha", "1.0.0-alpha.1", "1.0.0-alpha.2"),
            ("alpha", "1.0.0-alpha.0", "1.0.0-beta.0"),
            ("beta", "1.0.0-beta.2", "1.0.0-beta.0"),
            ("stable", "1.0.0", "1.0.0-beta.1"),
        ]:
            output.side_effect = [f"{other}\n{tag}", "a" * 40, "[[]]"]
            with self.subTest(tag=tag, other=other), self.assertRaises(ValueError):
                select_for_checkout(channel, "1.0.0", tag, False)
