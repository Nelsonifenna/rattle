from contextlib import chdir
from io import StringIO
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import call, patch

import ci


def selected(decisions):
    return {name for name, (run, _) in decisions.items() if run}


class SelectionTest(unittest.TestCase):
    def checks(self, *files, event="pull_request", wasm=True):
        with patch.object(ci, "diff", return_value=files):
            return selected(ci.plan(event, "base", wasm))

    def test_docs_and_executable_inputs(self):
        self.assertEqual(self.checks("README.md", "docs/index.html", "docs/social/preview.svg"), set())
        self.assertEqual(self.checks("docs/install", "docs/llms.txt"), {"installer", "callers"})
        self.assertEqual(self.checks("spec/tolk.spec.md"), {"unit"})

    def test_cargo_has_its_own_workflow(self):
        files = [".github/workflows/cargo-workspaces.yml", ".github/scripts/cargo-workspaces.sh"]
        for event in ("pull_request", "push"):
            for path in files:
                self.assertEqual(self.checks(path, event=event), {"lint"})
        self.assertEqual(self.checks(*files, wasm=False), {"lint"})
        self.assertEqual(self.checks(*files, "tools/tvm/cli.ts"), {"lint", "tvm"})
        self.assertEqual(self.checks(*files, "tools/wasm/host.mjs"), {"lint", "wasm"})
        self.assertEqual(self.checks(*files, ".github/scripts/ci.py"), set(ci.ALL))
        self.assertEqual(self.checks(*files, ".github/workflows/unknown.yml"), set(ci.ALL))

    def test_skill_instructions_preserve_examples(self):
        skill = "skills/rattle/SKILL.md"
        example = b"```\nlayout\n```\n```rattle\nfn main() {}\n```\n```antt\nexample\n```\n"
        for other, expected in [(["docs/llms.txt"], set()), (["tools/wasm/host.mjs"], {"wasm"})]:
            with patch.object(ci.subprocess, "check_output", side_effect=[example, b"Guide\n" + example]):
                self.assertEqual(self.checks(skill, *other), expected)
        for changed in [example + example, example + b"```", example + b"    command"]:
            with patch.object(ci.subprocess, "check_output", side_effect=[example, changed]):
                self.assertEqual(self.checks(skill), set(ci.ALL))
        self.assertEqual(self.checks("skills/rattle/tool.sh"), set(ci.ALL))

    def test_docs_prose_and_examples(self):
        page = "docs/new page.md"
        text = b"Overview"
        example = b"```sh\nrun-example\n```\n"
        for blobs in ([b"", b"path", text], [b"path", text, b""],
                      [b"path", example, b"path", example + text]):
            with patch.object(ci.subprocess, "check_output", side_effect=blobs):
                self.assertEqual(self.checks(page, "tools/tvm/cli.ts"), {"tvm"})
        for blobs in ([b"", b"path", example], [b"path", example, b""],
                      [b"path", text, b"path", b"    command"],
                      [subprocess.CalledProcessError(1, "git")]):
            with patch.object(ci.subprocess, "check_output", side_effect=blobs):
                self.assertEqual(self.checks(page), set(ci.ALL))
        self.assertEqual(self.checks("docs/new.sh"), set(ci.ALL))

    def test_other_guides_keep_example_checks(self):
        for guide in ci.GUIDES - ci.TOLK_GUIDES:
            example = b"```sh\nrun-example\n```\n"
            with patch.object(ci.subprocess, "check_output", side_effect=[example, example + b"More"]):
                self.assertEqual(self.checks(guide, "docs/install"), {"installer", "callers"})
            with patch.object(ci.subprocess, "check_output", side_effect=[example, example + b"More"]):
                self.assertEqual(self.checks(guide), set())
            with patch.object(ci.subprocess, "check_output", side_effect=[example, example + example]):
                self.assertEqual(self.checks(guide), ci.affected(guide))
        self.assertEqual(self.checks("tools/contracts/tests/fixtures/avm/LICENSE.md"), {"contracts"})

    def test_tolk_guide_prose_keeps_mixed_changes_and_specs(self):
        guide = "tools/tolk/research/evaa/README.md"
        with patch.object(ci, "guide_examples", return_value=["rattle-tolk check"]):
            for event in ("pull_request", "push"):
                self.assertEqual(self.checks("CHANGELOG.md", guide, event=event), set())
            self.assertEqual(self.checks(*ci.TOLK_GUIDES), set())
            with patch.object(ci, "diff", return_value=[guide, "CHANGELOG.md"]):
                plan = ci.plan("pull_request", "base", False)
                self.assertEqual(plan["acceptance"], (False, "Guide examples unchanged"))
            self.assertEqual(self.checks("tools/tolk/src/cli.ts", guide), ci.TOLK)
            self.assertEqual(self.checks(guide, "unknown/file"), set(ci.ALL))
            self.assertEqual(self.checks(guide, "tools/tolk/src/cli.ts"), ci.TOLK)
            self.assertEqual(self.checks(guide, "tools/tolk/research/evaa/rattle-tolk.json"), ci.TOLK)
            self.assertEqual(self.checks(guide, "spec/tolk.spec.md"), {"unit"})
            self.assertEqual(self.checks(guide, "tools/tolk/tests/acceptance.ts"), {"unit", "acceptance"})
            self.assertEqual(self.checks(guide, ".github/scripts/ci.py"), set(ci.ALL))
            self.assertEqual(self.checks(guide, "tools/tolk/research/evaa/LICENSE.md"), ci.TOLK)
            self.assertEqual(self.checks(guide, "tools/tolk/new/README.md"), ci.TOLK)

    def test_tolk_guide_examples_and_fallback(self):
        guide = "tools/tolk/research/evaa/README.md"
        original = b'Intro\n```bash\nrattle-tolk check\n```\n\n```bash\ntest "$rc" = 4\n```\n'
        for changed in (original.replace(b"4", b"5"), original.replace(b"check", b"test"),
                        original.replace(b"bash", b"sh"), original.rstrip()[:-3],
                        original.replace(b"\n```\n", b"\n````\n"),
                        original + b"    command", original + b"> ```sh",
                        original.replace(b"check\n", b"check\r\n"), original + b"\0",
                        original + b"~~~sh\nexample\n~~~\n", b"", b"\xff",
                        subprocess.CalledProcessError(1, "git")):
            with self.subTest(changed=changed), patch.object(
                    ci.subprocess, "check_output", side_effect=[original, changed]):
                self.assertEqual(self.checks(guide), ci.TOLK)
        with patch.object(ci.subprocess, "check_output", side_effect=[original, original + b"More prose"]) as read:
            self.assertEqual(self.checks(guide), set())
            self.assertEqual(read.call_args_list, [
                call(["git", "cat-file", "blob", f"{ref}:{guide}"], stderr=subprocess.DEVNULL)
                for ref in ("base", "HEAD")
            ])
        with patch.object(ci.subprocess, "check_output", side_effect=subprocess.CalledProcessError(1, "git")):
            self.assertEqual(self.checks("tools/tolk/examples/single/README.md"), ci.TOLK | {"tvm"})

    def test_tooling_does_not_select_models(self):
        self.assertEqual(self.checks("antt/tools/call-twins/table.py", "antt/mathlib/tools/find.py",
                                     "antt/third_party/smalltt/bench/cross/gen.py", ci.JAVA_DEMO),
                         {"helpers", "java"})
        self.assertEqual(self.checks(".github/scripts/test_version.py"), {"python"})
        self.assertEqual(self.checks(".github/workflows/pages.yml"), {"lint"})

    def test_compiler_and_workspace_inputs(self):
        for path in ["antt/tools/agda2antt/build.py", "antt/Cargo.lock", "antt/crates/new/src/lib.rs"]:
            with self.subTest(path=path):
                self.assertEqual(self.checks(path), {"antt", "bootstrap", "acceptance", "accounting", "wasm", "tvm"})
        self.assertEqual(self.checks("x86-model/src/lib.rs", wasm=False),
                         {"bootstrap", "acceptance", "accounting"})
        self.assertIn("installer", self.checks("rattle/tests/first_programs/hello/src/main.rt"))

    def test_caller_contract_fixture_inputs(self):
        self.assertEqual(self.checks("tools/contract-upgrade/check.mjs"), {"callers"})
        self.assertEqual(self.checks("tools/contract-upgrade/providers/base/src/lib.rt"), {"callers"})

    def test_tvm_inputs(self):
        for path in ["tools/tvm/cli.ts", "tools/tvm/lib/data.ts", "tvm-model/sources.lock.json",
                     "tvm-model/consumer/src/Lib.antt", "tvm-model/profiles/cp0-arith-v1.json",
                     "spec/tvm.spec.md", "spec/k.spec.md"]:
            with self.subTest(path=path):
                self.assertEqual(self.checks(path), {"tvm"})
        for path in ["tools/tolk/src/json.ts", "tools/tolk/src/acton.ts", "tools/tolk/src/trace.ts",
                     "tools/tolk/package.json", "tools/tolk/examples/single/contracts/Counter.tolk"]:
            with self.subTest(path=path):
                self.assertEqual(self.checks(path), ci.TOLK | {"tvm"})
        self.assertIn("tvm", self.checks("antt/lib/native/src/Int.antt"))

    def test_tolk_dependencies(self):
        self.assertEqual(self.checks("tools/tolk/tests/driver.test.ts"), {"unit"})
        self.assertEqual(self.checks("tools/tolk/tests/acceptance.ts"), {"unit", "acceptance"})
        self.assertEqual(self.checks("tools/tolk/research/accounting/model.rt"), {"unit", "accounting"})
        self.assertEqual(self.checks("tools/tolk/examples/pair/Acton.toml"), ci.TOLK)
        self.assertEqual(self.checks("tools/tolk/package-lock.json", "docs/install"),
                         ci.TOLK | {"installer", "tvm", "callers"})

    def test_wasm_installer_fixture(self):
        self.assertEqual(self.checks("tools/wasm/proofs/check.mjs"), {"wasm"})
        self.assertEqual(self.checks("tools/wasm/tests/results.mjs"), {"installer", "wasm"})
        self.assertEqual(self.checks("tools/tolk/tests/compat/installer.sh", ".github/workflows/wasm.yml",
                                     ".github/workflows/release.yml", "spec/wasm/pilot.tsv"),
                         {"lint", "python", "installer", "wasm"})

    def test_wasm_report_validator_alone(self):
        self.assertEqual(self.checks("tools/wasm/tests/validate-report.mjs"), {"installer", "wasm"})

    def test_contract_inventory_uses_prebuilt_modules(self):
        for path in ["spec/wasm-contracts.spec.md", "skills/rattle-contract/SKILL.md",
                     "tools/contracts/src/wasm.rs", "tools/contracts/Cargo.lock",
                     "tools/contracts/acceptance/avm-examples.sh",
                     "tools/contracts/adapters/acki/escrow/src/lib.rs"]:
            with self.subTest(path=path):
                self.assertEqual(self.checks(path), {"contracts"})
        self.assertEqual(self.checks("tools/contracts/README.md", "docs/install"), {"contracts", "installer", "callers"})

    def test_manual_unknown_and_broken_diff(self):
        self.assertEqual(self.checks(event="workflow_dispatch"), set(ci.ALL))
        self.assertEqual(self.checks("README.md", "new/area"), set(ci.ALL))
        for base in (None, "", "0" * 40):
            self.assertEqual(selected(ci.plan("pull_request", base, True)), set(ci.ALL))
        with patch.object(ci, "diff", side_effect=subprocess.CalledProcessError(1, "git")):
            self.assertEqual(selected(ci.plan("pull_request", "missing", True)), set(ci.ALL))
            with self.assertRaises(subprocess.CalledProcessError):
                ci.compiler_changed("missing")

    def test_pr_uses_the_tested_merge_parent(self):
        for wasm in (True, False):
            with patch.object(ci.subprocess, "check_output", return_value="current topic\n"), \
                    patch.object(ci, "diff", return_value=["tools/contracts/src/main.rs"]) as diff:
                decisions = ci.plan("pull_request", "stale", wasm, pr_head="topic")
                diff.assert_called_once_with("current")
                self.assertEqual(selected(decisions), {"contracts"})

    def test_unexpected_pr_checkout_keeps_full_checks(self):
        for parents in ("", "single", "main other", "main topic extra"):
            with patch.object(ci.subprocess, "check_output", return_value=parents):
                self.assertEqual(selected(ci.plan("pull_request", "stale", True, pr_head="topic")),
                                 set(ci.ALL))

    def test_push_respects_existing_event_policy(self):
        self.assertEqual(self.checks("tools/tolk/src/cli.ts", event="push"), {"unit"})
        self.assertEqual(self.checks("antt/Cargo.lock", event="push"), {"antt", "bootstrap", "tvm"})

    def test_summary_has_one_decision_per_check_and_no_untrusted_paths(self):
        outputs, summary = StringIO(), StringIO()
        with patch.object(ci, "diff", return_value=["tools/tolk/tests/unsafe\nname.test.ts"]):
            ci.report(ci.plan("pull_request", "base", False), outputs, summary)
        self.assertNotIn("unsafe", outputs.getvalue() + summary.getvalue())
        self.assertIn("unit=true\n", outputs.getvalue())
        self.assertIn("accounting=false\n", outputs.getvalue())
        self.assertNotIn("wasm=", outputs.getvalue())
        self.assertIn("Skip | Inputs unchanged", summary.getvalue())

    def test_diff_includes_earlier_commits_and_both_sides_of_renames(self):
        def git(*args):
            return subprocess.check_output(
                ["git", "-c", "user.name=Test", "-c", "user.email=test@example.org",
                 "-c", "commit.gpgSign=false", *args], text=True).strip()

        def snapshot():
            git("add", "-A")
            git("commit", "-qm", "snapshot")
            return git("rev-parse", "HEAD")

        with tempfile.TemporaryDirectory() as work, chdir(work):
            git("init", "--quiet")
            Path("antt/tools").mkdir(parents=True)
            source = Path("antt/input\nwith newline")
            source.write_text("source")
            base = snapshot()
            Path("antt/tools/test.py").touch()
            snapshot()
            self.assertFalse(ci.compiler_changed(base))
            source.rename("README.md")
            snapshot()
            Path("docs").mkdir()
            Path("docs/install").touch()
            snapshot()
            self.assertTrue(ci.compiler_changed(base))
            self.assertEqual(selected(ci.plan("pull_request", base, False)),
                             {"helpers", "antt", "bootstrap", "acceptance", "accounting", "installer", "tvm", "callers"})
