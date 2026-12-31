"""State transitions for public documentation data and GitHub deployments."""

import hashlib
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from preview import publish as p


HEAD = "a" * 40
PR = {"number": 192, "state": "open",
      "base": {"ref": "main", "repo": {"id": 1, "full_name": p.REPO}},
      "head": {"ref": "guide", "repo": {"id": 2}, "sha": HEAD}}
CLOSED = dict(PR, state="closed")
NEWER = dict(PR, head=dict(PR["head"], sha="b" * 40))
RUN = {"id": 50, "event": "pull_request", "repository": PR["base"]["repo"],
       "head_sha": HEAD, "head_repository": {"id": 2}, "head_branch": "guide",
       "path": p.WORKFLOW, "pull_requests": [PR], "status": "completed", "conclusion": "success"}
NAME = "rattle-preview-192"
SITE = {"sha": HEAD, "run": 50, "digest": "1" * 64}
DEPLOY = {"id": 19, "sha": HEAD, "task": p.TASK, "environment": "docs-preview-192",
          "creator": {"login": "github-actions[bot]"}, "payload": SITE}


def archive():
    buffer = BytesIO()
    with ZipFile(buffer, "w") as bundle:
        bundle.writestr("index.html", "Welcome")
    return buffer.getvalue()


def artifact(data):
    return {"id": 36, "name": NAME, "expired": False, "size_in_bytes": len(data),
            "digest": "sha256:" + hashlib.sha256(data).hexdigest(),
            "workflow_run": {"id": 50, "head_sha": HEAD, "repository_id": 1, "head_repository_id": 2}}


class PublishedSources(unittest.TestCase):
    def test_select_latest_workflow_for_the_current_head(self):
        old = dict(RUN, id=44, path=".github/workflows/guide.yml")
        self.assertEqual(p.source_for(PR, [old]), (44, "rattle-guide"))
        self.assertEqual(p.source_for(PR, [old, RUN]), (50, NAME))
        for change in ({"status": "in_progress"}, {"conclusion": "failure"}, {"conclusion": "cancelled"}):
            self.assertIsNone(p.source_for(PR, [old, RUN, dict(RUN, id=55, **change)]))

    def test_exclude_wrong_producers_and_revisions(self):
        for change in ({"head_sha": "f" * 40}, {"event": "push"}, {"head_branch": "other"},
                       {"path": "other.yml"}, {"repository": {"full_name": "other/other"}},
                       {"pull_requests": [dict(PR, number=193)]}, {"head_repository": {"id": 3}}):
            self.assertIsNone(p.source_for(PR, [dict(RUN, **change)]))
        self.assertIsNone(p.source_for(CLOSED, [RUN]))
        self.assertIsNone(p.source_for(NEWER, [RUN]))
        self.assertEqual(p.source_for(PR, [dict(RUN, pull_requests=[])]), (50, NAME))

    @patch.object(p, "api")
    def test_download_digest_and_workflow_binding(self, api):
        data = archive()
        record = artifact(data)
        for change in ({"workflow_run": dict(record["workflow_run"], id=55)},
                       {"digest": "sha256:" + "0" * 64}, {"size_in_bytes": 100}, {"name": "other"}):
            api.side_effect = [{"artifacts": [dict(record, **change)]}, data]
            with self.assertRaises(p.PreviewBundleError):
                p.read_site(PR, 50, NAME)
        api.side_effect = [{"artifacts": [record]}, data]
        self.assertEqual(json.loads(p.read_site(PR, 50, NAME))["pr"], 192)
        api.side_effect = [{"artifacts": [dict(record, expired=True)]}]
        self.assertIsNone(p.read_site(PR, 50, NAME))

    @patch.object(p, "api")
    def test_recheck_head_during_assembly(self, api):
        data = archive()
        for current in (PR, CLOSED, NEWER):
            with TemporaryDirectory() as tmp:
                api.side_effect = [{"workflow_runs": [RUN]}, {"artifacts": [artifact(data)]},
                                   data, current]
                directory = Path(tmp) / "data"
                manifest = p.collect(directory, [PR])
                self.assertEqual(bool(manifest), current == PR)
                self.assertEqual(len(list(directory.iterdir())), int(current == PR))
                if current == PR:
                    body = (directory / f"192-{HEAD}.json").read_bytes()
                    self.assertEqual(manifest["192"]["digest"], hashlib.sha256(body).hexdigest())

    @patch.object(p, "api")
    def test_close_signal_followed_by_reopen_cannot_restore_an_old_archive(self, api):
        # A close also completes Documentation preview, but has no site of its own.
        # Reopening the same head must wait for the next build.
        signal = dict(RUN, id=51, pull_requests=[CLOSED])
        api.side_effect = [{"workflow_runs": [RUN, signal]}, {"artifacts": []}]
        with TemporaryDirectory() as tmp:
            self.assertEqual(p.collect(Path(tmp) / "data", [PR]), {})
        self.assertIn("actions/runs/51/artifacts?", api.call_args.args[0])
        self.assertEqual(p.source_for(PR, [RUN, signal, dict(RUN, id=52)]), (52, NAME))

    @patch.object(p, "api")
    def test_closed_pr_and_late_upload_converge(self, api):
        record = artifact(archive())
        api.return_value = {"artifacts": [record, record, dict(record, name="rattle-preview-217"),
                                          dict(record, name="rattle-guide"),
                                          dict(record, name="rattle-preview-125", expired=True)]}
        self.assertEqual(p.retired_previews([PR]), [217])
        self.assertEqual(p.retired_previews([]), [192, 217])
        self.assertEqual(p.retired_previews([NEWER]), [217])

    @patch.object(p, "api")
    def test_both_close_and_merge_remove_public_data_and_archives(self, api):
        for merged in (False, True):
            with self.subTest(merged=merged), TemporaryDirectory() as tmp:
                listing = {"artifacts": [artifact(archive())]}
                api.side_effect = [listing, listing, RUN, dict(CLOSED, merged=merged), None]
                directory = Path(tmp) / "new"
                self.assertEqual(p.collect(directory, []), {})
                self.assertEqual(list(directory.iterdir()), [])
                for number in p.retired_previews([]):
                    p.cleanup(number)
                api.assert_called_with("actions/artifacts/36", method="DELETE")

    @patch.object(p, "api")
    def test_cleanup_only_deletes_own_closed_preview_archives(self, api):
        record = artifact(archive())
        listing = {"artifacts": [record, dict(record, name="rattle-guide"), dict(record, expired=True)]}
        api.side_effect = [listing, RUN, CLOSED, None]
        p.cleanup(192)
        api.assert_called_with("actions/artifacts/36", method="DELETE")
        api.reset_mock()
        api.side_effect = [listing, RUN, PR]
        p.cleanup(192)
        self.assertFalse(any(c.kwargs for c in api.call_args_list))
        for unrelated in (dict(RUN, path="unrelated.yml"),
                          dict(RUN, pull_requests=[dict(PR, number=193)])):
            api.side_effect = [listing, unrelated]
            p.cleanup(192)
            self.assertFalse(any(c.kwargs for c in api.call_args_list))

    @patch.object(p, "api")
    def test_paginated_artifacts(self, api):
        api.side_effect = [{"artifacts": list(range(100))}, {"artifacts": [100]}]
        self.assertEqual(list(p.items("actions/artifacts?name=example", "artifacts")), list(range(101)))
        api.assert_called_with("actions/artifacts?name=example&per_page=100&page=2")


