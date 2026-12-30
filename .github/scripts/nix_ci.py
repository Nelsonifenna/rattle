"""Evaluate the locked Rattle graph, execute bounded groups and verify every result."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from nix_metrics import NixBuildError, run_build

HERE = Path(__file__).resolve().parents[2]
NATIVE = set("metadata graph bazel installer callers tvm unit acceptance accounting antt".split())
SUITES = "integration linked finite orders execution counter".split()
NATIVE.update("wasm-" + suite for suite in SUITES)
FLAGS = ("metadata graph lint python helpers java bootstrap antt contracts callers installer bazel "
         "unit acceptance accounting fixtures wasm tvm warm_only").split()
STORE = r"/nix/store/[0123456789abcdfghijklmnpqrsvwxyz]{32}-[a-zA-Z0-9+._?=-]+"
NAR = r"sha256-[A-Za-z0-9+/]{43}="
SCHEMA = "rattle.ci.v1"
PLATFORM = "x86_64-linux"
NIX = ("--no-update-lock-file", "--no-accept-flake-config",
       "--option", "allow-import-from-derivation", "false")
WORKFLOW = ".github/workflows/checks.yml"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def child_environment():
    env = os.environ.copy()
    for key in ("GH_TOKEN", "GITHUB_TOKEN", "GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH",
                "GITHUB_STEP_SUMMARY", "GITHUB_STATE"):
        env.pop(key, None)
    return env


def command(*args, stdin=None):
    env = os.environ.copy() if args[0] == "gh" else child_environment()
    return subprocess.run(args, input=stdin, env=env, text=True, check=True,
                          stdout=subprocess.PIPE).stdout.strip()


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"duplicate key {key}")
        result[key] = value
    return result


def decode(raw):
    return json.loads(raw, object_pairs_hook=unique)


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def digest(value):
    return hashlib.sha256(encode(value).encode()).hexdigest()


def write(path, value):
    Path(path).write_text(encode(value) + "\n")


def output(key, value):
    with open(os.environ["GITHUB_OUTPUT"], "a") as stream:
        print(key + "=" + encode(value), file=stream)


def validate_graph(data, outputs):
    require(set(data) == {"native", "checks"}, "invalid graph")
    require(set(data["native"]) == NATIVE, "incomplete native inventory")
    inventory = decode((HERE / "nix/ci/inventory.json").read_text())
    require(len(inventory) == len(set(inventory)) and set(data["checks"]) == set(inventory),
            "unexpected Nix inventory")
    require(data["checks"] and not NATIVE.intersection(data["checks"]), "invalid check namespace")
    for key, drv in (data["checks"] | data["native"]).items():
        require(re.fullmatch("[a-z][a-z0-9-]*", key) and re.fullmatch(STORE + r"\.drv", drv),
                f"bad derivation for {key}")
    require(set(outputs) == set(data["checks"]) and len(set(outputs.values())) == len(outputs),
            "incomplete or aliased store outputs")
    for key, path in outputs.items():
        require(re.fullmatch(STORE, path) and not path.endswith(".drv"), f"bad output for {key}")


def validate_intermediates(outputs, intermediates):
    require(isinstance(intermediates, dict) and outputs.keys() == intermediates.keys(),
            "incomplete intermediate inventory")
    for key, paths in intermediates.items():
        require(isinstance(paths, list) and len(paths) == len(set(paths))
                and outputs[key] not in paths, f"invalid cache roots for {key}")
        for path in paths:
            require(re.fullmatch(STORE, path) and not path.endswith(".drv"),
                    f"invalid intermediate output for {key}")


def graph(ref="."):
    plan = decode(command("nix", "eval", *NIX, "--json", ref + "#ciPlan"))
    validate_graph(plan["graph"], plan["outputs"])
    validate_intermediates(plan["outputs"], plan["intermediates"])
    return plan["graph"], plan["outputs"], plan["intermediates"]


def instantiate_group(state, keys):
    """Make this group's drvs available locally without forcing unrelated native trees."""
    checks = state["graph"]["checks"]
    require(keys and len(keys) == len(set(keys)) and set(keys) <= checks.keys() and
            all(re.fullmatch("[a-z][a-z0-9-]*", k) for k in keys), "invalid worker group")
    # Nix evaluates attribute values lazily. Request all names but only the
    # selected values. The controller and gate still check the complete plan.
    mask = " ".join(encode(key) + " = null;" for key in keys)
    select = "p: let take = builtins.intersectAttrs { " + mask + """ }; in {
      inventory = builtins.mapAttrs (_: attrs: builtins.attrNames attrs) p.graph;
      checks = take p.graph.checks;
      outputs = take p.outputs;
      intermediates = take p.intermediates;
    }"""
    actual = decode(command("nix", "eval", *NIX, "--json", ".#ciPlan", "--apply", select))
    expected = {"inventory": {family: sorted(members) for family, members in state["graph"].items()},
                "checks": {key: checks[key] for key in keys},
                "outputs": {key: state["outputs"][key] for key in keys},
                "intermediates": {key: state["intermediates"][key] for key in keys}}
    require(actual == expected, "worker graph mismatch")


