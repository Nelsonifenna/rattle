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
        &["initial", "example"],
        &["preservation", "sequence"],
        &["ownership", "accepted", "elsewhere"],
        &["unauthorized", "uncommitted"],
        &["progress", "witness"],
        &["settlement", "terminal", "compensated", "consumed"],
    ];
    let properties:Vec<_>=PROPERTIES.iter().zip(names).map(|(name,lemmas)|json!({
        "propertyId":name,"actor":"vault","version":"1","origin":"WC/1 §4.2","review":"reviewed",
        "methods":["reserve","resolve"],"predicate":name,"definitions":["reserve","finish","transition"],
        "source":MODEL,"theoremSource":THEOREMS,"theorems":lemmas,"proof":null,
        "assumptions":["authenticated-commands","initial-supply-10","two-fixed-peers","application-credits-only"],
        "cases":["interleaved"],"controls":controls()
    })).collect();
    json!({"schema":"wc/obligations/1","properties":properties})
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
    for entry in fs::read_dir(&model).map_err(io)? {
        let name = entry.map_err(io)?.file_name();
        let name = name
            .to_str()
            .ok_or_else(|| invalid("Invalid checker path"))?;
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
                | "bazel-model"
                | "bazel-bin"
                | "bazel-out"
                | "bazel-testlogs"
        ) {
            return Err(invalid(format!("Unexpected checker file {name}")));
        }
    }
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
        json!({"graph":graph(),"executableSha256":digest(&executable),"theoremSha256":digest(&theorem),
        "reviewedDomain":"WC/1 reservation arithmetic, two fixed beneficiaries and bounded histories",
        "trusted":["prebuilt Rattle and matching sources","Bazel toolchain and cache","slot-to-beneficiary mapping","history construction","command and result codecs"]}),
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
pub fn reference(checker: &Value, steps: usize) -> Result<Vec<Value>> {
    if checker["graph"] != graph() || !(1..=6).contains(&steps) {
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
    if digest(&bytes) != checker["executableSha256"]
        || digest(
            &input::read(&bin.join("program.theorem"), input::BYTE_LIMIT).map_err(|_| absent())?,
        ) != checker["theoremSha256"]
        || input::read(&bin.join("program.verdict"), input::BYTE_LIMIT).map_err(|_| absent())?
            != bytes
    {
        return Err(Problem(
            5,
            "REPLAY_TOOL_MISMATCH",
            "Rattle verdict or theorem differs".into(),
        ));
    }
    let dir = tempfile::tempdir().map_err(io)?;
    let out = Command::new(program)
        .args((1..=steps).map(|i| i.to_string()))
        .current_dir(dir.path())
        .env_clear()
        .stdin(Stdio::null())
        .output()
        .map_err(|_| absent())?;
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
        let [code, status, free, done, a, b, effect] = fields.as_slice() else {
            return Err(incomplete("Model record width"));
        };
        if code.parse::<usize>().ok() != Some(i + 1) {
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
        let total: u64 = completed
            .as_object()
            .unwrap()
            .values()
            .map(|n| n.as_str().unwrap().parse::<u64>().unwrap())
            .sum();
        if done.parse::<u64>().ok() != Some(total) {
            return Err(incomplete("Model credit projection differs"));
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
