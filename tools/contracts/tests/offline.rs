use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::process::Command;

const CLI: &str = env!("CARGO_BIN_EXE_rattle-contract");
const ORACLE: &str = env!("CARGO_BIN_EXE_wc-oracle");
#[track_caller]
fn invoke(bin: &str, args: &[&str], expected: i32) -> Value {
    let output = Command::new(bin).args(args).output().unwrap();
    assert_eq!(output.status.code(), Some(expected));
    let data: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
        panic!(
            "invalid CLI JSON at line {}, column {}",
            error.line(),
            error.column()
        )
    });
    assert_eq!(data["exit"].as_i64(), Some(i64::from(expected)));
    assert!(data["implementationEquivalence"] == "not-proved");
    data
}
#[track_caller]
fn command(args: &[&str], code: i32) -> Value {
    invoke(CLI, args, code)
}
fn create(dir: &Path, target: &str) -> String {
    let p = dir.join("reserve").to_str().unwrap().to_owned();
    command(&["init", "--target", target, "--out", &p], 0);
    command(&["generate", "--check", "--project", &p], 0);
    command(&["lock", "--update", "--project", &p], 0);
    p
}
fn read(p: &Path) -> Value {
    serde_json::from_slice(&fs::read(p).unwrap()).unwrap()
}
fn write(p: &Path, v: &Value) {
    fs::write(p, serde_json::to_vec(v).unwrap()).unwrap();
}
fn observations() -> Value {
    serde_json::from_str(include_str!("../templates/common/observations.json")).unwrap()
}
fn compare(p: &str, steps: &Value, exit: i32) -> Value {
    observe("compare", p, steps, "local", exit)
}
fn observe(operation: &str, p: &str, steps: &Value, claim: &str, exit: i32) -> Value {
    let path = Path::new(p).parent().unwrap().join("observations.json");
    write(&path, steps);
    command(
        &[
            operation,
            "--project",
            p,
            "--claim",
            claim,
            "--evidence",
            path.to_str().unwrap(),
        ],
        exit,
    )
}
fn replay_verdict(report: &Value) {
    let replayed = command(
        &[
            "replay",
            "--bundle",
            report["bundle"].as_str().unwrap(),
            "--index-sha256",
            report["indexSha256"].as_str().unwrap(),
        ],
        report["exit"].as_i64().unwrap() as i32,
    );
    for key in [
        "claim",
        "traceCheck",
        "firstMismatch",
        "diagnostics",
        "completedSteps",
    ] {
        assert_eq!(replayed[key], report[key], "{key}");
    }
}
#[test]
fn cli_failures_omit_arguments_and_child_output() {
    fn failure_message(args: &[&str], expected: i32) -> String {
        let Err(failure) = std::panic::catch_unwind(|| command(args, expected)) else {
            panic!("expected the test helper to reject the result");
        };
        *failure.downcast::<String>().unwrap()
    }

    // Clap exits 2 without JSON. A successful init returns JSON and exits 0.
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("diagnostic-marker");
    let out = project.to_str().unwrap();
    let invalid = failure_message(&["diagnostic-marker"], 2);
    let mismatch = failure_message(&["init", "--target", "near-wasm-v1", "--out", out], 1);
    assert!(project.join("rattle-contract.json").is_file());
    for message in [invalid, mismatch] {
        for marker in ["diagnostic-marker", "Usage:", "wc/result/1"] {
            assert!(!message.contains(marker));
        }
    }
}

#[test]
fn near_projects_and_fixtures_exclude_wee_alloc() {
    let dir = tempfile::tempdir().unwrap();
    let project = create(dir.path(), "near-wasm-v1");
    for lock in [
        Path::new(&project).join("contracts/vault/Cargo.lock"),
        Path::new(&project).join("contracts/worker/Cargo.lock"),
        Path::new("adapters/near/fixtures/Cargo.lock").to_owned(),
    ] {
        let contents = fs::read_to_string(&lock).unwrap();
        let doc: toml::Table = toml::from_str(&contents).unwrap();
        let packages = doc["package"].as_array().unwrap();
        let has = |name| packages.iter().any(|p| p["name"].as_str() == Some(name));
        assert!(has("near-sdk"), "missing NEAR SDK in {}", lock.display());
        assert!(!has("wee_alloc"), "wee_alloc in {}", lock.display());
    }
}