def decisions(expected, previous, fresh=(), *, compare=False):
    reuse = "compare" if compare else "reusable"
    rows = "".join(f"{key}\t{drv}\t{previous.get(key, '-')}\t"
                   f"{'fresh' if key in fresh else reuse}\n"
                   for key, drv in sorted(expected.items()))
    raw = command("cargo", "run", "-q", "--locked", "--offline", "--manifest-path",
                  str(HERE / "tools/ci/Cargo.toml"), "--", "nix-plan", stdin=rows)
    result = unique(line.split("\t") for line in raw.splitlines())
    require(result.keys() == expected.keys(), "planner lost obligations")
    for key, action in result.items():
        reusable = key not in fresh and expected[key] == previous.get(key)
        same = "unaffected" if compare else "inherit"
        require(action == (same if reusable else "execute"), f"invalid decision for {key}")
    return result


def groups(keys):
    # Keep consumers of the AVM stand and the two compiler toolchains together.
    families = {}
    for key in sorted(keys):
        family = key.split("-")[0]
        if key in {"contracts-deliveries", "contracts-router-host", "contracts-shellnet"}:
            family = "avm-host"
        elif key in {"contracts-evidence", "contracts-probes", "contracts-inspection",
                     "contracts-schedules", "documentation", "wc-spec"}:
            family = "documents-and-python"
        families.setdefault(family, []).append(key)
    buckets = [[] for _ in range(32)]
    index = 0
    for family in families.values():
        for offset in range(0, len(family), 16):
            buckets[index % len(buckets)].extend(family[offset:offset + 16])
            index += 1
    return [bucket for bucket in buckets if bucket]


def flags(work):
    selected = {flag: flag in work for flag in FLAGS}
    selected["python"] = "repo-ci" in work  # native Bazel verification of the planner
    suites = [s for s in SUITES if "wasm-" + s in work]
    selected["wasm"] = bool(suites)
    return selected | {"suites": suites, "contract_steps": []}


def baseline(base):
    if not base:
        return None
    repo = os.environ["GITHUB_REPOSITORY"]
    with tempfile.TemporaryDirectory() as tmp:
        runs = decode(command("gh", "api", f"repos/{repo}/actions/workflows/checks.yml/runs"
                              f"?head_sha={base}&branch=main&status=completed&per_page=100"))
        for run in runs["workflow_runs"]:
            if (run["event"] not in ("push", "workflow_dispatch", "schedule") or
                    run["conclusion"] != "success" or
                    run["head_sha"] != base or run["head_branch"] != "main" or
                    run["path"] != WORKFLOW):
                continue
            artifact = f"verified-{base}-{run['run_attempt']}"
            items = decode(command("gh", "api", f"repos/{repo}/actions/runs/{run['id']}"
                                   f"/artifacts?name={artifact}"))
            if not any(a["name"] == artifact and not a["expired"] for a in items["artifacts"]):
                continue
            command("gh", "run", "download", str(run["id"]), "--repo", repo,
                    "--name", artifact, "--dir", tmp)
            path = Path(tmp) / "snapshot.json"
            command("gh", "attestation", "verify", str(path), "-R", repo,
                    "--signer-workflow", f"{repo}/{WORKFLOW}",
                    "--source-digest", base, "--source-ref", "refs/heads/main",
                    "--deny-self-hosted-runners")
            record = decode(path.read_text())
            require(record["schema"] == SCHEMA and record["scope"] == "complete" and
                    record["sha"] == base and
                    record["tree"] == command("git", "rev-parse", base + "^{tree}") and
                    record["repository"] == repo and record["run"] == str(run["id"]) and
                    record["attempt"] == str(run["run_attempt"]) and
                    record["platform"] == PLATFORM, "wrong baseline")
            validate_evidence(record["verified"], record["evidence"])
            return record
    return None


