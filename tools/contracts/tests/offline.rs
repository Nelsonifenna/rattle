use serde_json::{Value, json};
use std::fs;
use std::path::Path;
use std::process::Command;

const CLI: &str = env!("CARGO_BIN_EXE_rattle-contract");
const ORACLE: &str = env!("CARGO_BIN_EXE_wc-oracle");
fn invoke(bin: &str, args: &[&str], expected: i32) -> Value {
    let output = Command::new(bin).args(args).output().unwrap();
    let data: Value = serde_json::from_slice(&output.stdout)
        .unwrap_or_else(|_| panic!("{args:?}: {}", String::from_utf8_lossy(&output.stderr)));
    assert_eq!(output.status.code(), Some(expected), "{args:?} {data}");
    assert_eq!(data["exit"], expected);
    assert_eq!(data["implementationEquivalence"], "not-proved");
    data
}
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
    let path = Path::new(p).parent().unwrap().join("observations.json");
    write(&path, steps);
    command(
        &[
            "compare",
            "--project",
            p,
            "--evidence",
            path.to_str().unwrap(),
        ],
        exit,
    )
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