#[test]
fn capture_checks_the_project_and_event_window_before_reading() {
    let d = tempfile::tempdir().unwrap();
    let p = create(d.path(), "acki-avm-v2");
    let out = Path::new(&p).join(".rattle-contract/events");
    let account = format!("{}:{}", "ab".repeat(32), "cd".repeat(32));
    let args = [
        "capture",
        "--project",
        &p,
        "--network",
        "local",
        "--genesis",
        "test",
        "--account",
        &account,
        "--endpoint",
        "https://provider.invalid",
        "--events",
        "--event-from",
        "21",
        "--event-to",
        "20",
        "--out",
        out.to_str().unwrap(),
    ];
    assert_eq!(
        command(&args, 2)["error"]["message"],
        "Invalid AVM event window"
    );
    fs::write(Path::new(&p).join("changed.txt"), "changed").unwrap();
    assert_eq!(command(&args, 2)["error"]["code"], "STALE_LOCK");
    assert!(!out.exists());
}
#[test]
fn c01_c06_templates_require_proofs_and_positive_witnesses() {
    for target in ["near-wasm-v1", "acki-avm-v2"] {
        let d = tempfile::tempdir().unwrap();
        let p = create(d.path(), target);
        let proof = command(&["check", "--project", &p], 3);
        assert_eq!(proof["modelProof"], "unproved");
        assert_eq!(proof["obligations"].as_array().unwrap().len(), 6);
        command(&["init", "--target", target, "--out", &p], 2);
        let scope = Path::new(&p).join("verification/scope.json");
        let mut v = read(&scope);
        v["cases"] = json!([]);
        write(&scope, &v);
        command(&["generate", "--check", "--project", &p], 2);
        command(&["generate", "--project", &p], 0);
        command(&["lock", "--update", "--project", &p], 0);
        assert_eq!(
            compare(&p, &observations(), 5)["diagnostics"][0]["code"],
            "MISSING_WITNESS_OR_PROPERTY"
        );
    }
}
#[test]
fn c04_c05_c07_first_write_effect_presence_and_ownership() {
    let d = tempfile::tempdir().unwrap();
    let p = create(d.path(), "near-wasm-v1");
    let clean = compare(&p, &observations(), 0);
    assert_eq!(clean["traceCheck"], "matched");
    assert_eq!(clean["completedSteps"], 6);
    assert!(clean.get("pass").is_none());
    let mut obs = observations();
    obs["steps"][0]["free"] = json!("5");
    assert_eq!(
        compare(&p, &obs, 4)["firstMismatch"]["pointer"],
        "/steps/0/free"
    );
    let mut obs = observations();
    obs["steps"][0].as_object_mut().unwrap().remove("effects");
    assert_eq!(
        compare(&p, &obs, 5)["diagnostics"][0]["pointer"],
        "/steps/0/effects"
    );
    obs["steps"][0]["effects"] = json!([]);
    assert_eq!(
        compare(&p, &obs, 4)["firstMismatch"]["pointer"],
        "/steps/0/effects"
    );
    let mut obs = observations();
    obs["steps"][2]["done"] = json!({"P":"3"});
    assert_eq!(
        compare(&p, &obs, 4)["firstMismatch"]["pointer"],
        "/steps/2/done/Q"
    );
    let mut obs = observations();
    obs["steps"].as_array_mut().unwrap().truncate(4);
    assert_eq!(compare(&p, &obs, 5)["completedSteps"], 4);
}
#[test]
fn contradiction_requires_complete_observation_through_first_mismatch() {
    let d = tempfile::tempdir().unwrap();
    let p = create(d.path(), "near-wasm-v1");

    // A mismatch encountered before a missing later field in the same step
    // cannot establish a contradiction.
    let mut obs = observations();
    obs["steps"][0]["free"] = json!("5");
    obs["steps"][0].as_object_mut().unwrap().remove("effects");
    let report = compare(&p, &obs, 5);
    assert!(report["firstMismatch"].is_null());
    assert_eq!(report["traceCheck"], "incomplete");

    // The same rule holds when the missing field appears earlier in the
    // comparison order than the mismatching value.
    let mut obs = observations();
    obs["steps"][0].as_object_mut().unwrap().remove("free");
    obs["steps"][0]["effects"] = json!([]);
    let report = compare(&p, &obs, 5);
    assert!(report["firstMismatch"].is_null());
    assert_eq!(report["traceCheck"], "incomplete");

    // Incompleteness after a fully observed contradiction does not erase the
    // already witnessed first mismatch.
    let mut obs = observations();
    obs["steps"][0]["free"] = json!("5");
    obs["steps"][3].as_object_mut().unwrap().remove("done");
    let report = compare(&p, &obs, 4);
    assert_eq!(report["firstMismatch"]["pointer"], "/steps/0/free");
    assert_eq!(report["traceCheck"], "mismatch");
}

