#!/usr/bin/env python3
"""Evaluate real Nix derivation graph mutations without building jobs.

Run in a checkout with the two PR revisions available and Nix installed. The
test exports tracked worktree contents once, creates hardlinked temporary
variants, then evaluates all variants in one pure Nix process using the
immutable inputs recorded in flake.lock. NIX_REMOTE and TMPDIR are inherited
from the caller; the test does not choose a store.
"""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
PR146_BASE = "77a03750000126a94c6f75a17d66ec58e6111d60"
PR146_TIP = "3c711df70ce9c6b35df00179d353bb24da6f7590"
PR146_MERGED = "7f423a6f3f8c12a3b658689e225209dc52625f78"
PR146_BLOBS = ("56367b10c52e50d9ff90ac425b75489ba77af821", "c24a2c5b156dd4affb41bd558e2c46e856ffdeb0")
PR152_TIP = "6f59bbb02c6f68e31d2454cc2518468913fd9143"
PR152_PATHS = ("ci.bzl", "tools/ci/src/plan.rs", "spec")
EVAL_TIMEOUT = 60 * 60


def git(*args: str, cwd: Path = ROOT, text: bool = True):
    result = subprocess.run(
        ["git", "-C", str(cwd), *args],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=text,
    )
    return result.stdout


def export_worktree(destination: Path) -> None:
    """Export the index once and overlay tracked staged/unstaged changes."""
    destination.mkdir()
    git("checkout-index", "--all", "--force", f"--prefix={destination}/")
    changed = git("diff", "--name-only", "-z", "HEAD", text=False).split(b"\0")
    for raw_path in filter(None, changed):
        rel = Path(os.fsdecode(raw_path))
        current = ROOT / rel
        exported = destination / rel
        if not current.exists() and not current.is_symlink():
            if exported.is_dir() and not exported.is_symlink():
                shutil.rmtree(exported)
            else:
                exported.unlink(missing_ok=True)
            continue
        exported.parent.mkdir(parents=True, exist_ok=True)
        if exported.exists() or exported.is_symlink():
            if exported.is_dir() and not exported.is_symlink():
                shutil.rmtree(exported)
            else:
                exported.unlink()
        if current.is_symlink():
            exported.symlink_to(os.readlink(current))
        else:
            shutil.copy2(current, exported)


def clone_tree(source: Path, destination: Path) -> None:
    """Make a low-space variant; mutations detach only their changed files."""
    shutil.copytree(source, destination, symlinks=True, copy_function=os.link)


def detach(path: Path) -> None:
    temporary = path.with_name(path.name + ".graph-mutation")
    shutil.copy2(path, temporary)
    os.replace(temporary, path)


