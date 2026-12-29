use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

const NEAR: &str = "near-wasm-v1";
const ACKI: &str = "acki-avm-v2";
const NEAR_WAT: &str = include_str!("fixtures/near.wat");
const ACKI_WAT: &str = include_str!("fixtures/acki.wat");

struct Sandbox(PathBuf);

impl Sandbox {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "wc-inspect-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn put(&self, path: &str, data: impl AsRef<[u8]>) {
        fs::write(self.0.join(path), data).unwrap();
    }

    fn run(&self, target: &str, input: &[&str], exit: i32) -> Value {
        let output = Command::new(env!("CARGO_BIN_EXE_rattle-contract"))
            .current_dir(&self.0)
            .args(["inspect", "--target", target])
            .args(input)
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(exit), "{output:?}");
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(report["schema"], "wc/inspect/1");
        assert_eq!(report["exit"], exit);
        assert_eq!(report["modelProof"], "not-run");
        assert_eq!(report["traceCheck"], "not-run");
        assert_eq!(report["runtimeAdmission"], "not-run");
        assert_eq!(report["implementationEquivalence"], "not-proved");
        assert_eq!(report["coverage"], "none");
        report
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn c02_requires_explicit_selection_without_running_cargo() {
    let dir = Sandbox::new();
    dir.put("Cargo.toml", "[workspace]\nmembers=['vault','peer']");
    for name in ["vault", "peer"] {
        fs::create_dir(dir.0.join(name)).unwrap();
        dir.put(
            &format!("{name}/Cargo.toml"),
            format!("[package]\nname='{name}'"),
        );
        dir.put(
            &format!("{name}/build.rs"),
            "compile_error!(\"do not build\");",
        );
    }
    let bytes = wat::parse_str(NEAR_WAT).unwrap();
    dir.put("one.wasm", &bytes);
    dir.put("two.wasm", wat::parse_str(ACKI_WAT).unwrap());
    dir.run(NEAR, &["--source", "."], 2);
    let mut args = vec![
        "--source",
        ".",
        "--package",
        "vault",
        "--features",
        "none",
        "--methods",
        "reserve",
    ];
    dir.run(NEAR, &args, 2);
    args.extend(["--wasm", "one.wasm"]);
    let selected = dir.run(NEAR, &args, 0);
    assert_eq!(selected["selection"]["manifest"], "vault/Cargo.toml");
    assert_eq!(selected["sourceBinding"], "missing");
    assert_eq!(selected["sha256"], hex::encode(Sha256::digest(&bytes)));
    assert_eq!(fs::read(dir.0.join("one.wasm")).unwrap(), bytes);
    assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 5);
    args[9] = "../one.wasm";
    dir.run(NEAR, &args, 2);
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("one.wasm", dir.0.join("linked.wasm")).unwrap();
        args[9] = "linked.wasm";
        dir.run(NEAR, &args, 2);
    }
    args[9] = "one.wasm";
    args[7] = "absent";
    let report = dir.run(NEAR, &args, 2);
    assert_eq!(
        report["profile"]["conflicts"][0]["code"],
        "ENTRYPOINT_MISSING"
    );
}

#[test]
fn c03_inventory_does_not_infer_a_typed_interface_or_start_the_module() {
    let dir = Sandbox::new();
    dir.put("guest", wat::parse_str(NEAR_WAT).unwrap());
    let report = dir.run(NEAR, &["--wasm", "guest"], 0);
    assert_eq!(report["sourceBinding"], "not-requested");
    assert_eq!(report["interfaceBinding"], "raw-only");
    assert_eq!(report["inventory"]["imports"][0]["signature"], "(i64)->()");
    assert_eq!(report["inventory"]["start"], 5);
    assert_eq!(report["inventory"]["memories"][0]["maximum"], "4");
    assert_eq!(report["profile"]["entrypoints"], json!(["reserve"]));
    assert_eq!(
        report["profile"]["requiredFeatures"],
        json!(["sha3_host_fns"])
    );
    assert_eq!(report["inventory"]["exports"][4]["index"], 4);
}