def export_tree(revision, dest, paths=()):
    dest.mkdir(exist_ok=True)
    with subprocess.Popen(["git", "archive", revision, *paths], stdout=subprocess.PIPE) as archive:
        subprocess.run(["tar", "-xf", "-", "-C", dest], stdin=archive.stdout, check=True)
        require(archive.wait() == 0, "could not export tree")


def policy_paths(rev):
    raw = command("git", "ls-tree", "-r", "-z", "--name-only", rev, "--",
                  "flake.nix", "flake.lock", "nix/ci")
    return {path for path in raw.split("\0") if path.endswith((".nix", ".lock", "/inventory.json"))}


def approved_graph(base, directory):
    export_tree("HEAD", directory)
    export_tree(base, directory, sorted(policy_paths(base)))
    return graph("path:" + str(directory))


def extra_recipes(previous, candidate, approved, outputs):
    extra = {}
    for key, drv in (approved["checks"] | approved["native"]).items():
        if drv == previous[key]:
            continue
        require(candidate[key] != previous[key], f"proposed graph omits affected check {key}")
        if key in approved["checks"] and drv != candidate[key]:
            extra[key] = {"drv": drv, "out": outputs[key]}
    return extra


def graph_pair(base):
    """Evaluate independent locked trees concurrently and propagate either failure."""
    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(max_workers=1) as pool:
        candidate = pool.submit(graph)
        old = Path(tmp) / "base"
        export_tree(base, old)
        prior, _, _ = graph("path:" + str(old))
        return candidate.result(), prior


def audit_sources(base, data, prior, previous=None):
    # Compare exact trees, including deleted paths. Treat a changed definition
    # as a recipe only when the protected controller knows its role.
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        observed = prior["native"] | prior["checks"]
        if previous is not None:
            require(observed == previous, "baseline derivations differ")
        previous = observed
        known = policy_paths(base)
        exemptions = {name: {"owner": "nix-plan", "reason": "locked graph definition"}
                      for name in known}
        path = tmp / "graphs.json"
        write(path, {"base": prior, "head": data, "dispositions": exemptions})
        args = []
        if os.environ.get("NIX_COVERAGE_STORE_DIR") and not os.environ.get("GITHUB_ACTIONS"):
            args = ["--store-dir", os.environ["NIX_COVERAGE_STORE_DIR"]]
        report = command("python3", "-B", str(HERE / ".github/scripts/nix_coverage.py"),
                         base, "HEAD", str(path), *args)
        extra = {}
        if os.environ["GITHUB_EVENT_NAME"] == "pull_request":
            require(known == policy_paths("HEAD"), "new or retired graph modules require policy review")
            if command("git", "diff", "--name-only", base, "HEAD", "--", *sorted(known)):
                # Evaluate the approved recipes against the same candidate sources.
                # A PR cannot remove a required check by shrinking its projection.
                protected, outputs, _ = approved_graph(base, tmp / "approved")
                candidate = data["checks"] | data["native"]
                extra = extra_recipes(previous, candidate, protected, outputs)
        return report, previous, extra


def main_protected(event):
    if event == "push":
        value = os.environ["GITHUB_REF_PROTECTED"]
    else:
        # A PR's ref is refs/pull/N/merge. Its own protection says nothing
        # about the main branch that supplied the controller and baseline.
        repo = os.environ["GITHUB_REPOSITORY"]
        value = command("gh", "api", f"repos/{repo}/branches/main", "--jq", ".protected")
    require(value in ("true", "false"), "unknown main protection state")
    return value == "true"


def comparison(base, event):
    if not base:
        return None, "complete"
    if not main_protected(event):
        # Unprotected main cannot publish a trusted snapshot. Limit this
        # verdict to the changed obligations and claim no prior successes.
        if event == "push" and "flake.nix" not in policy_paths(base):
            return None, "complete"
        return None, "delta"
    record = baseline(base)
    if not record:
        require(event != "pull_request",
                "No attested main baseline. Run Checks on main to establish it.")
    return record, "complete"


