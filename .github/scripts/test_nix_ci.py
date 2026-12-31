"""Replay the exact CI / verified step without GitHub or checkout credentials."""
import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest
from unittest.mock import patch


WORKFLOW = Path(__file__).resolve().parents[1] / "workflows/checks.yml"
GATE = WORKFLOW.read_text().split("\n  verified:\n", 1)[1]
SCRIPT = textwrap.dedent(GATE.split("        run: |\n", 1)[1].split("\n      - if:", 1)[0])
JOBS = GATE.split("    needs: [", 1)[1].split("]", 1)[0].split(", ")


class FunctionalStatus(unittest.TestCase):
    def setUp(self):
        self.jobs = {key: {"result": "skipped", "outputs": {}} for key in JOBS}
        self.jobs["changes"]["result"] = "success"
        flags = "graph lint python helpers java bootstrap antt contracts callers installer bazel unit acceptance accounting fixtures wasm tvm"
        self.plan = dict.fromkeys(flags.split(), "false")
        self.jobs["changes"]["outputs"] = self.plan

    def check(self, success, event="pull_request"):
        with tempfile.TemporaryDirectory() as work:
            result = subprocess.run(["bash", "-c", SCRIPT], text=True, capture_output=True,
                                    env=dict(os.environ, RESULTS=json.dumps(self.jobs), EVENT=event,
                                             RUNNER_TEMP=work, GITHUB_STEP_SUMMARY=work + "/summary"))
            self.assertEqual(result.returncode == 0, success, result.stderr)

    def test_selective_and_incomplete(self):
        self.check(True)
        self.plan.update(lint="true", contracts="true")
        self.jobs["checks"]["result"] = "success"
        for state in ("skipped", "failure", "cancelled", "success"):
            self.jobs["contracts"]["result"] = state
            self.check(state == "success")
        del self.plan["python"]
        self.check(False)

    def test_fixture_fallback(self):
        self.plan.update(acceptance="true", fixtures="true", bazel="true")
        self.jobs["bazel"]["result"] = "success"
        self.check(False)
        self.jobs["bazel"]["outputs"]["isolated"] = "true"
        self.check(True)
        self.jobs["bazel"]["outputs"]["isolated"] = "false"
        self.jobs["tolk-fallback"]["result"] = "success"
        self.check(True)

    def test_shared_kernels(self):
        self.plan.update(wasm="true", tvm="true")
        self.jobs["tvm"]["result"] = "success"
        self.check(True, "push")
        self.jobs["wasm"]["result"] = "success"
        self.check(False)
        self.jobs["kernels"]["result"] = "success"
        self.check(True)

    def test_failed_or_missing_jobs(self):
        self.jobs["changes"]["result"] = "failure"
        self.check(False)
        self.jobs["changes"]["result"] = "success"
        del self.jobs["installer"]
        self.check(False)

    def test_matrix_requires_real_work(self):
        self.plan.update(metadata="false", groups="[0]")
        with patch.dict(os.environ, ENGINE="enabled"):
            self.check(False)
            self.jobs["realize"]["result"] = "success"
            self.check(True)
            self.plan["groups"] = "[]"
            self.jobs["realize"]["result"] = "skipped"
            self.check(True)
            self.plan["metadata"] = "true"
            self.check(False)

    def test_graph_migration_requires_actual_regressions(self):
        self.plan["graph"] = "true"
        self.check(False)
        self.jobs["graph"]["result"] = "success"
        self.check(True)
        self.jobs["graph"]["result"] = "cancelled"
        self.check(False)


