use super::*;
use std::collections::BTreeSet as Set;

const JOBS: &str = "lint python helpers java bootstrap antt installer contracts callers unit acceptance accounting tvm wasm";
const SUITES: &str = "integration linked finite orders execution counter";

fn examples_match(base: &str, head: &str, p: &str) -> bool {
    let blob = |rev: &str| -> Option<String> {
        if p.starts_with("docs/")
            && git(&["--literal-pathspecs", "ls-tree", "-z", rev, "--", p])
                .ok()?
                .is_empty()
        {
            return Some(String::new());
        }
        git(&["cat-file", "blob", &format!("{rev}:{p}")]).ok()
    };
    let (Some(a), Some(b)) = (blob(base), blob(head)) else {
        return false;
    };
    inputs::examples(p, &a).is_some_and(|x| Some(x) == inputs::examples(p, &b))
}
fn query(labels: &Set<&str>) -> Result<Set<String>> {
    if labels.is_empty() {
        return Ok(Set::new());
    }
    let names = labels
        .iter()
        .map(|x| format!("//:{x}"))
        .collect::<Vec<_>>()
        .join(" ");
    let expr = format!("rdeps(//:checks, set({names}))");
    let raw = text(bazel().args([
        "query",
        "--noshow_progress",
        "--output=label",
        "--lockfile_mode=error",
        &expr,
    ]))?;
    let nodes: Set<_> = raw
        .lines()
        .filter_map(|s| s.strip_prefix("//:").map(String::from))
        .collect();
    if !nodes.contains("checks") || labels.iter().any(|k| !nodes.contains(*k)) {
        return Err("untracked Bazel input".into());
    }
    Ok(nodes)
}
// Reserve literal file labels for sources that Bazel actually declared.
// Module boundaries and deleted files use the broader ownership rules.
fn sources(expr: &str) -> Result<Set<String>> {
    let all = text(bazel().args(["query", "--noshow_progress", "--lockfile_mode=error", expr]))?;
    Ok(all
        .lines()
        .filter_map(|s| s.strip_prefix("//:"))
        .map(String::from)
        .collect())
}
fn input_labels<'a>(p: &'a str, declared: &Set<String>) -> Result<Vec<&'a str>> {
    if p.contains('/')
        && declared.contains(p)
        && p.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b))
    {
        return Ok(vec![p]);
    }
    if let Some(labels) = inputs::labels(p) {
        return Ok(labels.to_vec());
    }
    // Only fall back to prose after checking Bazel sources and module ownership.
    if !declared.contains(p)
        && p.starts_with("spec/")
        && p.ends_with(".md")
        && p.matches('/').count() == 1
    {
        return Ok(Vec::new());
    }
    Err(format!("unclassified input {p:?}").into())
}
fn graph<'a>(files: impl IntoIterator<Item = &'a str>) -> Result<Set<String>> {
    let files: Vec<_> = files
        .into_iter()
        .filter(|p| inputs::labels(p) != Some(&[]))
        .collect();
    if files.is_empty() {
        return Ok(Set::new());
    }
    let declared = sources("deps(//:checks)")?;
    let mut labels = Set::new();
    for p in files {
        labels.extend(input_labels(p, &declared)?);
    }
    query(&labels)
}
// Compare the workflow outside one independent job's execution settings.
// A changed trigger, permission, condition or anchor keeps the full plan.
fn step_change(old: &str, new: &str) -> Option<&'static str> {
    fn split<'a>(s: &'a str, job: &str) -> Option<(&'a str, &'a str)> {
        let key = format!("\n  {job}:\n");
        let (start, rest) = s.split_once(&key)?;
        if rest.contains(&key) {
            return None;
        }
        let mut offset = start.len() + key.len();
        let mut begin = None;
        let mut steps = false;
        for line in rest.split_inclusive('\n') {
            if !steps && line == "    steps:\n" {
                begin.get_or_insert(offset);
                steps = true;
            } else if !steps && matches!(line, "    env:\n" | "    defaults:\n") {
                begin.get_or_insert(offset);
            } else if begin.is_some() {
                if !line.trim().is_empty() && !line.starts_with("      ") {
                    break;
                }
                if line.trim_start().starts_with('&') || line.contains(": &") {
                    return None;
                }
            } else if !line.starts_with("    ") {
                return None;
            }
            offset += line.len();
        }
        steps.then_some((&s[..begin?], &s[offset..]))
    }
    // A direct selector output belongs to the leaf job only while no other
    // part of the workflow references it. Compare all other bytes unchanged.
    fn without_contract_plan(prefix: &str, suffix: &str) -> Option<String> {
        const FLAG: &str = "\n      contracts: ${{ steps.select.outputs.contracts }}\n";
        const PLAN: &str = "      contract_steps: ${{ steps.select.outputs.contract_steps }}\n";
        let outside = prefix.replacen(&format!("{FLAG}{PLAN}"), FLAG, 1);
        (!outside.contains("contract_steps") && !suffix.contains("contract_steps"))
            .then_some(outside)
    }
    if old == new {
        return None;
    }
    for (job, input) in [
        ("tvm", "machine"),
        ("installer", "archive"),
        ("contracts", "contract"),
        ("caller-contracts", "caller"),
        ("antt", "check_antt"),
    ] {
        if let (Some((before, tail)), Some((after, rest))) = (split(old, job), split(new, job))
            && tail == rest
            && (before == after
                || job == "contracts"
                    && without_contract_plan(before, tail)
                        .is_some_and(|prefix| Some(prefix) == without_contract_plan(after, rest)))
        {
            return Some(input);
        }
    }
    None
}
fn changes(a: &str, b: &str, changed: &[String]) -> Result<Set<String>> {
    let mut files = Vec::new();
    let mut step = None;
    for path in changed {
        if path == ".github/workflows/checks.yml" {
            let blob = |rev: &str| git(&["cat-file", "blob", &format!("{rev}:{path}")]);
            step = Some(step_change(&blob(a)?, &blob(b)?).ok_or("shared workflow edit")?);
        } else if !inputs::guide(path) || !examples_match(a, b, path) {
            files.push(path.as_str());
        }
    }
    let mut nodes = graph(files)?;
    if let Some(input) = step {
        nodes.extend(query(&Set::from(["workflow", input]))?);
    }
    Ok(nodes)
}

