//! The only executable proof graph is the reviewed, locally installed model.
//! Project files are compared as bytes. No project build target enters this worker.
use crate::{Problem, Result, digest, incomplete, input, invalid, project::*, wire};
use serde_json::{Value, json};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

pub const THEOREMS: &str = "verification/proofs/reservation.antt";
pub const TACTIC: &str = "verification/proofs/Lib.antt";
pub const BODY: &[u8] = include_bytes!("../model/src/main.rt");
pub const SPECS: &[u8] = include_bytes!("../model/specs/Lib.antt");
pub const PROOFS: &[u8] = include_bytes!("../model/proofs/Lib.antt");
const RATTLE: &str = "f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0";
const BAZEL: &str = "7f775b54bbec487efaf0f49ccda1d2ed02cd34f582edfdd6aeeec76e39ef585c";
const SOURCE: [(&str, &[u8]); 6] = [
    ("src/main.rt", BODY),
    ("specs/Lib.antt", SPECS),
    ("proofs/Lib.antt", PROOFS),
    ("BUILD.bazel", include_bytes!("../model/BUILD.bazel")),
    ("MODULE.bazel", include_bytes!("../model/MODULE.bazel")),
    (
        "MODULE.bazel.lock",
        include_bytes!("../model/MODULE.bazel.lock"),
    ),
];
fn path(key: &str) -> Result<PathBuf> {
    let p = PathBuf::from(env::var_os(key).ok_or_else(|| {
        Problem(
            5,
            "REPLAY_TOOL_MISSING",
            format!("Set {key} to the local tool path"),
        )
    })?);
    if !p.is_absolute() {
        return Err(invalid(format!("{key} must be absolute")));
    }
    p.canonicalize()
        .map_err(|_| Problem(5, "REPLAY_TOOL_MISSING", key.into()))
}
pub fn registry() -> Value {
    let names: [&[&str]; 6] = [
        &["start", "first_send"],
        &[
            "sequence",
            "send_history",
            "pay_p",
            "pay_q",
            "reimburse",
            "handler_history",
            "machine_trace",
            "final_total",
        ],
        &[
            "step_send",
            "step_success",
            "step_refusal",
            "pay_p",
            "pay_q",
        ],
        &[
            "wrong_sender",
            "wrong_peer",
            "wrong_ticket",
            "rejected_sender",
            "rejected_peer",
            "step_unauthorized",
            "stale_refusal",
            "rejected_handler",
        ],
        &[
            "progress",
            "witness",
            "first_send",
            "step_send",
            "step_invalid",
            "step_limit",
        ],
        &[
            "settlement",
            "pending_handler",
            "step_terminal",
            "step_success",
            "step_refusal",
            "step_invalid",
        ],
    ];
    let properties:Vec<_>=PROPERTIES.iter().zip(names).map(|(name,lemmas)|json!({
        "propertyId":name,"actor":"vault","version":"1","origin":"WC/1 §4.2","review":"reviewed",
        "methods":["reserve","resolve"],"predicate":name,"definitions":["admit","reserve","finish","transition","failed_handler"],
        "source":MODEL,"theoremSource":THEOREMS,"theorems":lemmas,"proof":null,
        "assumptions":["authenticated-commands","initial-supply-10","two-fixed-peers","application-credits-only"],
        "cases":["interleaved"],"controls":controls()
    })).collect();
    json!({"schema":"wc/obligations/1","properties":properties})
}
mod records;
fn dependencies(theorem: &[u8]) -> Result<Value> {
    let spec = std::str::from_utf8(SPECS).expect("internal spec");
    let mut result = json!({});
    let module = records::Module::parse(theorem)?;
    for prop in registry()["properties"].as_array().unwrap() {
        let mut refs = vec![];
        for (k, prefix) in [("theorems", "pub "), ("definitions", "abbrev pub ")] {
            for name in prop[k].as_array().unwrap() {
                let key = name.as_str().unwrap();
                let declaration = format!("{prefix}{key} :");
                let line = spec.lines().position(|l| l.starts_with(&declaration));
                if line.is_none() {
                    return Err(Problem(3, "UNCHECKED_DEPENDENCY", key.into()));
                }
                let compiled = module.declaration(key, k)?;
                refs.push(json!({"name":key,"source":THEOREMS,"line":line.unwrap()+1,"compiled":compiled}));
            }
        }
        result[prop["propertyId"].as_str().unwrap()] = json!(refs);
    }
    Ok(result)
}
pub fn graph() -> Value {
    let mut inputs = json!({});
    for (name, data) in SOURCE {
        inputs[name] = json!(digest(data))
    }
    json!({"compiler":RATTLE,"bazel":BAZEL,"inputs":inputs,"target":"//:program","targetIsa":"x86_64-linux"})
}
fn trusted() -> Result<PathBuf> {
    let model = path("WC_MODEL_HOME")?;
    for (name, data) in SOURCE {
        if input::read(
            &input::confined(&model, Path::new(name))?,
            input::BYTE_LIMIT,
        )? != data
        {
            return Err(Problem(3, "CHECKER_SOURCE_DRIFT", name.into()));
        }
    }
    for dir in ["src", "specs", "proofs"] {
        if fs::read_dir(model.join(dir)).map_err(io)?.count() != 1 {
            return Err(invalid("Unexpected checker input"));
        }
    }
    check_model_entries(&model)?;
    let compiler = model.join(".rattle/rattle/build/rattle");
    if digest(&input::read(&compiler, 160 * 1024 * 1024)?) != RATTLE {
        return Err(Problem(
            3,
            "COMPILER_DRIFT",
            "Expected Rattle 1.0.0-alpha.2".into(),
        ));
    }
    Ok(model)
}