def binding():
    env = os.environ
    return dict(schema=SCHEMA, sha=env["GITHUB_SHA"], run=env["GITHUB_RUN_ID"],
                attempt=env["GITHUB_RUN_ATTEMPT"], repository=env["GITHUB_REPOSITORY"],
                event=env["GITHUB_EVENT_NAME"], platform=PLATFORM,
                head=env.get("PR_HEAD_SHA") or env["GITHUB_SHA"])


def plan(base):
    started = time.monotonic()
    event = os.environ["GITHUB_EVENT_NAME"]
    sha = command("git", "rev-parse", "HEAD")
    require(sha == os.environ["GITHUB_SHA"], "checkout mismatch")
    if event == "pull_request":
        parents = command("git", "show", "-s", "--format=%P", "HEAD").split()
        require(parents == [base, os.environ["PR_HEAD_SHA"]], "unexpected merge parents")
    elif event != "push" or base == "0" * 40:
        base = ""
    elif subprocess.run(["git", "merge-base", "--is-ancestor", base, sha]).returncode != 0:
        base = ""
    record, scope = comparison(base, event)
    if scope == "delta" or record:
        (data, outputs, intermediates), prior = graph_pair(base)
        report, previous, extra = audit_sources(base, data, prior, record["verified"] if record else None)
    else:
        data, outputs, intermediates = graph()
        report, previous, extra = "", {}, {}
    expected = data["native"] | data["checks"]
    if previous:
        require(previous.keys() == expected.keys(), "inventory changed, establish a new main baseline")
    if event == "pull_request":
        command("git", "diff", "--check", base, sha, "--", "*.md", "docs/llms.txt")
    action = decisions(expected, previous, compare=scope == "delta")
    work = {key for key, mode in action.items() if mode == "execute"}
    if "documentation" in work:
        command("cargo", "run", "-q", "--locked", "--offline", "--manifest-path",
                str(HERE / "tools/ci/Cargo.toml"), "--", "documentation")
    inherited = {key: record["evidence"][key] for key in expected.keys() - work} if record else {}
    validate_evidence({key: expected[key] for key in inherited}, inherited, outputs)
    chunks = groups(work & data["checks"].keys())
    state = dict(**binding(), base=base, tree=command("git", "rev-parse", "HEAD^{tree}"),
                 graph=data, outputs=outputs, intermediates=intermediates, scope=scope,
                 compared=previous if scope == "delta" else {}, approved=extra,
                 baseline=digest(record) if record else None,
                 inherited=inherited, actions=action, groups=chunks,
                 controller=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                 coverage=report.splitlines(),
                 planningMs=int((time.monotonic() - started) * 1000))
    write(os.environ["PLAN"], state)
    for key, value in flags(work).items():
        output(key, value)
    output("fresh_baseline", not previous)
    output("groups", list(range(len(chunks))))
    with open(os.environ["GITHUB_OUTPUT"], "a") as stream:
        print("plan_digest=" + digest(state), file=stream)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        print("### Verification plan\n", file=summary)
        if scope == "delta":
            print("Main is unprotected. This run checks the difference from the base tree. "
                  "It cannot publish a trusted snapshot or cache entries.\n", file=summary)
        print(f"Planned {len(expected)} checks in {state['planningMs']} ms. "
              f"Run {len(work)}, inherit {len(inherited)} from verified main.\n", file=summary)
        print("| Check | Decision | Reason |\n|---|---|---|", file=summary)
        for key in sorted(expected):
            reason = {"inherit": "signed baseline matches", "unaffected": "unchanged inputs",
                      "execute": "derivation changed" if key in previous else "no verified result"}[action[key]]
            if key in extra:
                reason += ", check both base and proposed recipes"
            print(f"| {key} | {action[key]} | {reason} |", file=summary)
        if report:
            print("\nCoverage of changed files is recorded in the plan artifact.\n", file=summary)
        if event == "pull_request" and command("git", "diff", "--name-only", base, sha, "--",
                                               "docs/", "guide/", ".github/scripts/site.sh", ".github/scripts/preview/",
                                               ".github/workflows/preview.yml"):
            number = int(os.environ["PR_NUMBER"])
            print(f"\n[Documentation preview for #{number}]"
                  f"(https://ever-guild.github.io/rattle/preview/?pr={number}&sha={state['head']})"
                  " becomes available when the preview deployment succeeds.",
                  file=summary)