#[test]
fn contradiction_precedes_a_missing_anchor_but_not_a_required_proof() {
    let d = tempfile::tempdir().unwrap();
    let p = create(d.path(), "near-wasm-v1");
    let mut changed = observations();
    changed["steps"][0]["free"] = json!("5");
    for claim in ["fork", "deployed", "historical"] {
        let report = observe("compare", &p, &changed, claim, 4);
        assert_eq!(report["traceCheck"], "mismatch");
        assert_eq!(report["firstMismatch"]["pointer"], "/steps/0/free");
        let diagnostics = report["diagnostics"].as_array().unwrap();
        assert!(diagnostics.contains(&json!({"code":"MISSING_ANCHOR"})));
        assert!(
            diagnostics.contains(&json!({"code":"CONTRADICTION","first":report["firstMismatch"]}))
        );
        let matched = observe("compare", &p, &observations(), claim, 5);
        assert_eq!(matched["traceCheck"], "matched");
        assert_eq!(matched["diagnostics"], json!([{"code":"MISSING_ANCHOR"}]));
        if claim == "deployed" {
            replay_verdict(&report);
            replay_verdict(&matched);
        }
    }
    let unproved = observe("check", &p, &changed, "deployed", 3);
    assert_eq!(unproved["traceCheck"], "mismatch");
    changed["steps"][0]
        .as_object_mut()
        .unwrap()
        .remove("effects");
    assert_eq!(
        observe("compare", &p, &changed, "fork", 5)["traceCheck"],
        "incomplete"
    );
}

#[test]
fn exact_frame_preserves_undeclared_observations_and_blocks_a_match() {
    let d = tempfile::tempdir().unwrap();
    let p = create(d.path(), "near-wasm-v1");
    let mut obs = observations();
    obs["steps"][4]["credited"] = json!({"mallory":"4"});
    obs["steps"][4]["unknownEffects"] = json!(["mint:4"]);
    obs["steps"][4]["a~/b"] = Value::Null;
    let report = compare(&p, &obs, 5);
    assert_eq!(report["traceCheck"], "incomplete");
    assert!(report["firstMismatch"].is_null());
    assert_eq!(report["completedSteps"], 5);
    for key in ["credited", "unknownEffects", "a~0~1b"] {
        assert!(report["diagnostics"].as_array().unwrap().contains(
            &json!({"code":"UNDECLARED_OBSERVATION","pointer":format!("/steps/4/{key}")})
        ));
    }
    let bundle = Path::new(report["bundle"].as_str().unwrap());
    assert_eq!(read(&bundle.join("actual.json")), obs["steps"]);
    replay_verdict(&report);

    obs["steps"][0]["free"] = json!("5");
    assert_eq!(
        compare(&p, &obs, 4)["firstMismatch"]["pointer"],
        "/steps/0/free"
    );
    let mut nested = observations();
    nested["steps"][4]["done"]["mallory"] = json!("4");
    assert_eq!(
        compare(&p, &nested, 4)["firstMismatch"]["pointer"],
        "/steps/4/done/mallory"
    );
}

#[test]
fn nested_mismatch_must_fit_the_replay_decoder_before_writing_a_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let project = create(dir.path(), "near-wasm-v1");
    let mut obs = observations();
    let mut value = json!("5");
    for _ in 0..123 {
        value = Value::Array(vec![value]);
    }
    obs["steps"][0]["free"] = value.clone();
    let report = compare(&project, &obs, 4);
    assert_eq!(report["firstMismatch"]["pointer"], "/steps/0/free");
    replay_verdict(&report);

    // The diagnostic wraps the mismatch one level deeper than the observation.
    obs["steps"][0]["free"] = Value::Array(vec![value]);
    rejected_report(dir.path(), &project, &obs, "INVALID_INPUT");
}

