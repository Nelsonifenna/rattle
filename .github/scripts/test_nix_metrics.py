import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

from nix_metrics import NixBuildError, run_build


DRV = "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-thing.drv"
OUT = "/nix/store/1123456789abcdfghijklmnpqrsvwxyz-thing"


def event(action, **fields):
    return "@nix " + json.dumps({"action": action, **fields})


class NixMetricsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.bin = Path(self.tmp.name)
        self.nix = self.bin / "nix"
        self.nix.write_text(
            f"#!{sys.executable}\n"
            "import json, os, sys\n"
            "assert sys.argv[1] == 'build'\n"
            "assert '--log-format' in sys.argv and 'internal-json' in sys.argv\n"
            "sys.stdout.write(os.environ.get('FAKE_NIX_STDOUT', '[]'))\n"
            "sys.stderr.write(os.environ.get('FAKE_NIX_STDERR', ''))\n"
            "sys.exit(int(os.environ.get('FAKE_NIX_STATUS', '0')))\n"
        )
        self.nix.chmod(0o755)
        self.env = os.environ.copy()
        self.env["PATH"] = str(self.bin) + os.pathsep + self.env.get("PATH", "")
        self.env["FAKE_NIX_STDOUT"] = json.dumps([{
            "drvPath": DRV,
            "outputs": {"out": OUT},
        }])

    def run_fake(self, stderr="", status="0", extra=None, args=None):
        self.env["FAKE_NIX_STDERR"] = stderr
        self.env["FAKE_NIX_STATUS"] = status
        if extra:
            self.env.update(extra)
        return run_build(args or ["nix", "build", "--no-link", "--json", "fake-target"],
                         self.env)

    def test_internal_json_counts_and_duration(self):
        text = "\n".join([
            event("start", id=1, type=104, text="building two derivations"),
            event("start", id=2, type=105, fields=[DRV, "", 1, 1]),
            event("start", id=3, type=105, fields=[DRV, "", 1, 1]),
            event("start", id=4, type=108, fields=[OUT, "https://cache.example"]),
            event("start", id=5, type=100, fields=[OUT, "https://cache.example", "local"]),
            event("result", id=5, type=105, fields=[200, 900, 0, 0]),
            event("result", id=5, type=105, fields=[900, 900, 0, 0]),
            event("start", id=6, type=101, fields=["https://cache.example/object"]),
            event("result", id=6, type=105, fields=[1000, 1000, 0, 0]),
            event("stop", id=3),
            event("stop", id=2),
            event("stop", id=1),
            "",
        ])
        stdout, metrics = self.run_fake(text)
        self.assertEqual(json.loads(stdout)[0]["drvPath"], DRV)
        self.assertGreaterEqual(metrics["durationMs"], 0)
        self.assertEqual(metrics["exitCode"], 0)
        self.assertEqual(metrics["localBuildEvents"], 2)
        self.assertEqual(metrics["substitutePathEvents"], 1)
        self.assertEqual(metrics["substituteAttempts"], 1)
        self.assertEqual(metrics["fileTransferEvents"], 1)
        self.assertEqual(metrics["copiedNarBytes"], 900)
        self.assertEqual(metrics["downloadedBytes"], 1000)
        self.assertEqual(metrics["drvActionPathsObserved"], 1)
        self.assertEqual(metrics["repeatedDrvActions"], 1)
        self.assertNotIn("cacheHit", metrics)

    def test_signed_http_replay_counts_compressed_payload_and_metadata_once(self):
        # Observed with Nix 2.34.8 fetching the SDK 0.7.7 metered replay.
        text = "\n".join([
            event("start", id=1, type=101),
            event("result", id=1, type=105, fields=[21, 21, 0, 0]),
            event("start", id=2, type=101),
            event("result", id=2, type=105, fields=[539, 539, 0, 0]),
            event("start", id=3, type=100),
            event("start", id=4, type=101, parent=3),
            event("result", id=4, type=105, fields=[8192, 76760, 0, 0]),
            event("result", id=3, type=105, fields=[8192, 14571624, 0, 0]),
            event("result", id=4, type=105, fields=[76760, 76760, 0, 0]),
            event("result", id=3, type=105, fields=[14571624, 14571624, 0, 0]),
        ])
        _, metrics = self.run_fake(text)
        self.assertEqual(metrics["downloadedBytes"], 77320)
        self.assertEqual(metrics["copiedNarBytes"], 14571624)

    def test_local_copy_does_not_imply_a_download(self):
        text = "\n".join([
            event("start", id=1, type=100),
            event("result", id=1, type=105, fields=[120, 120, 0, 0]),
        ])
        _, metrics = self.run_fake(text)
        self.assertEqual(metrics["copiedNarBytes"], 120)
        self.assertIsNone(metrics["downloadedBytes"])

    def test_partial_progress_cannot_establish_a_byte_total(self):
        text = "\n".join([
            event("start", id=1, type=101),
            event("result", id=1, type=105, fields=[120, 120, 0, 0]),
            event("start", id=2, type=101),
            event("start", id=3, type=100),
            event("result", id=3, type=105, fields=[True, 120, 0, 0]),
        ])
        _, metrics = self.run_fake(text)
        self.assertIsNone(metrics["copiedNarBytes"])
        self.assertIsNone(metrics["downloadedBytes"])

    def test_no_events_is_not_reported_as_cache_hit(self):
        _, metrics = self.run_fake()
        self.assertEqual(metrics["substitutePathEvents"], 0)
        self.assertEqual(metrics["substituteAttempts"], 0)
        self.assertEqual(metrics["fileTransferEvents"], 0)
        self.assertIsNone(metrics["copiedNarBytes"])
        self.assertIsNone(metrics["downloadedBytes"])
        self.assertIsNone(metrics["localBuildEvents"])
        self.assertIsNone(metrics["repeatedDrvActions"])
        self.assertNotIn("cacheHit", metrics)

    def test_remote_build_is_not_counted_as_local(self):
        text = event("start", id=2, type=105,
                     fields=[DRV, "builder@remote", 1, 1]) + "\n"
        _, metrics = self.run_fake(text)
        self.assertEqual(metrics["buildActivityStarts"], 1)
        self.assertEqual(metrics["localBuildEvents"], 0)
        self.assertEqual(metrics["repeatedDrvActions"], 0)

    def test_build_without_machine_fields_does_not_claim_locality_or_drv_identity(self):
        text = event("start", id=2, type=105, text="") + "\n"
        _, metrics = self.run_fake(text)
        self.assertEqual(metrics["buildActivityStarts"], 1)
        self.assertIsNone(metrics["localBuildEvents"])
        self.assertIsNone(metrics["repeatedDrvActions"])

    def test_failed_build_raises_with_visible_safe_diagnostic(self):
        malicious = "::error::this is data from a Nix log"
        with self.assertRaises(NixBuildError) as raised:
            self.run_fake(malicious + "\n", status="1")
        self.assertEqual(raised.exception.metrics["exitCode"], 1)
        self.assertIn("[nix] " + malicious, raised.exception.metrics["stderrExcerpt"])
        self.assertFalse(raised.exception.metrics["stderrExcerpt"].startswith("::"))

    def test_successful_exit_with_invalid_output_is_failure(self):
        self.env["FAKE_NIX_STDOUT"] = "not json"
        with self.assertRaisesRegex(NixBuildError, "invalid"):
            self.run_fake()

    def test_successful_exit_with_empty_output_is_failure(self):
        self.env["FAKE_NIX_STDOUT"] = "[]"
        with self.assertRaisesRegex(NixBuildError, "at least one"):
            self.run_fake()

    def test_duplicate_requested_derivation_is_failure(self):
        self.env["FAKE_NIX_STDOUT"] = json.dumps([
            {"drvPath": DRV, "outputs": {"out": OUT}},
            {"drvPath": DRV, "outputs": {"out": OUT}},
        ])
        with self.assertRaisesRegex(NixBuildError, "duplicate"):
            self.run_fake()

    def test_unparseable_internal_event_fails_closed(self):
        with self.assertRaisesRegex(NixBuildError, "malformed internal-json"):
            self.run_fake("@nix {bad json}\n")

    def test_nix_log_format_cannot_be_overridden(self):
        with self.assertRaisesRegex(ValueError, "internal-json"):
            self.run_fake(args=["nix", "build", "--json", "--log-format", "raw", "fake-target"])

    def test_build_must_request_json(self):
        with self.assertRaisesRegex(ValueError, "--json"):
            self.run_fake(args=["nix", "build", "--no-link", "fake-target"])

    def test_command_is_argv_and_build_subcommand(self):
        with self.assertRaisesRegex(ValueError, "nix build"):
            self.run_fake(args=["nix", "eval", "fake-target"])


if __name__ == "__main__":
    unittest.main()
