//! Offline comparison. Only pre-context and the model's own state enter the oracle.
use crate::project::{io, *};
use crate::{Problem, Result, digest, evidence, incomplete, input, invalid, wire};
use serde_json::{Value, json};
use std::io::Write;
mod coverage;
mod reexecute;
pub use reexecute::{Reexecute, reexecute};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(clap::Args)]
pub struct Run {
    #[arg(long, default_value = ".")]
    pub project: PathBuf,
    #[arg(long)]
    pub evidence: Option<PathBuf>,
    #[arg(long)]
    pub bundle: Option<PathBuf>,
    #[arg(long,default_value="local",value_parser=["local","fork","deployed","historical"])]
    pub claim: String,
    #[arg(long)]
    pub unproved: bool,
}
#[derive(clap::Args)]
pub struct Replay {
    #[arg(long)]
    bundle: PathBuf,
    #[arg(long)]
    index_sha256: String,
}
fn oracle() -> Result<PathBuf> {
    let p = std::env::current_exe()
        .map_err(io)?
        .with_file_name("wc-oracle");
    if std::fs::symlink_metadata(&p).is_ok_and(|m| m.is_file()) {
        Ok(p)
    } else {
        Err(Problem(
            5,
            "REPLAY_TOOL_MISSING",
            "Install wc-oracle beside rattle-contract".into(),
        ))
    }
}
pub fn oracle_hash() -> Result<String> {
    Ok(digest(&input::read(&oracle()?, 64 * 1024 * 1024)?))
}
fn predict(request: &Value) -> Result<Value> {
    let work = tempfile::tempdir().map_err(io)?;
    let output = work.path().join("step.json");
    let file = std::fs::File::create(&output).map_err(io)?;
    let mut child = Command::new(oracle()?)
        .env_clear()
        .current_dir(work.path())
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .stdout(file)
        .spawn()
        .map_err(|e| Problem(5, "REPLAY_TOOL_MISSING", e.to_string()))?;
    let buf = json_bytes(request);
    if buf.len() > 4096 || child.stdin.take().unwrap().write_all(&buf).is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err(incomplete("Step input rejected"));
    }
    let now = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(io)? {
            if !status.success() {
                return Err(incomplete("Oracle rejected step"));
            }
            break;
        }
        if now.elapsed() > Duration::from_secs(2) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Problem(5, "WORKER_TIMEOUT", "Oracle timed out".into()));
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    let reply = wire::parse(&input::read(&output, 16384)?)?;
    if reply["schema"] != "wc/step/1" || !reply["nextState"].is_object() {
        return Err(incomplete("Invalid step reply"));
    }
    Ok(reply)
}

fn child_pointer(path: &str, key: &str) -> String {
    format!("{path}/{}", key.replace('~', "~0").replace('/', "~1"))
}

fn mismatch(path: &str, expected: &Value, actual: &Value) -> Option<Value> {
    if expected == actual {
        return None;
    }
    if let (Some(a), Some(b)) = (expected.as_object(), actual.as_object()) {
        for k in a.keys().chain(b.keys().filter(|k| !a.contains_key(*k))) {
            if a.get(k) != b.get(k) {
                let child = child_pointer(path, k);
                return Some(
                    json!({"pointer":child,"expected":a.get(k),"actual":b.get(k),"expectedPresent":a.contains_key(k),"actualPresent":b.contains_key(k)}),
                );
            }
        }
    }
    Some(json!({"pointer":path,"expected":expected,"actual":actual}))
}
fn take(files: &Files, name: &str) -> Result<Value> {
    wire::parse(
        files
            .get(name)
            .ok_or_else(|| incomplete(format!("Missing {name}")))?,
    )
}
pub fn missing_proofs(registry: &Value) -> Vec<Value> {
    PROPERTIES.iter().map(|name|{
        let declared=registry["properties"].as_array().is_some_and(|props|props.iter().any(|p|p["propertyId"]==*name));
        json!({"propertyId":name,"actor":"vault","version":"1","status":"missing","declared":declared,
            "code":if declared{"CHECKER_RECORD_REQUIRED"}else{"MISSING_OBLIGATION"}})
    }).collect()
}
const BUNDLE_INPUTS: &[(&str, &str)] = &[
    ("interface.json", INTERFACE),
    ("scope.json", SCOPE),
    ("projection.json", PROJECTION),
    ("proof/obligations.json", REGISTRY),
    ("proof/model.rt", MODEL),
    (
        "proof/reservation.antt",
        "verification/proofs/reservation.antt",
    ),
    ("negative.json", CONTROLS),
    ("cases.json", CASE),
    ("runtime.json", "runtime.json"),
    ("manifest.json", MANIFEST),
];