#[test]
fn c11_same_bytes_have_independent_profiles() {
    let dir = Sandbox::new();
    for (wat, expected, other) in [(ACKI_WAT, ACKI, NEAR), (NEAR_WAT, NEAR, ACKI)] {
        let bytes = wat::parse_str(wat).unwrap();
        dir.put("guest", &bytes);
        let a = dir.run(expected, &["--wasm", "guest"], 0);
        let b = dir.run(other, &["--wasm", "guest"], 2);
        assert_eq!(a["sha256"], b["sha256"]);
        assert_eq!(a["inventory"], b["inventory"]);
        assert_eq!(b["interfaceBinding"], "conflict");
        if expected == ACKI {
            assert_eq!(
                a["profile"]["wasmBlake3"],
                blake3::hash(&bytes).to_hex().as_str()
            );
        }
    }
}

#[test]
fn wrong_host_signatures_keep_the_raw_inventory() {
    let dir = Sandbox::new();
    for (target, wrong) in [
        (NEAR, NEAR_WAT.replacen("(param i64)", "(param i32)", 1)),
        (
            ACKI,
            ACKI_WAT.replace("param i32 i32 i32 i32", "param i32 i32"),
        ),
    ] {
        dir.put("guest", wat::parse_str(wrong).unwrap());
        let report = dir.run(target, &["--wasm", "guest"], 2);
        assert_eq!(report["profile"]["conflicts"][0]["code"], "HOST_SIGNATURE");
        assert!(report["inventory"]["exports"].is_array());
    }
}

#[test]
fn incomplete_module_and_excess_sections_do_not_produce_an_inventory() {
    let dir = Sandbox::new();
    let mut bytes = wat::parse_str(NEAR_WAT).unwrap();
    bytes.pop();
    dir.put("guest", &bytes);
    let report = dir.run(NEAR, &["--wasm", "guest"], 5);
    assert!(report.get("inventory").is_none());
    bytes = wat::parse_str("(module)").unwrap();
    for _ in 0..513 {
        bytes.extend([0, 1, 0]);
    }
    dir.put("guest", bytes);
    assert_eq!(
        dir.run(NEAR, &["--wasm", "guest"], 5)["error"]["code"],
        "SECTION_LIMIT"
    );
}

fn corpus() -> Value {
    let bytes = include_bytes!("fixtures/avm/account-readback-vectors.json");
    assert_eq!(
        hex::encode(Sha256::digest(bytes)),
        "60bd1ab871453d40e633b8e2d4b36f06642e875e45601f9f6918562f923f41c0"
    );
    serde_json::from_slice(bytes).unwrap()
}

#[test]
fn a01_all_sdk_vectors_including_both_native_envelopes() {
    let dir = Sandbox::new();
    let corpus = corpus();
    let cases = corpus["vectors"].as_array().unwrap();
    assert_eq!(cases.len(), 21);
    let mut native = 0;
    for case in cases {
        dir.put(
            "boc",
            hex::decode(case["payload"].as_str().unwrap()).unwrap(),
        );
        let expected = case["expect"].as_str().unwrap();
        let bad = matches!(expected, "malformed" | "data_hash_mismatch");
        let report = dir.run(
            ACKI,
            &[
                "--readback",
                "boc",
                "--account-id",
                corpus["account_id"].as_str().unwrap(),
            ],
            if bad { 5 } else { 0 },
        );
        if bad {
            assert_eq!(report["error"]["code"], expected, "{}", case["name"]);
        } else {
            assert_eq!(report["account"]["state"], expected);
            assert_eq!(report["account"]["codeHash"], case["code_hash"]);
            if expected == "native" {
                assert_eq!(report["account"]["route"], "acki-tvm");
                native += 1;
            }
        }
        assert_eq!(report["anchor"], "latest-only");
    }
    assert_eq!(native, 2);
}