class DeploymentReadiness(unittest.TestCase):
    @patch.object(p, "api")
    @patch.object(p, "deployed_bytes")
    def test_only_announce_a_live_matching_site(self, probe, api):
        api.side_effect = [[], PR, DEPLOY, PR, None]
        p.report({"192": SITE}, {"index.html": "digest"})
        self.assertEqual([c.args[0] for c in probe.call_args_list],
                         ["index.html", f"data/192-{HEAD}.json"])
        create = api.call_args_list[2].kwargs["data"]
        self.assertEqual(create["ref"], HEAD)
        self.assertIs(create["auto_merge"], False)
        self.assertIs(create["production_environment"], False)
        self.assertIs(create["transient_environment"], True)
        success = api.call_args.kwargs["data"]
        self.assertEqual(success["state"], "success")
        self.assertEqual(success["environment_url"], f"{p.ROOT}?pr=192&sha={HEAD}")

    @patch.object(p, "api")
    @patch.object(p, "deployed_bytes", side_effect=RuntimeError("not live"))
    def test_failed_probe_never_announces(self, probe, api):
        api.side_effect = [[]]
        with self.assertRaisesRegex(RuntimeError, "not live"):
            p.report({"192": SITE}, {})
        self.assertEqual(api.call_count, 1)

    @patch.object(p, "api")
    @patch.object(p, "deployed_bytes")
    def test_close_or_new_head_before_deployment(self, probe, api):
        for current in (CLOSED, NEWER):
            api.reset_mock()
            api.side_effect = [[], current]
            p.report({"192": SITE}, {})
            self.assertEqual(api.call_count, 2)
            api.side_effect = [[], PR, DEPLOY, current, None]
            p.report({"192": SITE}, {})
            self.assertEqual(api.call_args.kwargs["data"]["state"], "inactive")

    @patch.object(p, "api")
    @patch.object(p, "deployed_bytes")
    def test_deactivate_only_owned_preview_when_pr_disappears(self, probe, api):
        unrelated = [dict(DEPLOY, task="deploy"), dict(DEPLOY, environment="github-pages"),
                     dict(DEPLOY, creator={"login": "other"})]
        api.side_effect = [unrelated + [DEPLOY], [{"state": "success"}], None]
        p.report({}, {})
        self.assertEqual(api.call_args.args[0], "deployments/19/statuses")
        self.assertEqual(api.call_args.kwargs["data"]["state"], "inactive")
        self.assertEqual(api.call_count, 3)
        probe.assert_called_once_with(f"data/192-{HEAD}.json", None)

    @patch.object(p.time, "sleep")
    @patch.object(p.urllib.request, "urlopen")
    def test_removal_requires_a_live_404(self, request, sleep):
        def missing(url, **kwargs):
            raise p.urllib.error.HTTPError(url, 404, "Gone", {}, None)
        request.side_effect = missing
        p.deployed_bytes("data/removed.json", None)
        sleep.assert_not_called()
        request.side_effect = TimeoutError()
        with self.assertRaises(RuntimeError):
            p.deployed_bytes("data/removed.json", None)

    @patch.object(p, "api")
    def test_no_duplicate_success_when_another_pr_changes(self, api):
        api.side_effect = [[DEPLOY], [{"state": "success"}], PR]
        p.report({"192": SITE}, {})
        self.assertFalse(any(c.kwargs for c in api.call_args_list))

    @patch.object(p.urllib.request, "urlopen")
    def test_skip_republishing_unchanged_data_only_on_preview_events(self, request):
        request.return_value.__enter__.return_value.read.return_value = b"{}"
        self.assertFalse(p.publish_needed("workflow_run", b"{}"))
        self.assertTrue(p.publish_needed("workflow_run", b'{"192":{}}'))
        for event in ("push", "workflow_dispatch"):
            self.assertTrue(p.publish_needed(event, b"{}"))