def load_plan():
    state = decode(Path(os.environ["PLAN"]).read_text())
    require(digest(state) == os.environ["PLAN_DIGEST"], "plan digest mismatch")
    for key, value in binding().items():
        require(state[key] == value, f"stale plan {key}")
    require(state["controller"] == hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "worker controller differs from planner")
    validate_graph(state["graph"], state["outputs"])
    validate_intermediates(state["outputs"], state["intermediates"])
    return state


def realized_intermediates(keys, drvs, declared):
    """Keep useful build-time results without forcing a missing dependency on a hit."""
    roots = {path for key in keys for path in declared[key]}
    realized = {key: [] for key in keys}
    if not roots:
        return realized
    missing = set(command("nix-store", "--check-validity", "--print-invalid",
                          *sorted(roots)).splitlines())
    require(missing <= roots, "unexpected missing intermediate")
    for key in keys:
        available = set(declared[key]) - missing
        if available:
            closure = command("nix-store", "--query", "--requisites", "--include-outputs",
                              drvs[key]).splitlines()
            require(available <= set(closure), f"foreign intermediate for {key}")
            realized[key] = sorted(available)
    return realized


def execute(index):
    started = time.monotonic()
    state = load_plan()
    require(command("git", "rev-parse", "HEAD^{tree}") == state["tree"], "worker tree mismatch")
    require(0 <= index < len(state["groups"]), "unknown group")
    keys = state["groups"][index]
    instantiate_group(state, keys)
    additional = {}
    try:
        result, metrics = realize(keys, state["graph"], state["outputs"], state["intermediates"])
        also = sorted(state["approved"].keys() & set(keys))
        if also:
            with tempfile.TemporaryDirectory() as tmp:
                protected, fixed, _ = approved_graph(state["base"], Path(tmp) / "approved")
                for key in also:
                    require(state["approved"][key] == {"drv": protected["checks"][key], "out": fixed[key]},
                            f"base recipe differs from plan for {key}")
                additional, metrics["approved"] = realize(also, protected, fixed, dict.fromkeys(also, []))
    except NixBuildError as error:
        print(error.metrics.pop("stderrExcerpt", ""), file=sys.stderr)
        write(f"{os.environ['RUNNER_TEMP']}/failure-{index}.json",
              {"plan": digest(state), "index": index, "metrics": error.metrics})
        raise
    write(f"{os.environ['RUNNER_TEMP']}/group-{index}.json",
          {"plan": digest(state), "index": index, "results": result, "approved": additional, "metrics": metrics,
           "elapsedMs": int((time.monotonic() - started) * 1000)})


def realize(keys, data, outputs, intermediates):
    require(keys and len(keys) == len(set(keys)) and set(keys) <= data["checks"].keys(),
            "invalid build group")
    # graph() has already instantiated these exact derivations in this store.
    # Realize them together without re-evaluating the candidate flake.
    attrs = [data["checks"][key] + "^out" for key in keys]
    raw, metrics = run_build(["nix", "build", "--no-link", "--json", *NIX,
                              "--option", "fallback", "true", *attrs], child_environment())
    metrics.pop("stderrExcerpt", None)
    builds = unique((item["drvPath"], item["outputs"]) for item in decode(raw))
    require(builds == {data["checks"][key]: {"out": outputs[key]} for key in keys},
            "realized outputs differ from plan")
    available = realized_intermediates(keys, data["checks"], intermediates)
    paths = {outputs[key] for key in keys} | {p for values in available.values() for p in values}
    info = decode(command("nix", "path-info", "--json", "--json-format", "1", *sorted(paths)))
    require(set(info) == paths, "missing store paths")

    def item(path):
        metadata = info[path]
        require(metadata and re.fullmatch(NAR, metadata["narHash"]) and metadata["narSize"] > 0,
                f"missing realization for {path}")
        return {"out": path, "nar": metadata["narHash"], "bytes": metadata["narSize"]}

    result = {key: dict(item(outputs[key]), drv=data["checks"][key],
                        intermediates=[item(path) for path in available[key]]) for key in keys}
    return result, metrics