#[test]
fn spec_proposals_defer_to_declared_inputs_and_module_owners() {
    let path = "spec/evm.spec.md";
    let none = Set::new();
    assert!(input_labels(path, &none).unwrap().is_empty());
    assert_eq!(
        input_labels(path, &Set::from([path.into()])).unwrap(),
        [path]
    );
    assert_eq!(
        input_labels("spec/tolk.accounting.spec.md", &none).unwrap(),
        ["runtime"]
    );
    assert!(input_labels("spec/evm.rs", &none).is_err());
    assert!(input_labels("spec/new/fixture.md", &none).is_err());
}

#[test]
fn unknown_inputs_report_the_path_without_injecting_log_lines() {
    let err = input_labels("unknown/a\nb", &Set::new()).unwrap_err();
    assert_eq!(err.to_string(), r#"unclassified input "unknown/a\nb""#);
}

#[test]
fn contracts_step_after_blank_lines() {
    let old = "jobs:\n  contracts:\n    steps:\n      - run: build\n\n      - run: test\n\n  next:\n    if: true\n";
    let new = old.replace("  next:", "      - run: probe\n\n  next:");
    assert_eq!(step_change(old, &new), Some("contract"));
    for shared in ["on: push", "permissions: write-all", "concurrency: shared"] {
        assert_eq!(step_change(old, &format!("{shared}\n{new}")), None);
    }
    assert_eq!(step_change(old, &new.replace("true", "false")), None);
    assert_eq!(
        step_change(old, &new.replace("probe", "&shared probe")),
        None
    );
    assert_eq!(
        step_change(
            old,
            &new.replace("  next:", "    timeout-minutes: 10\n  next:")
        ),
        None
    );
}

#[test]
fn scoped_plan_output_and_local_setup() {
    let old = "jobs:
  changes:
    outputs:
      contracts: ${{ steps.select.outputs.contracts }}
  contracts:
    if: enabled
    steps:
      - run: old
  other:
    steps:
      - run: unrelated
";
    let new = old.replace("  contracts:\n    if:", "      contract_steps: ${{ steps.select.outputs.contract_steps }}\n  contracts:\n    if:")
        .replace("    steps:\n      - run: old", "    env:
      PLAN: ${{ needs.changes.outputs.contract_steps }}
    defaults:
      run:
        working-directory: tools/contracts
    steps:
      - run: new");
    assert_eq!(step_change(old, &new), Some("contract"));
    assert_eq!(step_change(&new, old), Some("contract"));
    for changed in [
        new.replace("if: enabled", "if: disabled"),
        new.replace("run: unrelated", "run: different"),
        new.replace(
            "steps.select.outputs.contract_steps",
            "steps.select.outputs.wasm",
        ),
        new.replace("    env:", "    permissions: write-all\n    env:"),
        new.replace("PLAN: ", "PLAN: &shared "),
    ] {
        assert_eq!(step_change(old, &changed), None);
    }
    let consumer = "      - run: echo ${{ needs.changes.outputs.contract_steps }}\n";
    assert_eq!(
        step_change(&format!("{old}{consumer}"), &format!("{new}{consumer}")),
        None
    );
}

#[test]
fn workflow_steps() {
    let before = "jobs:\n  tvm:\n    if: true\n    steps:\n      - run: test\n  next:\n";
    let after = before.replace("run: test", "run: other");
    assert_eq!(step_change(before, &after), Some("machine"));
    for new in [
        after.replace("true", "false"),
        after.replace("next", "another"),
        after.replace("run: other", "run: &shared cmd"),
    ] {
        assert_eq!(step_change(before, &new), None)
    }
}

fn event_pair(event: &str) -> Result<(String, String)> {
    let head = rev("HEAD")?;
    let base = match event {
        "pull_request" => {
            let parents = git(&["show", "-s", "--format=%P", &head])?;
            let ids: Vec<_> = parents.split_whitespace().collect();
            if ids.len() != 2 || ids[1] != env::var("PR_HEAD_SHA")? {
                return Err("unexpected merge parents".into());
            }
            ids[0].to_owned()
        }
        "push" => rev(&env::var("BASE_SHA")?)?,
        "" => git(&["merge-base", "origin/main", &head])?
            .trim()
            .to_owned(),
        _ => return Err("manual run".into()),
    };
    Ok((base, head))
}
fn passed_on_pr(event: &str, passed: &str, job: &str) -> bool {
    let name = match job {
        "lint" | "python" | "helpers" | "java" | "bootstrap" => "checks",
        "callers" => "caller-contracts",
        _ => job,
    };
    event == "push" && passed.split_whitespace().any(|entry| entry == name)
}

#[test]
fn reuse_only_matching_push_jobs() {
    let passed = "checks caller-contracts unit";
    assert!(passed_on_pr("push", passed, "bootstrap"));
    assert!(passed_on_pr("push", passed, "callers"));
    assert!(passed_on_pr("push", passed, "unit"));
    assert!(!passed_on_pr("push", passed, "contracts"));
    assert!(!passed_on_pr("push", "", "tvm"));
    for event in ["pull_request", "workflow_dispatch", ""] {
        assert!(!passed_on_pr(event, passed, "lint"));
    }
}

fn contract_steps(nodes: Option<&Set<String>>) -> Vec<&'static str> {
    // All contract changes retain the inexpensive matrix check, including
    // references to affected scripts and selectors that may have disappeared.
    let mut steps = vec!["evidence"];
    for step in [
        "rust",
        "package",
        "inspection",
        "schedules",
        "metered",
        "deliveries",
        "shellnet",
        "limits",
        "probes",
    ] {
        if nodes.is_none_or(|n| n.contains(&format!("contracts_{step}"))) {
            steps.push(step);
        }
    }
    steps
}

pub fn affected(args: &[String]) -> Result<()> {
    let event = env::var("GITHUB_EVENT_NAME").unwrap_or_default();
    let pair = match args {
        [] => event_pair(&event),
        [a] => Ok((rev(a)?, rev("HEAD")?)),
        [a, b] => Ok((rev(a)?, rev(b)?)),
        _ => return Err("expected BASE [HEAD]".into()),
    };
    let mut native = false;
    let mut fixtures = false;
    let result = pair.and_then(|(a, b)| {
        let changed = paths(&a, &b)?;
        native = changed.iter().any(|p| inputs::native(p));
        fixtures = !changed.is_empty() && changed.iter().all(|p| inputs::fixture(p));
        changes(&a, &b, &changed)
    });
    let nodes = match result {
        Ok(n) => Some(n),
        Err(e) => {
            eprintln!("Keeping all project checks ({e})");
            report(
                "GITHUB_STEP_SUMMARY",
                "Full selection for a manual run, shared change or unavailable comparison.",
            )?;
            None
        }
    };
    let selected = |name: &str| nodes.as_ref().is_none_or(|n| n.contains(name));
    let passed = env::var("PR_PASSED").unwrap_or_default();
    // PR caches are scoped to the merge ref. Main still needs its own AnTT binaries.
    let warm_only = selected("check_tvm") && passed_on_pr(&event, &passed, "tvm");
    report("GITHUB_OUTPUT", &format!("warm_only={warm_only}"))?;
    let mut active = Vec::new();
    for job in JOBS.split_whitespace() {
        let enabled = selected(&format!("check_{job}"))
            && (job == "tvm" || !passed_on_pr(&event, &passed, job))
            && !(event == "push" && matches!(job, "wasm" | "acceptance" | "accounting"));
        if enabled {
            active.push(job)
        }
        report("GITHUB_OUTPUT", &format!("{job}={enabled}"))?;
    }
    if active.contains(&"contracts") {
        let steps = contract_steps(nodes.as_ref());
        report("GITHUB_OUTPUT", &format!("contract_steps={steps:?}"))?;
        report(
            "GITHUB_STEP_SUMMARY",
            &format!("Contract checks: {}", steps.join(", ")),
        )?;
    }
    let suites: Vec<_> = SUITES
        .split_whitespace()
        .filter(|s| active.contains(&"wasm") && selected(&format!("suite_{s}")))
        .collect();
    let pr = matches!(event.as_str(), "pull_request" | "") || !args.is_empty();
    report(
        "GITHUB_OUTPUT",
        &format!(
            "bazel={}\nfixtures={}\nsuites={suites:?}",
            native && pr,
            fixtures && pr && nodes.is_some()
        ),
    )?;
    report(
        "GITHUB_STEP_SUMMARY",
        &format!(
            "Selected checks: {}\n\nWASM suites: {}",
            active.join(", "),
            suites.join(", ")
        ),
    )
}
pub fn tvm(files: Vec<String>) -> Result<()> {
    let root = env::current_dir()?;
    let declared = sources("deps(//:checks)")?;
    let allowed = sources("deps(//:check_tvm)")?;
    let mut found = false;
    for file in files {
        let Ok(rel) = Path::new(&file).strip_prefix(&root) else {
            continue;
        };
        if rel.iter().any(|s| s == "node_modules") {
            continue;
        }
        let path = rel.to_str().ok_or("invalid path")?;
        let labels = input_labels(path, &declared)?;
        if labels.is_empty() || labels.iter().any(|x| !allowed.contains(*x)) {
            return Err(format!("missing TVM dependency: {path}").into());
        }
        found = true;
    }
    if !found {
        return Err("no TVM sources".into());
    }
    Ok(())
}

pub fn verify() -> Result<()> {
    for (file, want) in [
        ("tools/tolk/src/json.ts", "acceptance accounting tvm unit"),
        ("tools/tolk/tests/driver.test.ts", "unit"),
        ("tools/tolk/research/accounting/file", "accounting unit"),
        ("tools/tolk/tests/acceptance.ts", "acceptance unit"),
        ("tools/contract-upgrade/entry", "callers"),
        ("tools/contracts/Cargo.toml", "contracts"),
        (".github/scripts/avm-sdk.sh", "contracts lint"),
        ("tools/contracts/acceptance/avm-metered.sh", "contracts"),
        ("spec/tolk.spec.md", "unit"),
        ("spec/evm.spec.md", ""),
        ("spec/wasm.spec.md", ""),
        ("spec/k.spec.md", "tvm"),
        ("spec/tvm.spec.md", "tvm"),
        ("spec/wasm-contracts.spec.md", "contracts"),
        ("spec/wasm.avm.spec.md", "contracts"),
        ("spec/wasm.near.spec.md", "contracts"),
        ("docs/install", "callers installer"),
        ("docs/index.html", ""),
        ("lighthouserc.js", "lint"),
        (".github/workflows/lighthouse.yml", "lint"),
        ("tools/wasm/tests/results.mjs", "installer wasm"),
        (".github/actions/antt/action.yml", "lint tvm wasm"),
        (".github/workflows/antt.yml", "lint tvm wasm"),
        (
            "antt/Cargo.lock",
            "acceptance accounting antt bootstrap tvm wasm",
        ),
        (
            "rattle/tests/programs/hello/output",
            "acceptance accounting bootstrap wasm",
        ),
        ("antt/docs/tooling.md", ""),
        ("antt/docs/soundness-record.md", "installer wasm"),
        (
            "antt/crates/antt-elab/src/session/graph.rs",
            "acceptance accounting antt bootstrap tvm wasm",
        ),
        ("antt/tools/abc.py", "helpers"),
        ("README.md", ""),
        (".gitignore", ""),
        ("ci.bzl", "lint python"),
        ("tools/ci/src/plan.rs", "lint python"),
        (".github/scripts/pr-base.sh", "lint python"),
    ] {
        let nodes = graph([file])?;
        let actual = nodes
            .iter()
            .filter_map(|s| s.strip_prefix("check_"))
            .collect::<Vec<_>>()
            .join(" ");
        if actual != want {
            return Err(format!("{file}: {actual} != {want}").into());
        }
    }
    for (files, want) in [
        ("inspect_avm.sh", "evidence inspection"),
        (
            "tools/contracts/src/avm_history/ledger.rs",
            "evidence rust package",
        ),
        (
            "tools/contracts/schemas/avm-history.json",
            "evidence package inspection",
        ),
        ("audit.py", "evidence"),
        ("matrix.json", "evidence"),
        ("avm-metered.sh", "evidence metered"),
        ("meter_check.py", "evidence metered"),
        ("avm-routing.sh", "evidence deliveries"),
        ("avm-open.sh", "evidence deliveries shellnet"),
        ("schedules.py", "evidence schedules"),
        ("avm_probe_test.py", "evidence probes"),
        ("avm-probe.sh", "evidence shellnet"),
        ("avm-limits.sh", "evidence limits"),
        ("avm-start.bash", "evidence deliveries shellnet limits"),
        (
            "routing.py",
            "evidence metered deliveries shellnet limits probes",
        ),
        ("probe_stand.py", "evidence shellnet limits probes"),
        (
            "avm-metered.sh avm-routing.sh",
            "evidence metered deliveries",
        ),
        (
            "schedules.py meter_vectors.py",
            "evidence schedules metered",
        ),
        (
            "tools/contracts/src/main.rs",
            "evidence rust package metered deliveries",
        ),
        (
            "tools/contracts/adapters/acki/metered/src/price.rs",
            "evidence rust package metered deliveries",
        ),
        (
            "tools/contracts/adapters/acki/metered/src/lib.rs",
            "evidence metered",
        ),
        (
            "tools/contracts/adapters/acki/probe/Cargo.lock",
            "evidence shellnet",
        ),
        (
            "tools/contracts/adapters/acki/limits/src/lib.rs",
            "evidence limits",
        ),
        (
            "tools/contracts/adapters/acki/routing/avm-contract.toml",
            "evidence deliveries",
        ),
        ("tools/contracts/packaging/smoke.sh", "evidence package"),
        ("tools/contracts/tests/domain.rs", "evidence rust"),
        (
            ".github/scripts/avm-sdk.sh",
            "evidence metered deliveries shellnet limits",
        ),
    ] {
        let paths: Vec<_> = files
            .split_whitespace()
            .map(|name| {
                if name.contains('/') {
                    name.to_owned()
                } else {
                    format!("tools/contracts/acceptance/{name}")
                }
            })
            .collect();
        let nodes = graph(paths.iter().map(String::as_str))?;
        let steps = contract_steps(Some(&nodes)).join(" ");
        if !nodes.contains("check_contracts") || steps != want {
            return Err(format!("{files}: {steps} != {want}").into());
        }
    }
    let mixed = graph([
        "tools/contracts/acceptance/avm-metered.sh",
        "tools/contracts/acceptance/unknown.py",
    ])?;
    if contract_steps(Some(&mixed)) != contract_steps(None) {
        return Err("unclassified contract input must retain the full contract job".into());
    }
    let nodes = graph([
        "tools/wasm/tests/finite-proof.test.mjs",
        "tools/wasm/tests/entry.test.mjs",
    ])?;
    let suites = nodes
        .iter()
        .filter_map(|s| s.strip_prefix("suite_"))
        .collect::<Vec<_>>();
    if suites != ["execution", "finite", "orders"] {
        return Err(format!("unexpected suites: {suites:?}").into());
    }
    let all = text(bazel().args(["query", "--noshow_progress", "deps(//:checks)"]))?;
    for k in JOBS
        .split_whitespace()
        .map(|n| format!("//:check_{n}"))
        .chain(SUITES.split_whitespace().map(|n| format!("//:suite_{n}")))
    {
        if !all.lines().any(|l| l == k) {
            return Err(format!("missing {k}").into());
        }
    }
    Ok(())
}
