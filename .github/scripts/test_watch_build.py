import json
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

from watch_build import find_run, stage_status


class WatchTest(unittest.TestCase):
    def setUp(self):
        self.repo = "owner/builder"
        self.pin = "a" * 40
        self.title = f"Rattle {'b' * 40} × 5 · Release 123-2"
        self.run = dict(id=14, repository=dict(private=True, full_name=self.repo, id=1),
                        head_repository=dict(id=1), head_branch="main", head_sha=self.pin,
                        path=".github/workflows/build.yml", event="workflow_dispatch",
                        display_title=self.title)

    def test_exact_attempt_only(self):
        for change in (dict(head_sha="c" * 40), dict(display_title=self.title[:-1]+"1"),
                       dict(event="pull_request"), dict(head_branch="other")):
            with self.subTest(change):
                run = dict(self.run, **change)
                self.assertEqual(find_run([run], self.repo, self.pin, self.title), "")
        self.assertEqual(find_run([self.run], self.repo, self.pin, self.title), "14")

    def test_progress(self):
        job = dict(status="in_progress", steps=[
            dict(status="completed", conclusion="success", name="check"),
            dict(status="in_progress", conclusion=None, name="build")])
        self.assertEqual(stage_status("check", job), ("build", True))
        self.assertEqual(stage_status("build", job), ("build", False))

    def test_only_owner_dispatch_on_public_main(self):
        config = json.dumps(dict(owner="owner", pin=self.pin, id=1))
        script = Path(__file__).resolve().parents[1] / "runner/bridge.py"
        with patch.object(Path, "read_text", side_effect=[config, "boot"]):
            bridge = runpy.run_path(str(script))
        owner = dict(login="owner")
        repo = dict(full_name="ever-guild/rattle", id=1503808732)
        run = dict(self.run, actor=owner, triggering_actor=owner, repository=repo,
                   head_repository=repo, status="in_progress", path=".github/workflows/release.yml")
        self.assertTrue(bridge["approved"](run))
        for change in (dict(actor=dict(login="other")), dict(triggering_actor=dict(login="other")),
                       dict(event="pull_request"), dict(status="completed"), dict(head_branch="dev"),
                       dict(path=".github/workflows/checks.yml")):
            self.assertFalse(bridge["approved"](dict(run, **change)))