def native_job(key):
    if key.startswith("wasm-"):
        return "wasm"
    if key in {"unit", "acceptance", "accounting"}:
        return "tolk"
    return {"callers": "caller-contracts", "antt": "kernels"}.get(key, key)


def tolk_reference_match(outputs):
    match = outputs.get("compiler_match")
    require(match in ("true", "false"), "missing Tolk compiler comparison")
    pinned = match == "true"
    require(outputs.get("native") == ("skipped" if pinned else "success"), "missing compiler check")
    return pinned


def native_result(key, jobs, selected, fresh):
    job = native_job(key)
    require(jobs[job]["result"] == "success", f"missing job {job} for {key}")
    outputs = jobs[job].get("outputs", {})
    record = {"job": job}
    if job == "wasm":
        require(decode(outputs["suites"]) == selected["suites"], "wrong verified WASM suite set")
        record.update(suite=key.removeprefix("wasm-"), archive=outputs["digest"])
    elif key == "unit":
        require(outputs["unit"] == "success", "missing Tolk unit tests")
    elif job == "tolk":
        require(outputs["models"] == "success", "incomplete Tolk models")
        for suite in ("acceptance", "accounting"):
            require(outputs.get(suite) == ("success" if selected[suite] else "skipped"),
                    f"wrong Tolk result for {suite}")
        pinned = tolk_reference_match(outputs)
        record["compiler"] = "reference" if pinned else outputs["digest"]
    elif job == "bazel":
        require(outputs["compiler"] in ("true", "false") and outputs["executed"] in ("true", "false"),
                "incomplete Bazel impact analysis")
        total, count = int(outputs["total_tests"]), int(outputs["impacted_tests"])
        require(total > 0 and 0 <= count <= total and (not fresh or count == total),
                "invalid native test inventory")
        compiler = outputs["compiler"] == "true"
        run_bazel = bool(count)
        if compiler and not fresh:
            # Impact is base-relative. A revert to the reference still needs
            # Bazel coverage because Tolk has no new compiler to smoke-test.
            tolk = jobs.get("tolk", {})
            require((selected["acceptance"] or selected["accounting"]) and
                    tolk.get("result") == "success", "missing Tolk compiler job")
            run_bazel = tolk_reference_match(tolk.get("outputs", {})) and bool(count)
        require((outputs["executed"] == "true") == run_bazel, "unexpected Bazel test execution")
        record.update(compilerChanged=compiler, tests=count, totalTests=total,
                      executed=outputs["executed"] == "true")
    return record


def validate_evidence(expected, evidence, outputs=None):
    require(set(expected) == set(evidence), "missing or extra baseline evidence")
    for key, drv in expected.items():
        item = evidence[key]
        require(item["drv"] == drv and item["status"] == "success" and
                re.fullmatch("[a-f0-9]{40}", item["sha"]) and
                re.fullmatch("[1-9][0-9]*", item["run"]) and
                re.fullmatch("[1-9][0-9]*", item["attempt"]), f"wrong evidence for {key}")
        if key in NATIVE:
            require(item["job"] == native_job(key), f"wrong native job for {key}")
            if key.startswith("wasm-"):
                require(item["suite"] == key.removeprefix("wasm-") and
                        re.fullmatch("[a-f0-9]{64}", item["archive"]), "bad WASM suite evidence")
            elif key in ("accounting", "acceptance"):
                require(item["compiler"] == "reference" or re.fullmatch("[a-f0-9]{64}", item["compiler"]),
                        "missing tested Tolk compiler digest")
        else:
            require(re.fullmatch(STORE, item["out"]) and re.fullmatch(NAR, item["nar"]) and
                    (outputs is None or outputs[key] == item["out"]), f"wrong Nix evidence for {key}")
            if key == "repo-ci":
                require(item["job"] == "checks", "missing Bazel planner verification")