fn check_model_entries(model: &Path) -> Result<()> {
    for entry in fs::read_dir(model).map_err(io)? {
        let entry = entry.map_err(io)?;
        let name = entry.file_name();
        let name = name
            .to_str()
            .ok_or_else(|| invalid("Invalid checker path"))?;
        // Bazel names the execroot link after the workspace directory.
        if let Some(workspace) = name.strip_prefix("bazel-")
            && model.file_name() == Some(std::ffi::OsStr::new(workspace))
            && entry.file_type().map_err(io)?.is_symlink()
        {
            continue;
        }
        if !matches!(
            name,
            "src"
                | "specs"
                | "proofs"
                | "BUILD.bazel"
                | "MODULE.bazel"
                | "MODULE.bazel.lock"
                | ".rattle"
                | ".rattle-version"
                | ".gitignore"
                | ".bazelversion"
                | "bazel-bin"
                | "bazel-out"
                | "bazel-testlogs"
        ) {
            return Err(invalid(format!("Unexpected checker file {name}")));
        }
    }
    Ok(())
}
fn run_checker() -> Result<Value> {
    let home = trusted()?;
    let bazel = path("WC_BAZEL_PATH")?;
    if digest(&input::read(&bazel, 200 * 1024 * 1024)?) != BAZEL {
        return Err(invalid("Expected Bazel 9.3.1 for Linux x86_64"));
    }
    let mut cmd = Command::new(bazel);
    cmd.current_dir(&home)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", path("HOME")?)
        .args([
            "--batch",
            "--ignore_all_rc_files",
            "build",
            "//:program",
            "--jobs=2",
            "--local_resources=memory=8192",
            "--repository_disable_download",
            "--lockfile_mode=error",
            "--noshow_progress",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::inherit());
    let mut child = cmd.spawn().map_err(io)?;
    let now = Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(io)? {
            if !status.success() {
                return Err(Problem(
                    if status.code() == Some(1) { 3 } else { 5 },
                    "CHECKER_FAILURE",
                    status.to_string(),
                ));
            }
            break;
        }
        if now.elapsed() > Duration::from_secs(1800) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(incomplete("Checker timed out"));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let bin = trusted()?.join("bazel-bin");
    let executable = input::read(&bin.join("program"), input::BYTE_LIMIT)?;
    let theorem = input::read(&bin.join("program.theorem"), input::BYTE_LIMIT)?;
    if theorem.is_empty()
        || executable.is_empty()
        || executable != input::read(&bin.join("program.verdict"), input::BYTE_LIMIT)?
    {
        return Err(Problem(
            3,
            "VERDICT_MISMATCH",
            "Missing theorem or changed executable".into(),
        ));
    }
    Ok(
        json!({"graph":graph(),"executableSha256":digest(&executable),"theoremSha256":digest(&theorem),"dependencies":dependencies(&theorem)?,
        "reviewedDomain":"WC/1 reservation transition, two fixed beneficiaries and bounded histories",
        "trusted":["prebuilt Rattle and matching sources","Bazel toolchain and cache","slot-to-beneficiary mapping","authenticated inputs","command and result codecs"]}),
    )
}

pub fn prove(args: Project) -> Result<Value> {
    let root = &args.project;
    let m = load(root)?;
    let reg = wire::read(&input::confined(root, Path::new(REGISTRY))?)?;
    if m["model"] != "reservation-v1" {
        return Ok(
            json!({"operation":"prove","exit":3,"modelProof":"unproved","coverage":"none",
            "obligations":crate::compare::missing_proofs(&reg),"diagnostics":["REQUIRED_PROOFS_MISSING"]}),
        );
    }
    let lock = verify(root)?;
    let scope = &lock["inputs"][SCOPE];
    if m["cases"] != json!(["interleaved"])
        || reg != registry()
        || lock["files"][MODEL] != digest(BODY)
        || lock["files"][THEOREMS] != digest(SPECS)
        || lock["files"][TACTIC] != digest(PROOFS)
        || scope["properties"] != json!(PROPERTIES)
        || scope["cases"] != json!(["interleaved"])
        || scope["target"] != m["target"]
        || scope["methods"] != json!(["reserve", "resolve"])
        || lock["inputs"][PROJECTION] != projection()
        || lock["inputs"][CONTROLS] != controls()
        || lock["files"][CASE] != digest(CASE_BYTES)
    {
        return Err(Problem(
            3,
            "UNREVIEWED_MODEL",
            "Model, theorem registry or scope differs from the checked example".into(),
        ));
    }
    let record = run_checker()?;
    if verify(root)? != lock {
        return Err(Problem(
            3,
            "STALE_PROOF",
            "Project changed during checking".into(),
        ));
    }
    let mut props = reg["properties"].clone();
    for p in props.as_array_mut().unwrap() {
        p["proof"] = json!("checked")
    }
    Ok(
        json!({"operation":"prove","exit":0,"modelProof":"proved","checker":record,
        "obligations":props,"coverage":"partial","scope":"model-only","traceCheck":"not-run"}),
    )
}

/// Run the pinned local Linux oracle. The argument list is the authenticated input prefix.
/// Neither the path nor the executable ever comes from the evidence directory.
pub fn verified_program(checker: &Value) -> Result<PathBuf> {
    if checker["graph"] != graph() {
        return Err(incomplete("Unknown proof graph or step domain"));
    }
    let bin = path("WC_MODEL_HOME")?.join("bazel-bin");
    let program = bin.join("program");
    let absent = || {
        Problem(
            5,
            "REPLAY_TOOL_MISSING",
            "Missing checked Rattle program".into(),
        )
    };
    let bytes = input::read(&program, input::BYTE_LIMIT).map_err(|_| absent())?;
    let theorem =
        input::read(&bin.join("program.theorem"), input::BYTE_LIMIT).map_err(|_| absent())?;
    if dependencies(&theorem)? != checker["dependencies"]
        || digest(&bytes) != checker["executableSha256"]
        || digest(&theorem) != checker["theoremSha256"]
        || input::read(&bin.join("program.verdict"), input::BYTE_LIMIT).map_err(|_| absent())?
            != bytes
    {
        return Err(Problem(
            5,
            "REPLAY_TOOL_MISMATCH",
            "Rattle verdict or theorem differs".into(),
        ));
    }
    Ok(program)
}
pub fn reference(program: &Path, commands: &[u8]) -> Result<Vec<Value>> {
    let steps = commands.len();
    if !(1..=6).contains(&steps) || commands.iter().any(|c| !(1..=11).contains(c)) {
        return Err(incomplete("Unknown command or schedule length"));
    }
    let dir = tempfile::tempdir().map_err(io)?;
    let out = Command::new(program)
        .args(commands.iter().map(u8::to_string))
        .current_dir(dir.path())
        .env_clear()
        .stdin(Stdio::null())
        .output()
        .map_err(|_| Problem(5, "REPLAY_TOOL_MISSING", "Missing Rattle oracle".into()))?;
    if !out.status.success() || out.stdout.len() > 1024 {
        return Err(incomplete("Rattle worker failure"));
    }
    let mut rows = Vec::new();
    for (i, line) in std::str::from_utf8(&out.stdout)
        .map_err(|_| incomplete("Model encoding"))?
        .lines()
        .enumerate()
    {
        let fields: Vec<_> = line.split_whitespace().collect();
        let [code, status, free, p, q, a, b, effect] = fields.as_slice() else {
            return Err(incomplete("Model record width"));
        };
        if code
            .parse::<u8>()
            .ok()
            .is_none_or(|n| Some(&n) != commands.get(i))
        {
            return Err(incomplete("Model step order"));
        }
        let mut pending = json!({});
        let mut completed = json!({});
        let mut consumed = Vec::new();
        for (ticket, phase, amount, peer) in [("A", *a, "4", "P"), ("B", *b, "3", "Q")] {
            match phase {
                "0" => {}
                "1" => pending[ticket] = json!(amount),
                "2" => {
                    consumed.push(ticket);
                    completed[peer] = json!(amount);
                }
                "3" => consumed.push(ticket),
                _ => return Err(incomplete("Unknown model phase")),
            }
        }
        for (actor, balance) in [("P", *p), ("Q", *q)] {
            if completed[actor].as_str().unwrap_or("0") != balance {
                return Err(incomplete(format!(
                    "Model credit for {actor} differs from its ticket"
                )));
            }
        }
        let decision = match *status {
            "0" => "accepted",
            "1" => "refused",
            "2" => "uncommitted",
            "3" => "duplicate",
            _ => return Err(incomplete("Unknown decision")),
        };
        let effects = match *effect {
            "0" => json!([]),
            "1" => json!(["send:A:P:4"]),
            "2" => json!(["send:B:Q:3"]),
            _ => return Err(incomplete("Unknown model effect")),
        };
        rows.push(json!({"free":free,"pending":pending,"done":completed,"consumed":consumed,"decision":decision,"effects":effects}));
    }
    if rows.len() != steps {
        return Err(incomplete("Missing Rattle result"));
    }
    Ok(rows)
}

#[cfg(unix)]
#[test]
fn bazel_workspace_link_follows_the_model_directory_name() {
    use std::os::unix::fs::symlink;

    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("execroot");
    fs::create_dir(&root).unwrap();
    for name in ["model", "review-copy"] {
        let model = tmp.path().join(name);
        fs::create_dir(&model).unwrap();
        let link = model.join(format!("bazel-{name}"));
        fs::write(&link, b"unexpected file").unwrap();
        assert!(check_model_entries(&model).is_err());
        fs::remove_file(&link).unwrap();
        symlink(&root, &link).unwrap();
        assert!(check_model_entries(&model).is_ok());
        symlink(&root, model.join("bazel-unrelated")).unwrap();
        assert!(check_model_entries(&model).is_err());
    }
}