#[test]
fn a01_rejects_wrong_account_duplicate_ecc_and_unbounded_lengths() {
    let dir = Sandbox::new();
    let corpus = corpus();
    let bytes = hex::decode(corpus["vectors"][0]["payload"].as_str().unwrap()).unwrap();
    dir.put("boc", &bytes);
    let run = |account: &str| dir.run(ACKI, &["--readback", "boc", "--account-id", account], 5);
    assert_eq!(
        run(&"00".repeat(32))["error"]["code"],
        "ACCOUNT_ID_MISMATCH"
    );
    let id = corpus["account_id"].as_str().unwrap();
    let mut malformed = bytes.clone();
    malformed[85..93].copy_from_slice(&u64::MAX.to_le_bytes());
    dir.put("boc", malformed);
    assert_eq!(run(id)["error"]["code"], "malformed");
    let mut duplicate = bytes.clone();
    duplicate[85..93].copy_from_slice(&2u64.to_le_bytes());
    duplicate.splice(113..113, bytes[93..113].iter().copied());
    dir.put("boc", duplicate);
    assert_eq!(run(id)["error"]["code"], "malformed");
}

#[test]
fn near_catalog_is_frozen_and_feature_gates_are_explicit() {
    let catalog = include_str!("../src/adapters/near.tsv");
    assert_eq!(catalog.lines().count(), 98);
    assert_eq!(
        hex::encode(Sha256::digest(catalog)),
        "d170475652ddde224a7a57936151cd74c9c3a5e092f38b0654e90b9e8be1c688"
    );
    let dir = Sandbox::new();
    dir.put(
        "guest",
        wat::parse_str(NEAR_WAT.replace("sha3_256", "unknown_host")).unwrap(),
    );
    let report = dir.run(NEAR, &["--wasm", "guest"], 2);
    assert_eq!(
        report["profile"]["conflicts"][0]["code"],
        "UNSUPPORTED_IMPORT"
    );
    assert_eq!(report["profile"]["requiredFeatures"], json!([]));
}

#[test]
fn input_and_signature_budgets_are_enforced() {
    let dir = Sandbox::new();
    fs::File::create(dir.0.join("guest"))
        .unwrap()
        .set_len(16 * 1024 * 1024 + 1)
        .unwrap();
    let report = dir.run(NEAR, &["--wasm", "guest"], 5);
    assert_eq!(report["error"]["code"], "BYTE_LIMIT");
    let wat = format!(
        r#"(module (func (export "f") (param {})))"#,
        "i32 ".repeat(129)
    );
    dir.put("guest", wat::parse_str(wat).unwrap());
    let report = dir.run(NEAR, &["--wasm", "guest"], 5);
    assert_eq!(report["error"]["code"], "TYPE_LIMIT");
}

#[test]
fn avm_inspection_rejects_mixed_modes_before_reading() {
    let run = |args: &[&str]| {
        std::process::Command::new(env!("CARGO_BIN_EXE_rattle-contract"))
            .arg("inspect")
            .args(args)
            .output()
            .unwrap()
    };
    for args in [
        vec![
            "avm",
            "--message",
            "m",
            "--account",
            "a",
            "--config",
            "missing",
        ],
        vec![
            "--target",
            "acki-avm-v2",
            "avm",
            "--message",
            "m",
            "--config",
            "missing",
        ],
        vec![
            "avm",
            "--account",
            "a",
            "--find-splits",
            "--config",
            "missing",
        ],
        vec!["avm", "--dapp", "a", "--snapshot", "missing"],
        vec![
            "avm",
            "--dapp",
            "a",
            "--endpoint",
            "invalid",
            "--config",
            "missing",
        ],
    ] {
        assert_eq!(run(&args).status.code(), Some(2), "{args:?}");
    }
    let out = run(&["avm", "--message", "bad", "--endpoint", "invalid"]);
    assert_eq!(out.status.code(), Some(2));
    let report: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(report["error"]["code"], "INVALID_SELECTION");
}