def reconcile(state, receipts):
    expected = state["graph"]["checks"] | state["graph"]["native"]
    actions = state["actions"]
    require(expected and actions.keys() == expected.keys(), "incomplete plan")
    scope = state.get("scope", "complete")
    require(scope in {"complete", "delta"}, "unknown verification scope")
    if scope == "delta":
        prior = state["compared"]
        require(not state["baseline"] and not state["inherited"] and
                state["event"] in ("pull_request", "push") and
                re.fullmatch("[a-f0-9]{40}", state["base"]) and prior.keys() == expected.keys(),
                "incomplete comparison or forbidden inheritance")
        for key, drv in expected.items():
            require(re.fullmatch(STORE + r"\.drv", prior[key]) and
                    actions[key] == ("unaffected" if prior[key] == drv else "execute"),
                    f"incorrect scope for {key}")
    else:
        require(set(actions.values()) <= {"inherit", "execute"}, "unknown decision")
        require(state["baseline"] or "inherit" not in actions.values(), "unsigned inheritance")
    pending = {key for key, action in actions.items() if action == "execute"}
    required = pending & state["graph"]["checks"].keys()
    extra = state.get("approved", {})
    require(not extra or (state["event"] == "pull_request" and extra.keys() <= required),
            "unexpected base recipe")
    require(state["groups"] == groups(required), "noncanonical group assignment")
    validate_evidence({key: expected[key] for key, action in actions.items() if action == "inherit"},
                      state["inherited"], state["outputs"])
    seen = set()
    indices = set()
    objects = {}
    for receipt in receipts:
        require(receipt.keys() <= {"index", "plan", "results", "approved", "metrics", "elapsedMs", "transferKey"},
                "unknown receipt fields")
        index = receipt["index"]
        require(type(index) is int and 0 <= index < len(state["groups"]) and index not in indices,
                "unexpected group")
        indices.add(index)
        require(receipt["plan"] == digest(state), "receipt from another plan")
        results = receipt["results"]
        require(results and set(results) == set(state["groups"][index]), "incomplete group")
        additional = receipt.get("approved", {})
        require(additional.keys() == extra.keys() & results.keys(), "incomplete base recipe results")
        for key, item in additional.items():
            require(item["drv"] == extra[key]["drv"] and item["out"] == extra[key]["out"] and
                    re.fullmatch(NAR, item["nar"]) and type(item["bytes"]) is int and item["bytes"] > 0,
                    f"invalid base recipe result for {key}")
        for key, result in results.items():
            require(key not in seen and key in required and result["drv"] == expected[key] and
                    result["out"] == state["outputs"][key] and re.fullmatch(STORE, result["out"]) and
                    re.fullmatch(NAR, result["nar"]) and type(result["bytes"]) is int and
                    result["bytes"] > 0, "invalid realization")
            extras = result.get("intermediates", [])
            require(isinstance(extras, list) and len(extras) == len({x["out"] for x in extras})
                    and all(x.keys() == {"out", "nar", "bytes"} and
                            x["out"] in state["intermediates"][key] for x in extras),
                    f"unexpected intermediate for {key}")
            for item in [result, *extras]:
                identity = (item["nar"], item["bytes"])
                require(re.fullmatch(NAR, item["nar"]) and type(item["bytes"]) is int and
                        item["bytes"] > 0 and objects.setdefault(item["out"], identity) == identity,
                        "invalid or conflicting intermediate result")
            seen.add(key)
    require(seen == required and indices == set(range(len(state["groups"]))), "missing results")
    return {key: drv for key, drv in expected.items() if actions[key] != "unaffected"}


def read_receipts(directory, state):
    root = Path(directory)
    receipts = []
    for group in sorted(root.iterdir()) if root.exists() else []:
        match = re.fullmatch(r"receipt-" + re.escape(state["attempt"]) + r"-(0|[1-9][0-9]*)", group.name)
        require(match and group.is_dir() and not group.is_symlink(), "unexpected receipt artifact")
        index = int(match[1])
        file = group / f"group-{index}.json"
        require(list(group.iterdir()) == [file] and file.is_file() and not file.is_symlink(),
                "unexpected receipt files")
        receipt = decode(file.read_text())
        require(receipt["index"] == index, "receipt index mismatch")
        receipts.append(receipt)
    return receipts


