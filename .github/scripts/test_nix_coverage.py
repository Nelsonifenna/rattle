"""Tests for the source-ownership audit used by the Nix graph controller."""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

import nix_coverage as coverage


SCRIPT = Path(coverage.__file__).resolve()


class CoverageTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "CI Coverage Test")
        self.git("config", "user.email", "ci-coverage@example.invalid")
        (self.repo / "owned.py").write_text("BASE = 1\n")
        (self.repo / "ignored.txt").write_text("no check owns this yet\n")
        self.git("add", ".")
        self.base = self.git("write-tree").strip()
        (self.repo / "owned.py").write_text("HEAD = 2\n")
        self.git("add", ".")
        self.head = self.git("write-tree").strip()
        self.base_proj = self.root / "nix-store/base-source"
        self.head_proj = self.root / "nix-store/head-source"
        self.base_proj.mkdir(parents=True)
        self.head_proj.mkdir(parents=True)
        base_bytes = subprocess.check_output(
            ["git", "show", f"{self.base}:owned.py"], cwd=self.repo
        )
        (self.base_proj / "owned.py").write_bytes(base_bytes)
        shutil.copymode(self.repo / "owned.py", self.base_proj / "owned.py")
        head_bytes = subprocess.check_output(
            ["git", "show", f"{self.head}:owned.py"], cwd=self.repo
        )
        (self.head_proj / "owned.py").write_bytes(head_bytes)
        shutil.copymode(self.repo / "owned.py", self.head_proj / "owned.py")
        self.fake_nix = self.root / "fake-nix"
        self.fake_nix.write_text(
            f"#!{sys.executable}\n"
            "import json, os, sys\n"
            "mapping=json.loads(os.environ['FAKE_DERIVATIONS'])\n"
            "roots=sys.argv[3:]\n"
            "print('\\n'.join(mapping[d] for d in roots))\n"
        )
        self.fake_nix.chmod(0o755)
        self.graph = {
            "storeDir": str(self.root / "nix-store"),
            "base": {"checks": {"unit": "/tmp/base.drv"},
                     "native": {"native": "/tmp/base.drv"}},
            "head": {"checks": {"unit": "/tmp/head.drv"},
                     "native": {"native": "/tmp/head.drv"}},
            "dispositions": {},
        }
        self.graph_file = self.root / "graph.json"
        self.env = dict(os.environ, FAKE_DERIVATIONS=json.dumps({
            "/tmp/base.drv": str(self.base_proj),
            "/tmp/head.drv": str(self.head_proj),
        }), FAKE_STORE=str(self.root / "nix-store"))

    def tearDown(self):
        self.temp.cleanup()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True)

    def write_graph(self):
        self.graph_file.write_text(json.dumps(self.graph))

    def update_head(self):
        self.git("add", "--all")
        self.head = self.git("write-tree").strip()

    def call(self, extra_args=()):
        return subprocess.run(
            [sys.executable, str(SCRIPT), self.base, self.head, str(self.graph_file),
             "--repo", str(self.repo), "--nix-store", str(self.fake_nix), *extra_args],
            text=True, capture_output=True, env=self.env,
        )

    def test_changed_content_is_owned_on_both_sides(self):
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("base=projected", result.stdout)
        self.assertIn("head=projected", result.stdout)

    def test_nix_store_requisites_output(self):
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("head=projected", result.stdout)

    def test_physical_store_override_maps_relative_versioned_sources(self):
        self.graph["storeDir"] = "/nix/store"
        self.write_graph()
        result = self.call(("--store-dir", str(self.root / "nix-store")))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("head=projected", result.stdout)

    def test_new_unowned_executable_is_rejected(self):
        new = self.repo / "new-check.sh"
        new.write_text("#!/bin/sh\nexit 0\n")
        new.chmod(0o755)
        self.update_head()
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 2)
        self.assertIn("head:new-check.sh (executable)", result.stderr)

    def test_exact_disposition_owns_unprojected_change(self):
        new = self.repo / "new-check.sh"
        new.write_text("#!/bin/sh\nexit 0\n")
        self.update_head()
        self.graph["dispositions"]["new-check.sh"] = {
            "owner": "repository-maintenance", "reason": "Text fixture not executed by CI"
        }
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("disposition(repository-maintenance)", result.stdout)

    def test_rename_checks_both_old_and_new_paths(self):
        (self.repo / "owned.py").rename(self.repo / "renamed.py")
        self.update_head()
        # The old source tree owns only the old path, the new tree only the new one.
        (self.head_proj / "owned.py").unlink()
        (self.head_proj / "renamed.py").write_text(
            subprocess.check_output(["git", "show", f"{self.head}:renamed.py"], cwd=self.repo, text=True)
        )
        self.graph["base"]["checks"]["unit"] = "/tmp/base.drv"
        self.graph["base"]["native"]["native"] = "/tmp/base.drv"
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("owned.py", result.stdout)
        self.assertIn("renamed.py", result.stdout)

    def test_mode_change_requires_matching_projected_mode(self):
        script = self.repo / "owned.py"
        script.chmod(0o755)
        self.update_head()
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 2)
        self.assertIn("projected mode does not match Git mode 100755", result.stderr)
        (self.head_proj / "owned.py").chmod(0o755)
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_symlink_input_is_matched_as_a_git_blob(self):
        os.symlink("target-name", self.repo / "owned-link")
        os.symlink("target-name", self.head_proj / "owned-link")
        self.update_head()
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("owned-link", result.stdout)

    def test_in_process_blob_hash_matches_sha256_repository(self):
        sha_repo = self.root / "sha256-repo"
        sha_repo.mkdir()
        subprocess.run(["git", "init", "-q", "--object-format=sha256", str(sha_repo)], check=True)
        payload = sha_repo / "blob"
        payload.write_bytes(b"blob bytes\0with a nul\n")
        expected = subprocess.check_output(
            ["git", "hash-object", str(payload)], cwd=sha_repo, text=True
        ).strip()
        self.assertEqual(coverage.git_object_format(sha_repo), "sha256")
        self.assertEqual(coverage.source_git_blob(payload, "sha256"), expected)

    def test_nested_projection_cannot_escape_through_parent_symlink(self):
        nested = self.repo / "nested"
        nested.mkdir()
        (nested / "owned.py").write_text("HEAD = nested\n")
        self.update_head()
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "owned.py").write_text("HEAD = nested\n")
        (self.head_proj / "nested").symlink_to(outside, target_is_directory=True)
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 2)
        self.assertIn("projected input escapes source root: nested/owned.py", result.stderr)

    def test_malformed_graph_and_failed_evaluation_fail_closed(self):
        self.write_graph()
        self.fake_nix.write_text("#!/bin/sh\necho evaluation failed >&2\nexit 1\n")
        self.fake_nix.chmod(0o755)
        result = self.call()
        self.assertEqual(result.returncode, 2)
        self.assertIn("command failed (1)", result.stderr)
        self.graph["head"]["checks"] = {}
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 2)
        self.assertIn("head.checks is empty", result.stderr)

    def test_flat_graph_rejects_deletion_without_old_projection(self):
        (self.repo / "owned.py").unlink()
        self.update_head()
        self.graph = {"checks": {"unit": "/tmp/head.drv"},
                      "native": {"native": "/tmp/head.drv"}, "dispositions": {}}
        self.write_graph()
        result = self.call()
        self.assertEqual(result.returncode, 2)
        self.assertIn("base:owned.py", result.stderr)


if __name__ == "__main__":
    unittest.main()