def replace_bytes(path: Path, contents: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        detach(path)
    temporary = path.with_name(path.name + ".graph-mutation")
    temporary.write_bytes(contents)
    os.chmod(temporary, stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o644)
    os.replace(temporary, path)


def write_git_blob(destination: Path, revision: str, path: str) -> None:
    replace_bytes(destination / path, git("show", f"{revision}:{path}", text=False))


def changed(before: dict, after: dict, group: str) -> set[str]:
    left, right = before[group], after[group]
    return {key for key in left.keys() | right.keys() if left.get(key) != right.get(key)}


def input_ref(node: dict) -> str:
    locked = node["locked"]
    if locked["type"] != "github":
        raise ValueError(f"unsupported locked Nix input: {locked['type']}")
    return f"github:{locked['owner']}/{locked['repo']}/{locked['rev']}"


class DerivationGraphMutations(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.temp = tempfile.TemporaryDirectory(
            prefix="rattle-nix-graph-",
            dir=os.environ.get("RATTLE_GRAPH_SOURCE_TMP", "/tmp"),
        )
        cls.work = Path(cls.temp.name)
        cls.base = cls.work / "base"
        export_worktree(cls.base)

        roots = {"base": cls.base}
        for name in (
            "pr146-before", "pr146-after", "pr152-before", "pr152-after", "readme", "routing",
            "avm-routing", "schedule", "mode", "rename", "workflow", "wire", "toggle", "spec",
            "accounting", "accounting-docs", "inspection", "selector", "transfer", "guide", "viewer",
        ):
            roots[name] = cls.work / name
            clone_tree(cls.base, roots[name])

        meter_path = "tools/contracts/acceptance/avm-metered.sh"
        # The original PR tip was rebased. A fresh clone normally only has
        # the landed commit. Require identical blobs on both sides in either case.
        original = subprocess.run(["git", "cat-file", "-e", PR146_TIP], cwd=ROOT).returncode == 0
        cls.meter_pair = (PR146_BASE, PR146_TIP) if original else (PR146_MERGED + "^", PR146_MERGED)
        for variant, rev, oid in zip(("pr146-before", "pr146-after"), cls.meter_pair, PR146_BLOBS):
            if git("rev-parse", f"{rev}:{meter_path}").strip() != oid:
                raise RuntimeError(f"unexpected metered fixture at {rev}")
            write_git_blob(roots[variant], rev, meter_path)

        # Overlay the exact changed files on both sides so later edits to
        # plan.rs or ci.bzl do not prevent this historical comparison.
        patch_paths = git(
            "diff", "--name-only", "-z", f"{PR152_TIP}^", PR152_TIP,
            "--", *PR152_PATHS, text=False,
        ).split(b"\0")
        for raw_path in filter(None, patch_paths):
            path = os.fsdecode(raw_path)
            for name, rev in (("pr152-before", PR152_TIP + "^"), ("pr152-after", PR152_TIP)):
                if git("ls-tree", rev, "--", path):
                    write_git_blob(roots[name], rev, path)
                else:
                    (roots[name] / path).unlink(missing_ok=True)

        readme = roots["readme"] / "README.md"
        replace_bytes(readme, readme.read_bytes() + b"\nGraph mutation fixture.\n")
        # A generated chapter can depend on files outside docs, including
        # inputs which do not have a Markdown extension.
        replace_bytes(roots["guide"] / "guide/cases/preview/expected.txt", b"100\n")
        viewer = roots["viewer"] / "docs/preview/preview.js"
        replace_bytes(viewer, viewer.read_bytes() + b"\n// updated document selector\n")
        replace_bytes(roots["spec"] / "spec/new-graph-fixture.spec.md", b"# A new specification\n")
        route = roots["routing"] / "tools/contracts/acceptance/routing.py"
        replace_bytes(route, route.read_bytes() + b"\n# graph mutation fixture\n")
        shell = roots["avm-routing"] / "tools/contracts/acceptance/avm-routing.sh"
        replace_bytes(shell, shell.read_bytes() + b"\n# graph mutation fixture\n")
        fixture = roots["schedule"] / "tools/contracts/acceptance/schedule-fixture.json"
        replace_bytes(fixture, fixture.read_bytes() + b"\n")
        wire = roots["wire"] / "tools/tolk/fixtures/wire.json"
        replace_bytes(wire, wire.read_bytes() + b"\n")
        toggle = roots["toggle"] / "tools/tolk/tests/compat/toggle/verification/BUILD.bazel"
        replace_bytes(toggle, toggle.read_bytes() + b"\n# graph mutation fixture\n")
        for variant, name in (("accounting", "pair.subject.tolk.in"), ("accounting-docs", "README.md")):
            path = roots[variant] / "tools/tolk/research/accounting" / name
            replace_bytes(path, path.read_bytes() + b"\n")
        # A check added next to an inspection module must be executed even
        # when the evidence matrix does not reference it.
        inspection = roots["inspection"] / "tools/contracts/acceptance/inspect_balances_test.py"
        replace_bytes(inspection, b"import unittest, inspect_balances\n"
                                  b"class BalanceTests(unittest.TestCase):\n"
                                  b"    def test_entrypoint(self): self.assertTrue(callable(inspect_balances.main))\n")
        selector = roots["selector"] / "tools/ci/src/inputs.rs"
        replace_bytes(selector, selector.read_bytes() + b"\n// updated fallback labels\n")
        transfer = roots["transfer"] / "nix/ci/tests/test_signed_transfer.py"
        replace_bytes(transfer, transfer.read_bytes() + b"\n# transfer test fixture\n")

        mode_file = roots["mode"] / "tools/contracts/acceptance/avm-routing.sh"
        detach(mode_file)
        mode_file.chmod(mode_file.stat().st_mode ^ 0o111)

        renamed = roots["rename"] / "tools/contracts/acceptance/schedule-fixture.json"
        renamed.rename(renamed.with_name("schedule-fixture-renamed.json"))

        workflow = roots["workflow"] / ".github/workflows/checks.yml"
        original = b"TVM cp0-arith-v1 at %s (12/919)"
        replacement = b"TVM cp0-arith-v1 evidence at %s (12/919)"
        contents = workflow.read_bytes()
        if contents.count(original) != 1:
            raise RuntimeError("expected one TVM qualification summary line in checks.yml")
        replace_bytes(workflow, contents.replace(original, replacement))

        lock = json.loads((cls.base / "flake.lock").read_text(encoding="utf-8"))
        nixpkgs_ref = input_ref(lock["nodes"]["nixpkgs"])
        overlay_ref = input_ref(lock["nodes"]["rust-overlay"])
        roots_expr = "\n".join(f"    {name} = ./{name};" for name in roots)
        expression = f'''let
  nixpkgs = builtins.getFlake "{nixpkgs_ref}";
  rust-overlay = builtins.getFlake "{overlay_ref}";
  system = "x86_64-linux";
  pkgs = import nixpkgs.outPath {{
    inherit system;
    overlays = [ rust-overlay.overlays.default ];
  }};
  roots = {{
{roots_expr}
  }};
  graph = root: (import (root + "/nix/ci/graph.nix") {{ inherit pkgs root; }}).ciGraph;
  missingFixtureFails = !(builtins.tryEval
    (builtins.deepSeq (graph roots.rename) true)).success;
in {{
  base = graph roots.base;
  pr146Before = graph roots.pr146-before;
  pr146After = graph roots.pr146-after;
  pr152Before = graph roots.pr152-before;
  pr152After = graph roots.pr152-after;
  readme = graph roots.readme;
  guide = graph roots.guide;
  viewer = graph roots.viewer;
  spec = graph roots.spec;
  routing = graph roots.routing;
  avmRouting = graph roots.avm-routing;
  schedule = graph roots.schedule;
  mode = graph roots.mode;
  workflow = graph roots.workflow;
  wire = graph roots.wire;
  toggle = graph roots.toggle;
  accounting = graph roots.accounting;
  accountingDocs = graph roots.accounting-docs;
  inspection = graph roots.inspection;
  selector = graph roots.selector;
  transfer = graph roots.transfer;
  inherit missingFixtureFails;
}}
'''
        expression_path = cls.work / "graph-expression.nix"
        expression_path.write_text(expression, encoding="utf-8")
        started = time.monotonic()
        proc = subprocess.run(
            [
                "nix", "eval", "--extra-experimental-features", "nix-command flakes",
                "--file", str(expression_path), "--json", "--show-trace",
            ],
            cwd=cls.work,
            env=os.environ.copy(),
            check=False,
            timeout=EVAL_TIMEOUT,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        cls.eval_seconds = time.monotonic() - started
        if proc.returncode:
            raise RuntimeError(f"Nix graph evaluation failed ({proc.returncode}):\n{proc.stderr}")
        cls.graphs = json.loads(proc.stdout)
        output_path = os.environ.get("RATTLE_GRAPH_OUTPUT")
        if output_path:
            Path(output_path).write_text(
                json.dumps(cls.graphs, indent=2, sort_keys=True) + "\n", encoding="utf-8"
            )

    @classmethod
    def tearDownClass(cls) -> None:
        cls.temp.cleanup()

    def test_pr146_metered_script(self) -> None:
        self.assertEqual(
            changed(self.graphs["pr146Before"], self.graphs["pr146After"], "checks"),
            {"contracts-evidence", "contracts-metered"},
        )
        self.assertEqual(changed(self.graphs["pr146Before"], self.graphs["pr146After"], "native"), set())

    def test_historical_diffs_are_covered_on_both_sides(self) -> None:
        for before, after, base, head, count in (
            ("pr146Before", "pr146After", *self.meter_pair, 1),
            ("pr152Before", "pr152After", PR152_TIP + "^", PR152_TIP, 23),
        ):
            with self.subTest(head=head):
                data = self.work / "coverage.json"
                data.write_text(json.dumps({"base": self.graphs[before], "head": self.graphs[after]}))
                command = [sys.executable, "-B", ".github/scripts/nix_coverage.py", base, head, str(data)]
                if os.environ.get("NIX_COVERAGE_STORE_DIR"):
                    command.extend(["--store-dir", os.environ["NIX_COVERAGE_STORE_DIR"]])
                report = subprocess.check_output(command, cwd=ROOT, text=True)
                self.assertIn(f"verified for {count} changed path", report)

    def test_pr152_wc_docs_ci_and_evidence(self) -> None:
        self.assertEqual(
            changed(self.graphs["pr152Before"], self.graphs["pr152After"], "checks"),
            {"contracts-evidence", "documentation", "wc-spec", "repo-ci"},
        )
        self.assertEqual(changed(self.graphs["pr152Before"], self.graphs["pr152After"], "native"), set())

    def test_readme_is_documentation_only(self) -> None:
        self.assertEqual(changed(self.graphs["base"], self.graphs["readme"], "checks"), {"documentation"})
        self.assertEqual(changed(self.graphs["base"], self.graphs["readme"], "native"), set())

    def test_new_unreferenced_specification_is_documentation_only(self) -> None:
        self.assertEqual(changed(self.graphs["base"], self.graphs["spec"], "checks"), {"documentation"})
        self.assertEqual(changed(self.graphs["base"], self.graphs["spec"], "native"), set())

    def test_preview_and_lesson_inputs_select_documentation_only(self) -> None:
        for variant in ("guide", "viewer"):
            with self.subTest(change=variant):
                self.assertEqual(changed(self.graphs["base"], self.graphs[variant], "checks"),
                                 {"documentation"})
                self.assertEqual(changed(self.graphs["base"], self.graphs[variant], "native"), set())

    def test_tolk_wire_vectors_reach_unit_and_acceptance(self) -> None:
        self.assertEqual(changed(self.graphs["base"], self.graphs["wire"], "checks"), set())
        self.assertEqual(changed(self.graphs["base"], self.graphs["wire"], "native"),
                         {"unit", "acceptance"})

    def test_toggle_build_recipe_only_reaches_acceptance(self) -> None:
        self.assertEqual(changed(self.graphs["base"], self.graphs["toggle"], "checks"), set())
        self.assertEqual(changed(self.graphs["base"], self.graphs["toggle"], "native"),
                         {"acceptance"})

    def test_accounting_subject_does_not_run_acceptance(self) -> None:
        self.assertEqual(changed(self.graphs["base"], self.graphs["accounting"], "checks"), set())
        self.assertEqual(changed(self.graphs["base"], self.graphs["accounting"], "native"),
                         {"accounting"})

    def test_accounting_readme_is_documentation_only(self) -> None:
        self.assertEqual(changed(self.graphs["base"], self.graphs["accountingDocs"], "checks"),
                         {"documentation"})
        self.assertEqual(changed(self.graphs["base"], self.graphs["accountingDocs"], "native"), set())

    def test_inspection_companion_has_an_executable_consumer(self) -> None:
        self.assertIn("contracts-inspection",
                      changed(self.graphs["base"], self.graphs["inspection"], "checks"))
        self.assertEqual(changed(self.graphs["base"], self.graphs["inspection"], "native"), set())

    def test_selector_labels_do_not_invalidate_native_tools(self) -> None:
        self.assertEqual(changed(self.graphs["base"], self.graphs["selector"], "checks"), {"repo-ci"})
        self.assertEqual(changed(self.graphs["base"], self.graphs["selector"], "native"), set())

    def test_signed_transfer_test_selects_its_host_job(self) -> None:
        self.assertEqual(changed(self.graphs["base"], self.graphs["transfer"], "checks"), set())
        self.assertEqual(changed(self.graphs["base"], self.graphs["transfer"], "native"), {"graph"})

    def test_routing_python_consumers(self) -> None:
        self.assertEqual(
            changed(self.graphs["base"], self.graphs["routing"], "checks"),
            {
                "contracts-evidence", "contracts-deliveries", "contracts-limits",
                "contracts-metered", "contracts-probes", "contracts-shellnet",
            },
        )
        self.assertEqual(changed(self.graphs["base"], self.graphs["routing"], "native"), set())

    def test_avm_routing_shell_consumers(self) -> None:
        self.assertEqual(
            changed(self.graphs["base"], self.graphs["avmRouting"], "checks"),
            {"contracts-deliveries", "contracts-evidence"},
        )
        self.assertEqual(changed(self.graphs["base"], self.graphs["avmRouting"], "native"), set())

    def test_schedule_fixture_is_scoped_to_schedules(self) -> None:
        self.assertEqual(changed(self.graphs["base"], self.graphs["schedule"], "checks"), {"contracts-schedules"})
        self.assertEqual(changed(self.graphs["base"], self.graphs["schedule"], "native"), set())

    def test_executable_mode_is_in_source_graph(self) -> None:
        self.assertEqual(
            changed(self.graphs["base"], self.graphs["mode"], "checks"),
            {"contracts-deliveries", "contracts-evidence"},
        )
        self.assertEqual(changed(self.graphs["base"], self.graphs["mode"], "native"), set())

    def test_renamed_explicit_input_fails_evaluation(self) -> None:
        self.assertTrue(self.graphs["missingFixtureFails"])

    def test_workflow_body_edit_is_scoped(self) -> None:
        self.assertEqual(
            changed(self.graphs["base"], self.graphs["workflow"], "checks"),
            {"repo-ci", "repo-lint"},
        )
        self.assertEqual(changed(self.graphs["base"], self.graphs["workflow"], "native"), {"tvm"})

    def test_graph_eval_completed_once(self) -> None:
        self.assertGreater(self.eval_seconds, 0)
        print(f"\nNix graph evaluation for all scenarios: {self.eval_seconds:.1f}s")


if __name__ == "__main__":
    unittest.main(verbosity=2)
