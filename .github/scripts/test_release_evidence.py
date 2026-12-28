import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from release_evidence import REPORTS, decision, digest, fetch, key, wasm_suites, join


class EvidenceTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        self.rev = "a" * 40
        self.new = "b" * 40
        (self.root / "REVISION").write_text(self.rev + "\n")
        (self.root / "stage").mkdir()
        (self.root / "stage/REVISION").write_text(self.rev + "\n")
        (self.root / "stage/compiler").write_bytes(b"compiler")
        self.compiler = digest(self.root / "stage/compiler")

    def test_join_requires_every_suite_on_one_archive_and_run(self):
        record = {"run": "42"}
        for suite in wasm_suites("run"):
            with self.assertRaises(FileNotFoundError):
                join(record, self.root, "42", "digest", True)
            (self.root / f"{suite}.ok").write_text("42 digest\n")
        for run, digest in [("41", "digest"), ("42", "other")]:
            with self.assertRaises(ValueError):
                join(record, self.root, run, digest, True)
        join(record, self.root, "42", "digest", True)
        self.assertEqual(record["passed"], wasm_suites("run"))
        replay = {}
        join(replay, self.root, "42", "digest", False)
        self.assertEqual(replay["passed"], ["integration"])

    def test_matrix(self):
        self.assertCountEqual(wasm_suites("run"),
                              ["integration", "linked", "finite", "orders", "execution", "counter"])
        self.assertEqual(wasm_suites("reuse"), ["integration"])
        with self.assertRaises(ValueError):
            wasm_suites("unknown")

    def test_wasm_changes(self):
        def fingerprint(rev, sources=b"source", runtime="node24"):
            return key("wasm", self.root, rev, self.compiler, sources, runtime)
        first = fingerprint(self.rev)
        for file in ("REVISION", "stage/REVISION"):
            (self.root / file).write_text(self.new + "\n")
        self.assertEqual(first, fingerprint(self.new))
        self.assertNotEqual(first, fingerprint(self.new, sources=b"changed proof"))
        self.assertNotEqual(first, fingerprint(self.new, runtime="other"))
        (self.root / "driver.mjs").write_text("changed")
        self.assertNotEqual(first, fingerprint(self.new))
        (self.root / "stage/compiler").write_bytes(b"other")
        with self.assertRaises(ValueError):
            fingerprint(self.new)

    def test_tolk_lock(self):
        lock = self.root / "examples/pair/verification/toolchain.lock.json"
        lock.parent.mkdir(parents=True)
        def fingerprint(rev, profile="one"):
            (self.root / "REVISION").write_text(rev + "\n")
            lock.write_text(json.dumps(dict(revision=rev, compiler=self.compiler, profile=profile)))
            return key("tolk", self.root, rev, self.compiler, b"source", "node24")
        first = fingerprint(self.rev)
        self.assertEqual(first, fingerprint(self.new))
        self.assertNotEqual(first, fingerprint(self.new, "two"))
        with self.assertRaises(ValueError):
            key("tolk", self.root, self.new, "other", b"source", "node24")

    def test_preserve_original_execution(self):
        action, record = decision("wasm", "match", self.rev, None)
        self.assertEqual(action, "run")
        self.assertEqual(decision("wasm", "match", self.new, record), ("reuse", record))
        self.assertEqual(decision("wasm", "match", self.rev, record), ("reuse", record))
        for prior in ({}, record | {"key": "other"}, record | {"suites": []},
                      record | {"executedAt": "bad"}):
            self.assertEqual(decision("wasm", "match", self.new, prior)[0], "run")

    def test_unverified_report_never_supplies_a_key(self):
        def gh(args, **kwargs):
            if args[1] == "run":
                for name in REPORTS.values():
                    (Path(args[-1]) / name).write_text(json.dumps(dict(revision=self.rev, status="pass", skipped=[])))
            else:
                self.assertIn("--deny-self-hosted-runners", args)
                self.assertIn(self.rev, args)
                self.assertIn("refs/heads/main", args)
                self.assertIn("owner/repo/.github/workflows/release.yml", args)
                raise subprocess.CalledProcessError(1, args)
        with patch("release_evidence.subprocess.run", side_effect=gh), self.assertRaises(subprocess.CalledProcessError):
            fetch("owner/repo", "42", self.rev, self.root)
        for name in REPORTS.values():
            self.assertFalse((self.root / name).exists())

    def test_release_seed_and_prior_reports_can_differ(self):
        import os
        from seed import select
        target = self.root / "output"
        env = dict(GITHUB_REPOSITORY="owner/repo", GITHUB_RUN_ID="43", GITHUB_OUTPUT=str(target),
                   GITHUB_STEP_SUMMARY=str(self.root / "summary"))
        with patch.dict(os.environ, env), patch("seed.subprocess.check_output", return_value="1.0.0"), \
                patch("seed.plan", return_value=(self.rev, "reuse")), patch("seed.inputs", return_value="key"), \
                patch("seed.previous", return_value=("compiler", 42, self.new)):
            select()
        outputs = dict(line.split("=", 1) for line in target.read_text().splitlines())
        self.assertEqual((outputs["run"], outputs["sha"]), ("", self.rev))
        self.assertEqual((outputs["evidence_run"], outputs["evidence_sha"]), ("42", self.new))