#[test]
fn report_must_fit_the_replay_limit_before_writing_a_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let project = create(dir.path(), "near-wasm-v1");
    let mut obs = observations();
    obs["steps"][0]["free"] = json!("5");
    // Escaping '/' as '~1' doubles the key in the diagnostic pointer.
    obs["steps"][4]["/".repeat(8 * 1024 * 1024)] = json!(true);
    rejected_report(dir.path(), &project, &obs, "BYTE_LIMIT");
}

fn rejected_report(dir: &Path, project: &str, obs: &Value, error: &str) {
    let input = dir.join("observations.json");
    write(&input, obs);
    let bundle = dir.join("bundle");
    let output = Command::new(CLI)
        .args(["compare", "--project", project, "--evidence"])
        .arg(&input)
        .arg("--bundle")
        .arg(&bundle)
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(5));
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(report["exit"], 5);
    assert_eq!(report["error"]["code"], error);
    assert!(report.get("bundle").is_none());
    assert!(report.get("indexSha256").is_none());
    assert!(!bundle.exists());
}

#[test]
fn c09_c12_offline_replay_recomputes_before_reporting() {
    let d = tempfile::tempdir().unwrap();
    let p = create(d.path(), "acki-avm-v2");
    let mut obs = observations();
    obs["steps"][1]["free"] = json!("0");
    let report = compare(&p, &obs, 4);
    let path = report["bundle"].as_str().unwrap();
    let digest = report["indexSha256"].as_str().unwrap();
    let args = ["replay", "--bundle", path, "--index-sha256", digest];
    assert_eq!(command(&args, 4)["firstMismatch"], report["firstMismatch"]);
    let installed = d.path().join("rattle-contract");
    fs::copy(CLI, &installed).unwrap();
    let installed = installed.to_str().unwrap();
    assert_eq!(
        invoke(installed, &args, 5)["error"]["code"],
        "REPLAY_TOOL_MISSING"
    );
    fs::copy(ORACLE, d.path().join("wc-oracle")).unwrap();
    assert_eq!(
        invoke(installed, &args, 4)["firstMismatch"],
        report["firstMismatch"]
    );
    for key in [
        "report.json",
        "projection.json",
        "proof/model.rt",
        "tools.json",
    ] {
        let file = Path::new(path).join(key);
        let orig = fs::read(&file).unwrap();
        fs::write(&file, b"changed").unwrap();
        assert_eq!(command(&args, 5)["error"]["code"], "PAYLOAD_MISMATCH");
        fs::write(&file, orig).unwrap();
    }
    fs::write(
        Path::new(&p).join("verification/model/src/main.rt"),
        "// changed",
    )
    .unwrap();
    assert_eq!(
        command(&["lock", "--project", &p], 2)["error"]["code"],
        "STALE_LOCK"
    );
}
#[test]
fn c02_sidecar_never_writes_to_the_workspace() {
    let d = tempfile::tempdir().unwrap();
    let src = d.path().join("source");
    fs::create_dir(&src).unwrap();
    let file = src.join("vault.wasm");
    let wasm = wat::parse_str("(module (func (export \"reserve\")))").unwrap();
    fs::write(&file, &wasm).unwrap();
    fs::write(
        src.join("Cargo.toml"),
        "[package]\nname='vault'\nversion='1.0.0'\n",
    )
    .unwrap();
    let out = d.path().join("review");
    let cmd = [
        "attach",
        "--source",
        src.to_str().unwrap(),
        "--target",
        "near-wasm-v1",
        "--wasm",
        "vault.wasm",
        "--package",
        "vault",
        "--features",
        "none",
        "--methods",
        "reserve",
        "--out",
    ];
    command(
        &[cmd.as_slice(), &[src.join("review").to_str().unwrap()]].concat(),
        2,
    );
    command(&[cmd.as_slice(), &[out.to_str().unwrap()]].concat(), 0);
    assert_eq!(fs::read_dir(src).unwrap().count(), 2);
    assert_eq!(fs::read(file).unwrap(), wasm);
    assert_eq!(fs::read(out.join("artifacts/contract.wasm")).unwrap(), wasm);
    assert!(read(&out.join("original.json"))["vault.wasm"].is_string());
}
#[test]
fn c10_first_changed_byte_blocks_source_binding() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("vault.wasm");
    let other = dir.path().join("rebuild.wasm");
    let mut guest = wat::parse_str("(module)").unwrap();
    fs::write(&source, &guest).unwrap();
    guest.extend([0, 2, 1, b'x']); // A valid trailing custom section
    fs::write(&other, &guest).unwrap();
    let p = dir.path().join("review");
    let p = p.to_str().unwrap();
    command(
        &[
            "attach",
            "--target",
            "near-wasm-v1",
            "--wasm",
            source.to_str().unwrap(),
            "--out",
            p,
        ],
        0,
    );
    command(&["lock", "--update", "--project", p], 0);
    let result = command(
        &[
            "build",
            "--project",
            p,
            "--rebuilt",
            other.to_str().unwrap(),
        ],
        0,
    );
    assert_eq!(result["comparison"]["firstDifference"], 8);
    assert_eq!(result["sourceBinding"], "different");
    assert_eq!(result["runtimeAdmission"], "not-run");
}
#[test]
fn a02_preserves_inventory_and_refuses_conflicting_companions() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("vault.wasm");
    let abi = dir.path().join("vault.acab");
    let descriptor = dir.path().join("vault.descriptor");
    let v: Value = serde_json::from_str(include_str!("fixtures/avm/reservation.json")).unwrap();
    let mut acab = hex::decode(v["acab"].as_str().unwrap()).unwrap();
    fs::write(&abi, &acab).unwrap();
    fs::write(
        &descriptor,
        hex::decode(v["descriptor"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    fs::write(
        &source,
        wat::parse_str(include_str!("fixtures/acki.wat")).unwrap(),
    )
    .unwrap();
    let args = [
        "inspect",
        "--target",
        "acki-avm-v2",
        "--wasm",
        source.to_str().unwrap(),
        "--acab",
        abi.to_str().unwrap(),
        "--descriptor",
        descriptor.to_str().unwrap(),
    ];
    assert!(command(&args[..7], 5)["inventory"].is_object());
    let partial = command(&args, 0);
    assert_eq!(partial["triple"]["acabAvmAbiBlake3"], v["abiHash"]);
    assert_eq!(partial["triple"]["buildBinding"], "unverified");
    assert_eq!(partial["interfaceBinding"], "raw-only");
    let mut attach = args.to_vec();
    attach[0] = "attach";
    let project = dir.path().join("attached");
    let path = project.to_str().unwrap();
    attach.extend(["--out", path]);
    assert_eq!(command(&attach, 0)["triple"], partial["triple"]);
    assert_eq!(
        fs::read(project.join("artifacts/contract.acab")).unwrap(),
        acab
    );
    command(&["lock", "--update", "--project", path], 0);
    assert_eq!(
        command(&["build", "--project", path], 0)["triple"],
        partial["triple"]
    );
    acab[8] ^= 1;
    fs::write(&abi, &acab).unwrap();
    let wrong = command(&args, 2);
    assert!(wrong["inventory"].is_object());
    assert_eq!(wrong["error"]["code"], "ACAB_SCHEMA_MISMATCH");
}
#[test]
fn c09_relocking_a_changed_proof_does_not_authorize_it() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path().join("reserve");
    let p = d.to_str().unwrap();
    command(
        &[
            "init",
            "--reference",
            "--target",
            "near-wasm-v1",
            "--out",
            p,
        ],
        0,
    );
    let model = d.join("verification/model/src/main.rt");
    let mut code = fs::read_to_string(&model).unwrap();
    code.push_str("\n// unreviewed mutation\n");
    fs::write(&model, code).unwrap();
    command(&["lock", "--project", p, "--update"], 0);
    let r = command(&["prove", "--project", p], 3);
    assert_eq!(r["error"]["code"], "UNREVIEWED_MODEL");
}

#[test]
fn c06_rejection_only_and_empty_or_dangling_registry_never_pass() {
    let dir = tempfile::tempdir().unwrap();
    let p = create(dir.path(), "acki-avm-v2");
    let root = Path::new(&p);
    let relock = || {
        command(&["generate", "--project", &p], 0);
        command(&["lock", "--update", "--project", &p], 0);
    };
    let registry = root.join("verification/obligations.json");
    let original = read(&registry);
    let mut broken = original.clone();
    broken["properties"][0]["cases"] = json!(["absent"]);
    let mut empty = original.clone();
    empty["properties"] = json!([]);
    for reg in [empty, broken] {
        write(&registry, &reg);
        relock();
        assert_eq!(
            compare(&p, &observations(), 5)["error"]["code"],
            "INCOMPLETE_REGISTRY"
        );
    }
    write(&registry, &original);
    let case = root.join("verification/cases/interleaved.json");
    let mut refusals = read(&case);
    for command in refusals["commands"].as_array_mut().unwrap() {
        command["sender"] = json!("unauthorized");
    }
    write(&case, &refusals);
    relock();
    assert_eq!(
        compare(&p, &observations(), 5)["error"]["code"],
        "MISSING_POSITIVE_CASE"
    );
}

#[test]
fn c09_reindexed_inputs_and_forged_first_difference_are_refused() {
    use sha2::{Digest, Sha256};
    let hash = |data: &[u8]| format!("{:x}", Sha256::digest(data));
    let dir = tempfile::tempdir().unwrap();
    let p = create(dir.path(), "near-wasm-v1");
    let mut obs = observations();
    obs["steps"][1]["free"] = json!("0");
    let report = compare(&p, &obs, 4);
    let name = report["bundle"].as_str().unwrap();
    let root = Path::new(name);
    let index = root.join("index.json");
    let original = read(&index);
    let mut forged = read(&root.join("report.json"));
    forged["firstMismatch"]["pointer"] = json!("/forged");
    for (key, change, code) in [
        (
            "proof/model.rt",
            b"// changed".to_vec(),
            "REPLAY_INPUT_MISMATCH",
        ),
        ("projection.json", b"{}".to_vec(), "REPLAY_INPUT_MISMATCH"),
        ("runtime.json", b"{}".to_vec(), "REPLAY_INPUT_MISMATCH"),
        ("tools.json", b"{}".to_vec(), "REPLAY_TOOL_MISMATCH"),
        (
            "report.json",
            serde_json::to_vec(&forged).unwrap(),
            "REPLAY_DIVERGENCE",
        ),
    ] {
        let file = root.join(key);
        let saved = fs::read(&file).unwrap();
        fs::write(&file, &change).unwrap();
        let mut next = original.clone();
        let entry = next["files"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|r| r["path"] == key)
            .unwrap();
        entry["size"] = json!(change.len());
        entry["sha256"] = json!(hash(&change));
        write(&index, &next);
        let digest = hash(&fs::read(&index).unwrap());
        let res = command(&["replay", "--bundle", name, "--index-sha256", &digest], 5);
        assert_eq!(res["error"]["code"], code, "{key}");
        fs::write(&file, saved).unwrap();
    }
    write(&index, &original);
    let res = command(
        &[
            "replay",
            "--bundle",
            name,
            "--index-sha256",
            report["indexSha256"].as_str().unwrap(),
        ],
        4,
    );
    assert_eq!(report["firstMismatch"], res["firstMismatch"]);
}

fn saved_exchange(method: &str, response: Value) -> Value {
    json!({"method":method,"request":{"source":"recorded"},"response":response,"trust":"provider"})
}
fn audit_provider(input: &Value, exit: i32) -> Value {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("capture.json");
    write(&path, input);
    command(
        &["audit", "capture", "--evidence", path.to_str().unwrap()],
        exit,
    )
}
fn archive(exchanges: Value) -> Value {
    json!({"target":"acki-avm-v2","network":{"name":"fixture","genesis":"sdk-fixture","adapter":"acki-avm-v2","provider":"saved","observedAt":"1"},"acquisition":"read-only","exchanges":exchanges,"facts":[],"gaps":[]})
}
#[test]
fn a10_provider_observations_cannot_establish_a_finalized_cut() {
    let mut a = saved_exchange("account", json!({"state":"active"}));
    a["request"]["account"] = json!("a");
    a["block"] = json!("provider-label");
    let mut b = a.clone();
    b["request"]["account"] = json!("b");
    let latest = archive(json!([a, b]));
    let event = archive(json!([saved_exchange(
        "events",
        json!({"events":[{"kind":"sent"}]})
    )]));
    let consumed = archive(json!([saved_exchange(
        "message",
        json!({"status":"consumed"})
    )]));
    for (mut input, reason) in [
        (latest, "NO_COMMON_FINALIZED_SNAPSHOT"),
        (event, "EVENTS_DO_NOT_BIND_ACCOUNT_STATE"),
        (consumed, "DELIVERY_FINALITY_UNKNOWN"),
    ] {
        let r = audit_provider(&input, 0);
        let facts = &r["findings"];
        assert_eq!(facts["anchor"], "latest-only");
        assert_eq!(facts["historicalEligible"], false);
        assert_eq!(facts["commonFinalizedSnapshot"], false);
        assert_eq!(facts["settlement"], "unknown");
        assert!(
            facts["diagnostics"]
                .as_array()
                .unwrap()
                .iter()
                .any(|d| d == reason)
        );
        input["claim"] = json!("historical");
        assert_eq!(
            audit_provider(&input, 5)["error"]["code"],
            "CAPTURE_INCOMPLETE"
        );
    }
}
#[test]
fn a11_component_stays_with_its_parent_and_bridge_credit_stays_open() {
    let bytes = wat::parse_str("(component (core module (func)))").unwrap();
    let guest = saved_exchange(
        "message",
        json!({"op":"RUNWASM","component":{"wasm":hex::encode(&bytes),"arguments":[]}}),
    );
    let mut nested = archive(json!([guest]));
    audit_provider(&nested, 5);
    nested["route"] = json!("tvm-runwasm");
    let r = audit_provider(&nested, 0);
    assert_eq!(r["findings"]["route"], "tvm-runwasm");
    assert_eq!(r["findings"]["component"]["parent"], "acki-tvm");
    assert_eq!(r["findings"]["component"]["scope"], "inventory-only");
    assert_eq!(r["findings"]["component"]["result"], false);
    assert_eq!(r["runtimeAdmission"], "not-run");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("nested.wasm");
    fs::write(&path, &bytes).unwrap();
    for target in ["acki-avm-v2", "near-wasm-v1"] {
        let r = command(
            &[
                "inspect",
                "--target",
                target,
                "--wasm",
                path.to_str().unwrap(),
            ],
            2,
        );
        assert_eq!(r["error"]["code"], "UNSUPPORTED_COMPONENT");
    }
    nested["exchanges"][0]["response"]["component"]["wasm"] =
        json!(hex::encode(&bytes[..bytes.len() - 1]));
    audit_provider(&nested, 5);
    let mut bridge = archive(json!([saved_exchange(
        "message",
        json!({"status":"consumed"})
    )]));
    bridge["route"] = json!("tvm-bridge");
    for legs in [json!(["avm"]), json!(["avm", "avm"]), json!(["avm", "tvm"])] {
        bridge["observed_legs"] = legs;
        assert_eq!(audit_provider(&bridge, 5)["error"]["code"], "CROSS_VM_GAP");
    }
}

#[test]
fn c01_reference_approval_is_explicit_and_never_comes_from_relocking() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("reference");
    let path = root.to_str().unwrap();
    command(
        &[
            "init",
            "--reference",
            "--target",
            "acki-avm-v2",
            "--out",
            path,
        ],
        0,
    );
    let lock = command(&["lock", "--project", path, "--update"], 0);
    let scope = &lock["after"]["inputs"]["verification/scope.json"];
    assert_eq!(scope["approved"], false);
    assert_eq!(scope["modelOrders"]["required"], 15);
    assert_eq!(scope["hostOrders"], json!([[1, 2, 3, 4, 5, 6]]));
    assert_eq!(lock["semanticsApproved"], false);
    let report = compare(path, &observations(), 0);
    let copy = dir.path().join("rerun");
    let refusal = command(
        &[
            "reexecute",
            "--bundle",
            report["bundle"].as_str().unwrap(),
            "--index-sha256",
            report["indexSha256"].as_str().unwrap(),
            "--project",
            path,
            "--out",
            copy.to_str().unwrap(),
        ],
        5,
    );
    assert!(
        refusal["error"]["message"]
            .as_str()
            .unwrap()
            .contains("isolated local check")
    );
    assert!(!copy.exists());
}