/// An index authenticates bytes. Check their meaning against the recorded project
/// and locally installed tools before starting either prediction process.
fn validate_inputs(files: &Files, lock: &Value) -> Result<()> {
    for &(key, name) in BUNDLE_INPUTS {
        let bytes = files
            .get(key)
            .ok_or_else(|| incomplete(format!("Missing {key}")))?;
        if lock["files"][name] != digest(bytes)
            || (name.ends_with(".json")
                && name != MANIFEST
                && lock["inputs"][name] != wire::parse(bytes)?)
        {
            return Err(Problem(5, "REPLAY_INPUT_MISMATCH", key.into()));
        }
    }
    let m = take(files, "manifest.json")?;
    let tools = take(files, "tools.json")?;
    let runtime = if files.contains_key("host/run.json") {
        "executed"
    } else {
        "not-run"
    };
    let driver = digest(&input::read(
        &std::env::current_exe().map_err(io)?,
        128 * 1024 * 1024,
    )?);
    if lock["schema"] != "wc/lock/1"
        || lock["driver"] != driver
        || lock["checkerGraph"] != crate::proof::graph()
        || lock["oracleProtocol"] != "wc/step/1"
        || tools
            != json!({"helpers":lock["helpers"],"oracleSha256":lock["oracle"],"driverSha256":driver,"runtime":runtime})
        || lock["oracle"] != oracle_hash()?
    {
        return Err(Problem(
            5,
            "REPLAY_TOOL_MISMATCH",
            "Install the recorded driver and oracle".into(),
        ));
    }
    if ["actors", "target", "bounds"]
        .iter()
        .any(|k| m[k] != lock["inputs"][k])
        || (files.contains_key("proof/checker.json") != files.contains_key("proof/Lib.antt"))
        || (files.contains_key("proof/Lib.antt")
            && lock["files"][crate::proof::TACTIC] != digest(&files["proof/Lib.antt"]))
    {
        return Err(Problem(
            5,
            "REPLAY_INPUT_MISMATCH",
            "Manifest or proof graph".into(),
        ));
    }
    Ok(())
}