class Plans(unittest.TestCase):
    def setUp(self):
        import nix_ci as ci
        self.ci = ci
        self.drv = "/nix/store/" + "a" * 32 + "-example.drv"
        self.producer = dict(sha="0" * 40, status="success", run="321", attempt="1")
        self.state = dict(graph={"checks": {"example": self.drv}, "native": {"tvm": self.drv}},
                          actions={"example": "execute", "tvm": "inherit"}, groups=[["example"]],
                          baseline="verified", outputs={"example": self.drv[:-4]},
                          inherited={"tvm": dict(self.producer, drv=self.drv, job="tvm")})
        self.record = dict(index=0, plan=ci.digest(self.state), results={
            "example": dict(drv=self.drv, out=self.drv[:-4], bytes=17, nar="sha256-" + "Z" * 43 + "=")})

    def test_bound_and_total(self):
        keys = {f"target-{x}" for x in range(500)}
        groups = self.ci.groups(keys)
        self.assertLessEqual(len(groups), 32)
        self.assertCountEqual([k for group in groups for k in group], keys)
        self.assertEqual(self.ci.groups([]), [])

    def test_reconcile(self):
        self.assertEqual(set(self.ci.reconcile(self.state, [self.record])), {"example", "tvm"})
        for items in ([], [self.record] * 2, [dict(self.record, index=-1)],
                      [dict(self.record, plan="wrong")], [dict(self.record, results={})]):
            with self.assertRaises(ValueError):
                self.ci.reconcile(self.state, items)
        self.record["results"]["example"]["drv"] += "other"
        with self.assertRaises(ValueError):
            self.ci.reconcile(self.state, [self.record])

    def test_worker_checks_inventory_and_selected_derivations_only(self):
        state = copy.deepcopy(self.state)
        state["graph"]["checks"]["other"] = self.drv.replace("example", "other")
        state["intermediates"] = {"example": []}
        group = {"inventory": {"native": ["tvm"], "checks": ["example", "other"]},
                 "checks": {"example": self.drv}, "outputs": state["outputs"],
                 "intermediates": {"example": []}}
        with patch.object(self.ci, "command", return_value=json.dumps(group)) as call:
            self.ci.instantiate_group(state, ["example"])
            self.assertIn("--apply", call.call_args.args)
            self.assertNotIn('"other"', call.call_args.args[-1])
            for keys in ([], ["missing"], ["example", "example"]):
                with self.assertRaisesRegex(ValueError, "invalid worker group"):
                    self.ci.instantiate_group(state, keys)
            self.assertEqual(call.call_count, 1)
        for field in ("checks", "inventory", "outputs", "intermediates"):
            invalid = dict(group, **{field: {}})
            with patch.object(self.ci, "command", return_value=json.dumps(invalid)), \
                    self.assertRaisesRegex(ValueError, "worker graph mismatch"):
                self.ci.instantiate_group(state, ["example"])

    def test_intermediate_results_must_belong_to_the_plan(self):
        state = copy.deepcopy(self.state)
        path = "/nix/store/" + "b" * 32 + "-guest"
        state["intermediates"] = {"example": [path]}
        self.ci.validate_intermediates(state["outputs"], state["intermediates"])
        receipt = dict(self.record, plan=self.ci.digest(state))
        item = {"out": path, "nar": "sha256-" + "Z" * 43 + "=", "bytes": 892}
        receipt["results"]["example"]["intermediates"] = [item]
        self.ci.reconcile(state, [receipt])
        for invalid in ([item, item], [dict(item, out=path + "-not-owned")],
                        [dict(item, bytes=-1)], [dict(item, nar="wrong")]):
            receipt["results"]["example"]["intermediates"] = invalid
            with self.assertRaises(ValueError):
                self.ci.reconcile(state, [receipt])
        with self.assertRaises(ValueError):
            self.ci.reconcile(state, [dict(receipt, intermediates=[item])])

    def test_cached_report_does_not_require_realizing_missing_inputs(self):
        guest = "/nix/store/" + "b" * 32 + "-guest"
        drvs = {"example": self.drv}
        with patch.object(self.ci, "command", return_value=guest) as call:
            self.assertEqual(self.ci.realized_intermediates(["example"], drvs,
                             {"example": [guest]}), {"example": []})
            call.assert_called_once_with("nix-store", "--check-validity", "--print-invalid", guest)
        with patch.object(self.ci, "command", side_effect=["", self.drv]):
            with self.assertRaises(ValueError):
                self.ci.realized_intermediates(["example"], drvs, {"example": [guest]})

    def test_cli_children_have_no_workflow_credentials_or_command_files(self):
        private = {"GH_TOKEN", "GITHUB_TOKEN", "GITHUB_ENV", "GITHUB_PATH", "GITHUB_OUTPUT",
                   "GITHUB_STATE", "GITHUB_STEP_SUMMARY"}
        with patch.dict(os.environ, dict.fromkeys(private, "not-for-children")):
            self.assertFalse(private.intersection(self.ci.child_environment()))

    def test_all_inherited(self):
        state = dict(self.state, actions=dict.fromkeys(self.state["actions"], "inherit"), groups=[])
        state["inherited"] = dict(self.state["inherited"],
                                  example=self.producer | self.record["results"]["example"])
        self.ci.reconcile(state, [])
        state["baseline"] = None
        with self.assertRaises(ValueError):
            self.ci.reconcile(state, [])

    def test_unprotected_delta_cannot_inherit_or_omit_a_change(self):
        state = dict(self.state, scope="delta", event="pull_request", base="a" * 40,
                     baseline=None, inherited={},
                     compared={"example": self.drv.replace("example", "prior"), "tvm": self.drv},
                     actions={"example": "execute", "tvm": "unaffected"})
        receipt = dict(self.record, plan=self.ci.digest(state))
        self.assertEqual(self.ci.reconcile(state, [receipt]), {"example": self.drv})
        for change in (dict(actions=dict(state["actions"], tvm="inherit")),
                       dict(baseline="unverified"), dict(event="schedule"),
                       dict(inherited=self.state["inherited"]), dict(compared={"tvm": self.drv}),
                       dict(actions=dict.fromkeys(state["actions"], "unaffected"), groups=[])):
            invalid = dict(state, **change)
            with self.assertRaises(ValueError):
                self.ci.reconcile(invalid, [] if not invalid["groups"] else
                                  [dict(receipt, plan=self.ci.digest(invalid))])

    def test_delta_is_never_an_attestable_snapshot(self):
        state = dict(self.state, scope="delta", event="push", base="a" * 40,
                     actions=dict.fromkeys(self.state["actions"], "unaffected"),
                     groups=[], inherited={}, baseline=None,
                     compared=dict.fromkeys(self.state["actions"], self.drv),
                     attempt="1", run="11", sha="1" * 40, repository="owner/repo",
                     schema=self.ci.SCHEMA, platform=self.ci.PLATFORM, tree="2" * 40,
                     controller="3" * 64, planningMs=23)
        outputs = {key: self.ci.encode(value) for key, value in self.ci.flags(set()).items()}
        outputs.update(groups="[]", fresh_baseline="false")
        jobs = {"changes": dict(result="success", outputs=outputs), "realize": {"result": "skipped"}}
        with tempfile.TemporaryDirectory() as tmp, patch.object(self.ci, "load_plan", return_value=state):
            with patch.dict(os.environ, RUNNER_TEMP=tmp, RESULTS=self.ci.encode(jobs),
                            GITHUB_STEP_SUMMARY=tmp + "/summary"):
                self.ci.gate(Path(tmp) / "receipts")
                self.assertFalse((Path(tmp) / "snapshot.json").exists())
                record = self.ci.decode((Path(tmp) / "delta.json").read_text())
                self.assertEqual(record["verified"], {})
                self.assertEqual(record["evidence"], {})
                self.assertEqual(record["scope"], "delta")

    def test_protection_and_missing_baseline(self):
        ci = self.ci
        with patch.object(ci, "main_protected", return_value=True), \
                patch.object(ci, "baseline", return_value=None):
            with self.assertRaisesRegex(ValueError, "No attested"):
                ci.comparison("a" * 40, "pull_request")
            self.assertEqual(ci.comparison("a" * 40, "push"), (None, "complete"))
        with patch.object(ci, "main_protected", return_value=False), \
                patch.object(ci, "baseline") as trusted:
            self.assertEqual(ci.comparison("a" * 40, "pull_request"), (None, "delta"))
            with patch.object(ci, "policy_paths", return_value=set()):
                self.assertEqual(ci.comparison("a" * 40, "push"), (None, "complete"))
            trusted.assert_not_called()
        with patch.dict(os.environ, GITHUB_REPOSITORY="owner/repo", GITHUB_REF_PROTECTED="false"), \
                patch.object(ci, "command", return_value="unknown"):
            self.assertFalse(ci.main_protected("push"))
            with self.assertRaisesRegex(ValueError, "unknown main protection"):
                ci.main_protected("pull_request")

    def test_pair_keeps_both_trees_and_propagates_failures(self):
        ci = self.ci
        def evaluate(ref="."):
            return ("head" if ref == "." else "base", {}, {})

        with patch.object(ci, "export_tree"), patch.object(ci, "graph", side_effect=evaluate):
            self.assertEqual(ci.graph_pair("rev"), (("head", {}, {}), "base"))
        for failing in ("head", "base"):
            def reject(ref="."):
                result = evaluate(ref)
                if result[0] == failing:
                    raise ValueError(failing)
                return result
            with patch.object(ci, "export_tree"), patch.object(ci, "graph", side_effect=reject), \
                    self.assertRaisesRegex(ValueError, failing):
                ci.graph_pair("rev")

    def test_changed_sources_with_changed_recipes_require_both_results(self):
        ci = self.ci
        old = self.drv.replace("example", "old")
        approved = self.drv.replace("example", "approved")
        baseline = {"example": old}
        tested = {"checks": {"example": approved}, "native": {}}
        outputs = {"example": approved[:-4]}
        with self.assertRaisesRegex(ValueError, "omits affected"):
            ci.extra_recipes(baseline, baseline, tested, outputs)
        extra = ci.extra_recipes(baseline, {"example": self.drv}, tested, outputs)
        self.assertEqual(extra, {"example": {"drv": approved, "out": approved[:-4]}})
        state = dict(self.state, approved=extra, event="pull_request")
        receipt = dict(self.record, plan=ci.digest(state))
        with self.assertRaisesRegex(ValueError, "incomplete base"):
            ci.reconcile(state, [receipt])
        receipt["approved"] = {"example": dict(self.record["results"]["example"], **extra["example"])}
        self.assertIn("example", ci.reconcile(state, [receipt]))
        receipt["approved"]["example"]["drv"] = self.drv
        with self.assertRaisesRegex(ValueError, "invalid base recipe"):
            ci.reconcile(state, [receipt])

    def test_no_unknown_or_missing_decisions(self):
        for actions in ({}, {"tvm": "inherit", "example": "skip"}):
            with self.assertRaises(ValueError):
                self.ci.reconcile(dict(self.state, actions=actions), [])
        with self.assertRaises(ValueError):
            self.ci.decode('{"foo":1,"foo":2}')

    def test_native_suites(self):
        flags = self.ci.flags({"repo-ci", "metadata", "wasm-orders", "wasm-linked"})
        self.assertEqual(flags["suites"], ["linked", "orders"])
        self.assertTrue(flags["python"] and flags["metadata"] and flags["wasm"])
        self.assertFalse(flags["contracts"] or flags["unit"] or flags["tvm"])

    def test_native_executions_require_matching_members_and_compiler(self):
        ci = self.ci
        jobs = {"wasm": dict(result="success", outputs=dict(suites='["orders"]', digest="c" * 64)),
                "bazel": dict(result="success", outputs=dict(compiler="true", executed="false",
                              total_tests="10", impacted_tests="2")),
                "tolk": dict(result="success", outputs=dict(compiler_match="false", digest="d" * 64,
                             acceptance="success", accounting="skipped",
                             native="success", models="success", unit="skipped"))}
        selected = ci.flags({"wasm-orders", "wasm-finite", "acceptance", "bazel"})
        with self.assertRaises(ValueError):
            ci.native_result("wasm-orders", jobs, selected, False)
        with self.assertRaises(ValueError):
            ci.native_result("unit", jobs, selected, False)
        self.assertEqual(ci.native_result("acceptance", jobs, selected, False)["compiler"], "d" * 64)
        self.assertEqual(ci.native_result("bazel", jobs, selected, False)["tests"], 2)
        with self.assertRaises(ValueError):
            ci.native_result("bazel", jobs, selected, True)
        jobs["tolk"]["outputs"]["native"] = "skipped"
        with self.assertRaises(ValueError):
            ci.native_result("bazel", jobs, selected, False)
        jobs["bazel"]["outputs"].update(compiler="false", impacted_tests="10")
        with self.assertRaises(ValueError):
            ci.native_result("bazel", jobs, selected, True)
        jobs["bazel"]["outputs"]["executed"] = "true"
        self.assertTrue(ci.native_result("bazel", jobs, selected, True)["executed"])

    def test_revert_to_reference_runs_affected_bazel_tests_and_skips_packaged_native(self):
        ci = self.ci
        selected = ci.flags({"bazel", "acceptance"})
        impact = dict(compiler="true", executed="true", total_tests="10", impacted_tests="2")
        models = dict(compiler_match="true", native="skipped", models="success",
                      acceptance="success", accounting="skipped")
        jobs = {"bazel": dict(result="success", outputs=impact),
                "tolk": dict(result="success", outputs=models)}
        self.assertEqual(ci.native_result("acceptance", jobs, selected, False)["compiler"], "reference")
        self.assertEqual(ci.native_result("bazel", jobs, selected, False),
                         dict(job="bazel", compilerChanged=True, tests=2, totalTests=10, executed=True))
        with patch.dict(impact, executed="false"):
            with self.assertRaisesRegex(ValueError, "Bazel test execution"):
                ci.native_result("bazel", jobs, selected, False)
            with patch.dict(impact, impacted_tests="0"):
                self.assertFalse(ci.native_result("bazel", jobs, selected, False)["executed"])
        for wrong in ({"compiler_match": ""}, {"native": "success"}, {"native": "cancelled"}):
            with self.subTest(wrong=wrong), patch.dict(models, wrong):
                for key in ("acceptance", "bazel"):
                    with self.assertRaises(ValueError):
                        ci.native_result(key, jobs, selected, False)
        for missing in ({"bazel": jobs["bazel"]}, jobs | {"tolk": dict(result="skipped")}):
            with self.assertRaisesRegex(ValueError, "missing Tolk compiler job"):
                ci.native_result("bazel", missing, selected, False)
        with self.assertRaisesRegex(ValueError, "missing Tolk compiler job"):
            ci.native_result("bazel", jobs, ci.flags({"bazel"}), False)

    def test_bazel_coverage_without_a_compiler_change_or_on_a_full_run(self):
        ci = self.ci
        selected = ci.flags({"bazel"})
        impact = dict(compiler="false", executed="true", total_tests="10", impacted_tests="2")
        jobs = {"bazel": dict(result="success", outputs=impact)}
        self.assertTrue(ci.native_result("bazel", jobs, selected, False)["executed"])
        impact.update(compiler="true", impacted_tests="10")
        self.assertTrue(ci.native_result("bazel", jobs, selected, True)["executed"])
        impact.update(executed="false")
        with self.assertRaisesRegex(ValueError, "Bazel test execution"):
            ci.native_result("bazel", jobs, selected, True)

    def test_tolk_requires_the_exact_model_suites_for_either_compiler(self):
        ci = self.ci
        for match in (True, False):
            outputs = dict(compiler_match=ci.encode(match), digest="d" * 64,
                           native="skipped" if match else "success", models="success",
                           acceptance="skipped", accounting="success")
            jobs = {"tolk": dict(result="success", outputs=outputs)}
            selected = ci.flags({"accounting"})
            self.assertEqual(ci.native_result("accounting", jobs, selected, False)["compiler"],
                             "reference" if match else "d" * 64)
            for wrong in ({"accounting": "skipped"}, {"accounting": "failure"},
                          {"acceptance": "success"}, {"acceptance": ""}):
                with self.subTest(match=match, wrong=wrong), patch.dict(outputs, wrong):
                    with self.assertRaisesRegex(ValueError, "wrong Tolk result"):
                        ci.native_result("accounting", jobs, selected, False)

    def test_receipt_identity_and_output(self):
        for field, invalid in (("bytes", -1), ("bytes", True), ("out", "/nix/store/" + "b" * 32 + "-other"),
                               ("nar", "sha256-invalid")):
            receipt = copy.deepcopy(self.record)
            receipt["results"]["example"][field] = invalid
            with self.assertRaises(ValueError):
                self.ci.reconcile(self.state, [receipt])
        for bad in ([], [["example"], ["example"]], [["tvm"]]):
            with self.assertRaises(ValueError):
                self.ci.reconcile(dict(self.state, groups=bad), [self.record])

    def test_inheritance_requires_original_producer(self):
        for field, invalid in (("sha", ""), ("status", "skipped"), ("run", "-1"),
                               ("attempt", "0"), ("job", "wasm"), ("drv", self.drv + "x")):
            state = copy.deepcopy(self.state)
            state["inherited"]["tvm"][field] = invalid
            with self.assertRaises(ValueError):
                self.ci.reconcile(state, [dict(self.record, plan=self.ci.digest(state))])

    def test_single_group_download(self):
        # download-artifact extracts a single match directly into the supplied path.
        single, = (step for step in GATE.split("\n      - ")
                   if "outputs.groups == '[0]'" in step and "actions/download-artifact@" in step)
        with tempfile.TemporaryDirectory() as tmp:
            step = single.replace("${{ runner.temp }}", tmp).replace("${{ github.run_attempt }}", "2")
            inputs = dict(line.strip().split(": ", 1) for line in step.split("        with:\n")[1].splitlines()
                          if line.strip())
            self.assertEqual(inputs["name"], "receipt-2-0")
            folder = Path(inputs["path"])
            self.assertEqual(folder, Path(tmp) / "receipts" / inputs["name"])
            folder.mkdir(parents=True)
            self.ci.write(folder / "group-0.json", self.record)
            self.assertEqual(self.ci.read_receipts(Path(tmp) / "receipts", {"attempt": "2"}), [self.record])

    def test_duplicate_and_wrong_attempt_artifacts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / "receipt-2-0"
            folder.mkdir()
            self.ci.write(folder / "group-0.json", self.record)
            self.assertEqual(self.ci.read_receipts(root, {"attempt": "2"}), [self.record])
            with self.assertRaises(ValueError):
                self.ci.read_receipts(root, {"attempt": "3"})
            self.ci.write(folder / "other.json", self.record)
            with self.assertRaises(ValueError):
                self.ci.read_receipts(root, {"attempt": "2"})

    def test_full_snapshot_carries_native_and_inherited_results(self):
        state = copy.deepcopy(self.state)
        state.update(attempt="3", run="45", sha="1" * 40, repository="owner/repo",
                     schema=self.ci.SCHEMA, platform=self.ci.PLATFORM, tree="2" * 40,
                     controller="3" * 64, planningMs=34)
        for key in ("wasm-linked", "callers", "antt"):
            state["graph"]["native"][key] = self.drv
            state["actions"][key] = "execute"
        planned = self.ci.flags({"wasm-linked", "callers", "antt"})
        outputs = {key: self.ci.encode(value) for key, value in planned.items()}
        outputs.update(groups="[0]", fresh_baseline="false")
        jobs = {key: {"result": "success"}
                for key in ("changes", "realize", "wasm", "caller-contracts", "kernels")}
        jobs["changes"]["outputs"] = outputs
        jobs["wasm"]["outputs"] = {"suites": '["linked"]', "digest": "a" * 64}
        with tempfile.TemporaryDirectory() as tmp, patch.object(self.ci, "load_plan", return_value=state):
            path = Path(tmp)
            directory = path / "receipts/receipt-3-0"
            directory.mkdir(parents=True)
            self.ci.write(directory / "group-0.json", dict(self.record,
                          plan=self.ci.digest(state), elapsedMs=317))
            with patch.dict(os.environ, RUNNER_TEMP=tmp, RESULTS=self.ci.encode(jobs),
                            GITHUB_STEP_SUMMARY=tmp + "/summary"):
                self.ci.gate(path / "receipts")
                record = self.ci.decode((path / "snapshot.json").read_text())
                self.assertEqual(record["evidence"]["tvm"]["run"], "321")
                self.assertEqual(record["evidence"]["example"]["run"], "45")
                self.assertEqual(record["evidence"]["wasm-linked"]["job"], "wasm")
                for job in ("wasm", "kernels", "realize", "caller-contracts"):
                    jobs[job]["result"] = "skipped"
                    os.environ["RESULTS"] = self.ci.encode(jobs)
                    with self.assertRaises(ValueError):
                        self.ci.gate(path / "receipts")
                    jobs[job]["result"] = "success"
