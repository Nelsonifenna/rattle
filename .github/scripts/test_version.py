import json
import os
import subprocess
import unittest
from pathlib import Path
from textwrap import dedent
from unittest.mock import patch

from version import select, select_for_checkout


class VersionTest(unittest.TestCase):
    def test_allow_untagged_builds_and_the_exact_alpha_release(self):
        workflow = (Path(__file__).parents[1] / "workflows" / "release.yml").read_text()
        validation = workflow.split("- name: Validate build inputs", 1)[1]
        inputs, lines = validation.split("run: |\n", 1)
        self.assertIn("CHANNEL: ${{ inputs.channel }}", inputs)
        self.assertIn("CORE: ${{ inputs.version }}", inputs)
        self.assertIn("EXPECTED: ${{ inputs.expected }}", inputs)
        script = dedent(lines.split("\n      - ", 1)[0])
        alpha = "1.0.0-alpha.3"
        for channel, core, tag, allowed in (
            ("build", "1.0.0", "", True),
            ("build", "1.0.0", alpha, False),
            ("alpha", "1.0.0", alpha, True),
            ("alpha", "1.0.0", "", False),
            ("alpha", "1.0.0", "1.0.0-alpha.3.preview.0", False),
            ("alpha", "1.0.0", "1.0.0-alpha.4", False),
            ("alpha", "1.0.1", alpha, False),
            ("beta", "1.0.0", "1.0.0-beta.0", False),
            ("stable", "1.0.0", "1.0.0", False),
        ):
            with self.subTest(channel=channel, core=core, tag=tag):
                result = subprocess.run(
                    ["bash", "-euc", script], capture_output=True, text=True,
                    env={"PATH": os.environ["PATH"], "CHANNEL": channel, "CORE": core, "EXPECTED": tag,
                         "SOURCE": "github", "RUN": "", "STAGE1": ""})
                self.assertEqual(result.returncode, 0 if allowed else 1, result.stderr)
                if not allowed:
                    self.assertIn("::error::", result.stdout)

        for run, channel, source, full, allowed in (
            ("42", "alpha", "auto", "false", True),
            ("42", "build", "auto", "false", False),
            ("42", "alpha", "auto", "true", False),
            ("42", "alpha", "github", "false", False),
            ("../42", "alpha", "auto", "false", False),
        ):
            with self.subTest(candidate=run, channel=channel, source=source, full=full):
                result = subprocess.run(
                    ["bash", "-euc", script], capture_output=True, text=True,
                    env={"PATH": os.environ["PATH"], "CHANNEL": channel, "CORE": "1.0.0", "EXPECTED": alpha if channel == "alpha" else "",
                         "SOURCE": source, "RUN": "", "STAGE1": "", "CANDIDATE_RUN": run, "FULL": full})
                self.assertEqual(result.returncode == 0, allowed, result.stderr)

        publish = workflow.split("\n  publish:\n", 1)[1].split("    runs-on:", 1)[0]
        self.assertIn("inputs.channel == 'alpha' && needs.prepare.outputs.tag == '1.0.0-alpha.3'", publish)
        self.assertIn("github.ref == 'refs/heads/main'", publish)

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