fn evaluate(files: &mut Files, strict: bool, claim: &str) -> Result<Value> {
    let lock = take(files, "lock.json")?;
    validate_inputs(files, &lock)?;
    let profile = &lock["inputs"]["target"];
    let scenario = take(files, "cases.json")?;
    let corpus = wire::parse(CASE_BYTES)?;
    if scenario != corpus {
        return Err(Problem(
            5,
            "MISSING_POSITIVE_CASE",
            "The reviewed reservation and compensation sequence is required".into(),
        ));
    }
    if take(files, "projection.json")? != projection()
        || take(files, "negative.json")? != controls()
    {
        return Err(invalid(
            "Expected the locked WC/1 reservation corpus, controls and projection",
        ));
    }
    let scope = take(files, "scope.json")?;
    let reg = take(files, "proof/obligations.json")?;
    let expected_registry = if take(files, "manifest.json")?["model"] == "reservation-v1" {
        crate::proof::registry()
    } else {
        candidate_registry()
    };
    if reg != expected_registry {
        return Err(Problem(
            5,
            "INCOMPLETE_REGISTRY",
            "Expected every obligation, case and negative control once".into(),
        ));
    }
    let raw = take(files, "raw/observations.json")?;
    let executed = files.keys().any(|k| k.starts_with("host/"));
    if executed {
        if !strict || !files.contains_key("proof/checker.json") || claim != "local" {
            return Err(incomplete(
                "Only a checked local execution can carry a host record",
            ));
        }
        crate::host::validate(files, &lock)?;
    }
    let recorded = files.keys().any(|k| k.starts_with("native/"));
    if executed && !recorded {
        return Err(incomplete("Missing host trace"));
    }
    if recorded {
        let projected = crate::native::project(
            files,
            profile
                .as_str()
                .ok_or_else(|| incomplete("Missing profile"))?,
        )?;
        if raw != projected {
            return Err(Problem(
                5,
                "REPLAY_DIVERGENCE",
                "Saved native projection differs from raw evidence".into(),
            ));
        }
    } else if raw["origin"] != "synthetic" {
        return Err(incomplete("Native observations require raw host evidence"));
    }
    if raw["schema"] != "wc/observations/1" || raw["case"] != scenario["id"] {
        return Err(incomplete("Expected the interleaved observation"));
    }
    let observed = raw["steps"]
        .as_array()
        .ok_or_else(|| incomplete("Missing ordered observations"))?;
    let steps = scenario["commands"].as_array().unwrap();
    if observed.len() > steps.len() {
        return Err(invalid("Unbound observation after case"));
    }
    let checked = if files.contains_key("proof/checker.json") {
        Some(take(files, "proof/checker.json")?)
    } else {
        None
    };
    let native = if let Some(c) = &checked {
        if reg != crate::proof::registry()
            || files.get("proof/model.rt").map(Vec::as_slice) != Some(crate::proof::BODY)
            || files.get("proof/reservation.antt").map(Vec::as_slice) != Some(crate::proof::SPECS)
            || files.get("proof/Lib.antt").map(Vec::as_slice) != Some(crate::proof::PROOFS)
        {
            return Err(incomplete("Changed inputs for reviewed model"));
        }
        let program = crate::proof::verified_program(c)?;
        let (rows, exercises) = coverage::exercise(&program, &scenario, profile)?;
        files.insert("proof/exercises.json".into(), json_bytes(&exercises));
        Some(rows)
    } else {
        None
    };
    let mut state = scenario["initial"].clone();
    let mut gaps = vec![];
    let mut expected = vec![];
    let mut graph = vec![];
    let mut actual = vec![];
    let mut first = Value::Null;
    let mut completed = 0;
    let mut prefix = true;
    if scope["cases"] != json!(["interleaved"]) || scope["properties"] != json!(PROPERTIES) {
        gaps.push(json!({"code":"MISSING_WITNESS_OR_PROPERTY"}));
    }
    for (i, c) in steps.iter().enumerate() {
        let request =
            json!({"schema":"wc/step/1","profile":profile,"modelState":state,"command":c});
        let reply = predict(&request)?;
        state = reply["nextState"].clone();
        let mut want = reply["projectedAfter"].clone();
        want["decision"] = reply["decision"].clone();
        want["effects"] = reply["orderedEffects"].clone();
        if let Some(rows) = &native
            && rows[i] != want
        {
            return Err(Problem(
                5,
                "ORACLE_DISAGREEMENT",
                format!("Rattle and Rust disagree at step {i}"),
            ));
        }
        graph.push(json!({"index":i,"actor":"vault","target":profile,"prior":i.checked_sub(1),"input":c,"raw":format!("raw/observations.json#/steps/{i}")}));
        let got = observed.get(i).unwrap_or(&Value::Null);
        let step = format!("/steps/{i}");
        let before = gaps.len();
        for key in PROJECTION_FIELDS {
            if got[key].is_null() {
                gaps.push(
                    json!({"code":"MISSING_OBSERVATION","pointer":child_pointer(&step, key)}),
                );
            }
        }
        if let Some(row) = got.as_object() {
            for key in row.keys() {
                if !PROJECTION_FIELDS.contains(&key.as_str()) {
                    gaps.push(
                        json!({"code":"UNDECLARED_OBSERVATION","pointer":child_pointer(&step, key)}),
                    );
                }
            }
        }
        let entire = gaps.len() == before;
        completed += usize::from(entire);
        prefix &= entire;
        if prefix && first.is_null() {
            for key in PROJECTION_FIELDS {
                let pointer = child_pointer(&step, key);
                if let Some(mut changed) = mismatch(&pointer, &want[key], &got[key]) {
                    changed["prefixSteps"] = json!(i + 1);
                    changed["rawRef"] = json!(format!("raw/observations.json#/steps/{i}"));
                    first = changed;
                    break;
                }
            }
        }
        expected.push(want);
        actual.push(got.clone());
    }
    // Require observable progress from the independent prediction as well as a
    // declared case. A pair of models that always refuse cannot be witnesses.
    if expected[0]["effects"] != json!(["send:A:P:4"])
        || expected[1]["effects"] != json!(["send:B:Q:3"])
        || expected[2]["done"] != json!({"Q":"3"})
        || expected[3]["decision"] != "uncommitted"
        || expected[4]["free"] != "7"
        || expected[4]["pending"] != json!({})
        || expected[5]["decision"] != "duplicate"
        || ![0, 1, 2, 4]
            .iter()
            .all(|i: &usize| expected[*i]["decision"] == "accepted")
    {
        return Err(Problem(
            5,
            "MISSING_POSITIVE_WITNESS",
            "No reservation, settlement and compensation witness".into(),
        ));
    }
    let trace = if !first.is_null() {
        "mismatch"
    } else if !gaps.is_empty() {
        "incomplete"
    } else {
        "matched"
    };
    let proof = if checked.is_some() {
        let mut props = reg["properties"].clone();
        for p in props.as_array_mut().unwrap() {
            p["proof"] = json!("checked")
        }
        props
    } else {
        json!(missing_proofs(&reg))
    };
    let mut diagnostics = gaps;
    if strict {
        if checked.is_none() {
            diagnostics.push(json!({"code":"REQUIRED_PROOFS_MISSING"}));
        }
        if recorded && !executed {
            diagnostics.push(json!({"code":"FRESH_HOST_EXECUTION_REQUIRED"}));
        } else if !recorded {
            diagnostics.push(json!({"code":"NATIVE_OBSERVATIONS_MISSING"}));
        }
    }
    if claim != "local" {
        diagnostics.push(json!({"code":"MISSING_ANCHOR"}));
    }
    if !first.is_null() {
        diagnostics.push(json!({"code":"CONTRADICTION","first":first}));
    }
    let exit = match trace {
        _ if strict && checked.is_none() => 3,
        "mismatch" => 4,
        "matched" if diagnostics.is_empty() && (!strict || executed) => 0,
        _ => 5,
    };
    let mut report = json!({"schema":"wc/report/1","operation":if strict{"check"}else{"compare"},"exit":exit,
        "claim":claim,"target":profile,"actor":"vault","version":"1","origin":"synthetic",
        "sourceBinding":"not-requested","codeBinding":"unknown","interfaceBinding":"assumed","runtimeAdmission":"not-run",
        "anchor":"local","modelProof":if checked.is_some(){"proved"}else{"unproved"},"traceCheck":trace,"coverage":"partial",
        "implementationEquivalence":"not-proved","firstMismatch":first,"diagnostics":diagnostics,
        "completedSteps":completed,"requiredSteps":steps.len(),"observedSchedules":1,"requiredSchedules":15,
        "assumptions":scope["assumptions"],"trust":["wc-oracle (Rust reference)","WC JSON bridge","synthetic inputs"],
        "uncovered":["native execution","Rattle refinement","host settlement"],"obligations":proof});
    if checked.is_some() {
        report["modelSchedules"] = json!({"completed":15,"required":15,"seed":"0"});
        report["negativeControls"] = take(files, "proof/exercises.json")?["controls"].clone();
    }
    if recorded {
        report["origin"] = raw["origin"].clone();
        report["trust"] = json!([
            "supplied local host recording",
            "WC projection and codecs",
            "installed oracle"
        ]);
        report["runtimeAdmission"] = json!("recorded");
        report["uncovered"] = json!(["unobserved schedules", "host provenance", "Rust refinement"]);
    }
    if executed {
        report["sourceBinding"] = json!("exact-bytes");
        report["codeBinding"] = json!("local-only");
        report["runtimeAdmission"] = json!("executed");
        report["host"] = take(files, "host/run.json")?;
        report["requiredSchedules"] = json!(1);
        report["coverage"] = json!(
            if completed == steps.len() && trace != "incomplete" && prefix {
                "complete"
            } else {
                "partial"
            }
        );
        report["pass"] = json!(exit == 0);
        report["uncovered"] = json!([
            "Rust refinement",
            "other host schedules",
            "network identity",
            "liveness"
        ]);
        report["trust"] = json!([
            "local host and runtime meter",
            "pinned SDK and collector",
            "command and projection codecs",
            "Rattle compiler, Bazel and prebuilt sources",
            "installed Rust oracle"
        ]);
        report["actors"] = raw["actors"].clone();
        report["uncoveredMethods"] = json!(["methods outside reserve and resolve"]);
        report["omittedFields"] = json!(["native fee ledger outside application credits"]);
    }
    let saved = json_bytes(&report);
    if saved.len() as u64 > input::BYTE_LIMIT {
        return Err(Problem(
            5,
            "BYTE_LIMIT",
            "Comparison report exceeds the replay limit".into(),
        ));
    }
    // A diagnostic can nest an observed value deeper than the input did.
    wire::parse(&saved)?;
    files.insert("report.json".into(), saved);
    for (name, v) in [
        ("expected.json", json!(expected)),
        ("actual.json", json!(actual)),
        ("graph.json", json!(graph)),
        ("proof/result.json", json!(proof)),
    ] {
        files.insert(name.into(), json_bytes(&v));
    }
    Ok(report)
}
pub fn bundle_dir(root: &Path) -> Result<PathBuf> {
    let mut base = root.to_path_buf();
    for dir in [".rattle-contract", "runs"] {
        base.push(dir);
        if !base.try_exists().map_err(io)? {
            std::fs::create_dir(&base).map_err(io)?;
        }
        if !std::fs::symlink_metadata(&base).map_err(io)?.is_dir() {
            return Err(invalid("Expected private directory"));
        }
    }
    Ok(tempfile::tempdir_in(base)
        .map_err(io)?
        .keep()
        .join("evidence"))
}
pub fn run(args: Run, strict: bool) -> Result<Value> {
    let root = &args.project;
    let m = load(root)?;
    if strict && args.unproved {
        return Err(invalid("--unproved is restricted to compare"));
    }
    if strict
        && args.evidence.is_none()
        && (m["model"] != "reservation-v1" || args.claim != "local")
    {
        if root.join(LOCK).exists() {
            verify(root)?;
        }
        let mut r = crate::proof::prove(Project {
            project: args.project,
        })?;
        r["operation"] = json!("check");
        r["claim"] = json!(args.claim);
        r["traceCheck"] = json!("not-run");
        if r["exit"] == 0 {
            r["exit"] = json!(5);
            r["diagnostics"] = json!(["NATIVE_OBSERVATIONS_MISSING"]);
        } else {
            r["diagnostics"] = json!(["REQUIRED_PROOFS_MISSING", "NATIVE_OBSERVATIONS_MISSING"]);
        }
        return Ok(r);
    }
    let lock = verify(root)?;
    if m["cases"] != json!(["interleaved"]) {
        return Err(Problem(
            5,
            "MISSING_POSITIVE_CASE",
            "Expected interleaved".into(),
        ));
    }
    if !strict && args.evidence.is_none() {
        return Err(incomplete("Supply --evidence with observed steps"));
    }
    let evidence = args.evidence;
    let mut files = Files::new();
    if m["model"] == "reservation-v1" && strict {
        let proof = crate::proof::prove(Project {
            project: args.project.clone(),
        })?;
        files.insert("proof/checker.json".into(), json_bytes(&proof["checker"]));
        files.insert("proof/Lib.antt".into(), crate::proof::PROOFS.to_owned());
    }
    files.insert(
        "lock.json".into(),
        input::read(&input::confined(root, Path::new(LOCK))?, input::BYTE_LIMIT)?,
    );
    for &(key, name) in BUNDLE_INPUTS {
        let b = input::read(&input::confined(root, Path::new(name))?, input::BYTE_LIMIT)?;
        if lock["files"][name] != digest(&b) {
            return Err(invalid("Input changed during collection"));
        }
        files.insert(key.into(), b);
    }
    if take(&files, "lock.json")? != lock {
        return Err(invalid("Lock changed during collection"));
    }
    let observations = match evidence {
        Some(path) if !path.is_dir() => input::read(&path, input::BYTE_LIMIT)?,
        source => {
            let target = m["target"]
                .as_str()
                .ok_or_else(|| invalid("Invalid target"))?;
            match source {
                Some(path) => crate::native::collect(&path, target, &mut files)?,
                None => crate::host::execute(root, &lock, &mut files)?,
            }
            json_bytes(&crate::native::project(&files, target)?)
        }
    };
    files.insert("raw/observations.json".into(), observations);
    files.insert("tools.json".into(),json_bytes(&json!({"helpers":lock["helpers"],"oracleSha256":lock["oracle"],"driverSha256":lock["driver"],"runtime":if files.contains_key("host/run.json"){"executed"}else{"not-run"}})));
    let mut report = evaluate(&mut files, strict, &args.claim)?;
    let bundle = match args.bundle {
        Some(dir) => dir,
        None => bundle_dir(root)?,
    };
    let index = evidence::write_bundle(&bundle, &files)?;
    report["indexSha256"] = json!(index);
    report["bundle"] = json!(bundle);
    Ok(report)
}
pub fn replay(args: Replay) -> Result<Value> {
    let mut files = evidence::verify_bundle(&args.bundle, &args.index_sha256)?;
    let saved = take(&files, "report.json")?;
    let prior = files.clone();
    let mut report = evaluate(
        &mut files,
        saved["operation"] == "check",
        saved["claim"]
            .as_str()
            .ok_or_else(|| incomplete("Missing claim"))?,
    )?;
    if files != prior {
        return Err(Problem(
            5,
            "REPLAY_DIVERGENCE",
            "Recomputed evidence differs from the saved run".into(),
        ));
    }
    if report.as_object_mut().unwrap().remove("pass").is_some() {
        report["runtimeAdmission"] = json!("recorded");
        report["replayKind"] = json!("oracle-only");
    }
    report["operation"] = json!("replay");
    report["indexSha256"] = json!(args.index_sha256);
    Ok(report)
}