#[test]
fn c01_untrusted_runner_pin_cannot_approve_a_near_fixture() {
    let d = tempfile::tempdir().unwrap();
    let project = d.path().join("reference");
    let out = Command::new(CLI)
        .args([
            "init",
            "--reference",
            "--approve-scope",
            "--target",
            "near-wasm-v1",
            "--out",
        ])
        .arg(&project)
        .env("WC_NEAR_RUNNER", ORACLE)
        .env("WC_NEAR_RUNNER_SHA256", "0".repeat(64))
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(5));
    assert_eq!(
        serde_json::from_slice::<Value>(&out.stdout).unwrap()["error"]["code"],
        "HOST_TOOL_MISMATCH"
    );
    assert!(!project.exists());
}

#[test]
fn generation_and_lock_explain_semantic_drift_without_approving_it() {
    let dir = tempfile::tempdir().unwrap();
    let p = create(dir.path(), "acki-avm-v2");
    let root = Path::new(&p);
    let generated = root.join("verification/generated.json");
    let before = fs::read(&generated).unwrap();
    let abi = root.join("contracts/worker/avm-contract.toml");
    let change = fs::read_to_string(&abi)
        .unwrap()
        .replace("peer.bind", "peer.attach")
        .replace("external", "internal")
        .replace("owner_key_offset = 0", "owner_key_offset = 2")
        .replace("len = 64", "len = 32");
    fs::write(abi, change).unwrap();
    let deps = root.join("contracts/worker/Cargo.toml");
    fs::write(
        &deps,
        fs::read_to_string(&deps).unwrap() + "\nnewlib = \"=1.2.3\"\n",
    )
    .unwrap();
    let interface = root.join("verification/interface.json");
    let mut declaration = read(&interface);
    declaration["gas"]["worker.request"] = json!("9 SHELL");
    declaration["effects"]["worker.request"] = json!([]);
    write(&interface, &declaration);
    let scope = root.join("verification/scope.json");
    let mut scope_data = read(&scope);
    scope_data["cases"] = json!([]);
    scope_data["assumptions"] = json!([]);
    scope_data["properties"] = json!([]);
    write(&scope, &scope_data);
    let diff = command(&["generate", "--check", "--project", &p], 2);
    assert_eq!(fs::read(&generated).unwrap(), before);
    assert_eq!(
        command(&["lock", "--update", "--project", &p], 2)["error"]["code"],
        "GENERATION_DRIFT"
    );
    assert_eq!(diff["error"]["code"], "GENERATION_DRIFT");
    let changes = &diff["changes"];
    for field in [
        "entrypoints",
        "callerClasses",
        "codecs",
        "state",
        "gas",
        "effects",
        "dependencies",
        "tests",
        "assumptions",
        "proofCoverage",
        "sources",
    ] {
        assert!(changes[field].is_object(), "{field}");
    }
    assert_eq!(changes["entrypoints"]["removed"]["peer.bind"]["input"], 2);
    assert_eq!(changes["callerClasses"]["added"]["peer.attach"], "internal");
    assert_eq!(
        changes["gas"]["changed"]["worker.request"]["before"],
        "8 SHELL"
    );
    assert_eq!(
        changes["gas"]["changed"]["worker.request"]["after"],
        "9 SHELL"
    );
    assert_eq!(
        command(&["generate", "--project", &p], 0)["changes"],
        *changes
    );
    let updated = command(&["lock", "--update", "--project", &p], 0);
    assert_eq!(updated["priorEvidenceValid"], false);
    assert_eq!(updated["semanticsApproved"], false);
    assert_eq!(updated["changes"]["state"], changes["state"]);
    assert_eq!(read(&interface), declaration);
    let lock = root.join("rattle-contract.lock.json");
    let mut stale = read(&lock);
    stale["helpers"]["/usr/bin/bwrap"] = json!("0".repeat(64));
    write(&lock, &stale);
    assert_eq!(
        command(&["build", "--project", &p], 2)["error"]["code"],
        "STALE_LOCK"
    );
    assert_eq!(
        command(&["lock", "--update", "--project", &p], 0)["changes"]["toolchain"]["changed"]["helpers"]
            ["before"],
        stale["helpers"]
    );
}