def gate(directory):
    state = load_plan()
    jobs = decode(os.environ["RESULTS"])
    pending = {key for key, mode in state["actions"].items() if mode == "execute"}
    selected = flags(pending)
    actual = jobs["changes"]["outputs"]
    require(jobs["changes"]["result"] == "success", "planning failed")
    for flag in FLAGS:
        require(actual[flag] == encode(selected[flag]), f"job plan mismatch for {flag}")
    require(decode(actual["suites"]) == selected["suites"], "wrong suite list")
    require(decode(actual["groups"]) == list(range(len(state["groups"]))), "wrong matrix")
    scope = state.get("scope", "complete")
    fresh = scope == "complete" and not state["baseline"]
    require(actual["fresh_baseline"] == encode(fresh), "baseline mode mismatch")
    require(jobs["realize"]["result"] == ("success" if state["groups"] else "skipped"),
            "wrong matrix result")
    receipts = read_receipts(directory, state)
    verified = reconcile(state, receipts)
    evidence = state["inherited"].copy()
    producer = {key: state[key] for key in ("sha", "run", "attempt")} | {"status": "success"}
    for key in pending & NATIVE:
        native = native_result(key, jobs, selected, fresh)
        evidence[key] = producer | native | {"drv": verified[key]}
    for receipt in receipts:
        for key, item in receipt["results"].items():
            evidence[key] = producer | item
            if key == "repo-ci":
                require(jobs["checks"]["result"] == "success", "missing Bazel planner verification")
                evidence[key]["job"] = "checks"
    validate_evidence(verified, evidence, state["outputs"])
    filename = "snapshot.json" if scope == "complete" else "delta.json"
    write(os.environ["RUNNER_TEMP"] + "/" + filename,
          {key: state[key] for key in ("schema", "sha", "tree", "repository", "run", "attempt",
                                      "baseline", "platform", "controller", "planningMs")}
          | {"scope": scope, "verified": verified, "plan": digest(state), "receipts": receipts, "evidence": evidence,
             "jobs": {key: job["result"] for key, job in jobs.items()}})
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        if scope == "delta":
            print(f"\nVerified {len(verified)} changed obligations. "
                  f"{len(state['actions']) - len(verified)} have unchanged inputs. "
                  "No inherited result or signed baseline.\n", file=summary)
        else:
            print(f"\nVerified all {len(verified)} obligations. Inherited {len(state['inherited'])} "
                  f"from protected main. Planned in {state['planningMs']} ms.\n", file=summary)
        for receipt in receipts:
            size = sum(item["bytes"] for item in receipt["results"].values())
            metrics = receipt.get("metrics", {})
            print(f"* Group {receipt['index']} completed in {receipt['elapsedMs']} ms, "
                  f"{size} bytes of NAR output.", file=summary)
            if metrics:
                repeated = metrics["repeatedDrvActions"]
                download = metrics["downloadedBytes"]
                copied = metrics["copiedNarBytes"]
                print(f"  Nix observed {metrics['buildActivityStarts']} build starts, "
                      f"{metrics['substitutePathEvents']} store copy starts, "
                      f"repeated actions {repeated if repeated is not None else 'unmeasured'}, "
                      f"copied NAR bytes {copied if copied is not None else 'unmeasured'}, "
                      f"file download bytes {download if download is not None else 'unmeasured'}.", file=summary)


def explain(base):
    revision = command("git", "rev-parse", "--verify", "--end-of-options", base + "^{commit}")
    (head, _, _), prior = graph_pair(revision)
    expected = head["native"] | head["checks"]
    previous = prior["native"] | prior["checks"]
    require(previous.keys() == expected.keys(), "inventory changed")
    action = decisions(expected, previous, compare=True)
    print(encode({"base": revision, "scope": "preview", "actions": action,
                  "groups": groups({key for key in head["checks"] if action[key] == "execute"})}))


if __name__ == "__main__":
    mode, arg = sys.argv[1:]
    if mode == "plan":
        plan(arg)
    elif mode == "execute":
        execute(int(arg))
    elif mode == "gate":
        gate(arg)
    elif mode == "validate":
        data, _, _ = graph(arg)
        checked = decisions(data["native"] | data["checks"], {})
        print(f"Validated {len(checked)} obligations including {len(data['checks'])} Nix checks.")
    elif mode == "explain":
        explain(arg)
    elif mode == "check":
        data, outputs, intermediates = graph()
        keys = sorted(data["checks"]) if arg == "all" else arg.split(",")
        try:
            results, metrics = realize(keys, data, outputs, intermediates)
        except NixBuildError as error:
            print(error.metrics.get("stderrExcerpt", ""), file=sys.stderr)
            raise
        print(encode({"scope": "local", "results": results, "metrics": metrics}))
    else:
        raise SystemExit("unknown mode")
