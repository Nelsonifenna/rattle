//! Run operator-selected tools in an isolated namespace. Project paths are data.
//! Only the raw host cuts and public execution inputs cross the worker boundary.
use crate::{
    Problem, Result, Target, build, digest, incomplete, input, invalid, native, project::*, wire,
};
use serde_json::{Value, json};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

const NEAR: &str = "634bc8c5e14a53c2a622c787975201b1505ec07712b8159f38e97ede3607e114";
const STAND: &str = "a3126b07e93e26255af58af7f9abcaccfe8d13f882c5dcf76671abb8d7ab0e05";
const AVM_SCRIPT: &[u8] = include_bytes!("../adapters/acki/run.sh");
const RUNNER: &[u8] = include_bytes!("../adapters/near/tests/sandbox.rs");
const SUPPORT: &[u8] = include_bytes!("../adapters/near/tests/support/mod.rs");

fn variable(name: &str) -> Result<PathBuf> {
    let p = PathBuf::from(env::var_os(name).ok_or_else(|| incomplete(format!("Set {name}")))?);
    if !p.is_absolute() {
        return Err(invalid(format!("Expected an absolute path for {name}")));
    }
    p.canonicalize().map_err(io)
}
fn pin(path: &Path, hash: &str) -> Result<()> {
    if digest(&input::read(path, 256 * 1024 * 1024)?) != hash {
        return Err(Problem(5, "HOST_TOOL_MISMATCH", path.display().to_string()));
    }
    Ok(())
}
fn near_runner() -> Result<(PathBuf, String)> {
    let path = variable("WC_NEAR_RUNNER")?;
    let hash = env::var("WC_NEAR_RUNNER_SHA256")
        .map_err(|_| incomplete("Set WC_NEAR_RUNNER_SHA256 from the trusted runner build"))?;
    pin(&path, &hash)?;
    Ok((path, hash))
}
// nearcore reserves a 125 GiB virtual Wasmtime pool. Bound writable data separately.
fn limits() -> Value {
    json!({"cpuSeconds":300,"wallSeconds":300,"fileBytes":536870912,"addressSpaceBytes":549755813888u64,"dataBytes":8589934592u64,
        "maxEvidenceBytes":67108864,"externalNetwork":false,"hostOrders":1,"modelOrders":15})
}
fn config(t: Target, bounds: &Value, runner: &Value) -> Value {
    let mut v = json!({"sdk":if t==Target::Near{"5.33.0"}else{"0.7.7"},"hostSha256":if t==Target::Near{NEAR}else{STAND},
        "network":false,"rust":"1.99.1","seed":"0","unit":"application-credit","bounds":bounds,"execution":limits()});
    v["collector"] = if t == Target::Near {
        json!({"runnerSha256":runner,"source":digest(RUNNER),"support":digest(SUPPORT),
            "cargoLock":digest(include_bytes!("../adapters/near/Cargo.lock")),"protocol":86,"host":"near-sandbox-2.13.0"})
    } else {
        json!({"scriptSha256":digest(AVM_SCRIPT),"host":"avm-local-stand","profile":2,
            "sdkChecksums":"c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff"})
    };
    v
}
pub fn profile(t: Target, bounds: &Value, approved: bool) -> Result<Value> {
    let runner = if approved && t == Target::Near {
        json!(near_runner()?.1)
    } else {
        Value::Null
    };
    Ok(config(t, bounds, &runner))
}

pub(crate) enum Isolation {
    Contract,
    History,
}

pub(crate) fn isolated(
    work: &Path,
    build: &Path,
    log: &tempfile::NamedTempFile,
    profile: Isolation,
) -> Result<Command> {
    let (wall, memory, data, cpu, file) = match profile {
        Isolation::Contract => (
            "300",
            "--as=549755813888",
            "--data=8589934592",
            "--cpu=300",
            "--fsize=536870912",
        ),
        Isolation::History => (
            "150",
            "--as=2147483648",
            "--data=2147483648",
            "--cpu=90",
            "--fsize=16777216",
        ),
    };
    let mut cmd = Command::new("/usr/bin/timeout");
    let stream = log.reopen().map_err(io)?;
    cmd.env_clear()
        .args([
            "--kill-after=5",
            wall,
            "/usr/bin/prlimit",
            memory,
            data,
            cpu,
            file,
            "/usr/bin/bwrap",
            "--unshare-all",
            "--new-session",
            "--die-with-parent",
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--tmpfs",
            "/tmp",
            "--setenv",
            "PATH",
            "/usr/bin:/bin",
            "--setenv",
            "HOME",
            "/tmp",
            "--setenv",
            "TMPDIR",
            "/tmp",
            "--setenv",
            "CARGO_NET_OFFLINE",
            "true",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::from(stream.try_clone().map_err(io)?))
        .stderr(Stdio::from(stream));
    for d in ["/usr", "/lib", "/lib64", "/bin"] {
        cmd.args(["--ro-bind", d, d]);
    }
    cmd.arg("--ro-bind")
        .arg(build)
        .arg("/build")
        .arg("--bind")
        .arg(work)
        .args(["/work", "--chdir", "/work"]);
    Ok(cmd)
}
fn worker(t: Target, root: &Path, build: &Path, runtime: &Value) -> Result<PathBuf> {
    let out = root.join("out");
    let log = tempfile::NamedTempFile::new().map_err(io)?;
    let mut cmd = isolated(root, build, &log, Isolation::Contract)?;
    let mut tools = vec![];
    match t {
        Target::Near => {
            let (runner, hash) = near_runner()?;
            if runtime["collector"]["runnerSha256"] != hash {
                return Err(invalid("Runner differs from lock"));
            }
            let sandbox = variable("NEAR_SANDBOX_BIN_PATH")?;
            pin(&sandbox, NEAR)?;
            fs::create_dir(&out).map_err(io)?;
            for actor in ["vault", "worker"] {
                let file = build.join(actor).join("contract.wasm");
                put(
                    &out,
                    &format!("wasm/{actor}.wasm"),
                    &input::read(&file, input::BYTE_LIMIT)?,
                )?;
            }
            cmd.arg("--ro-bind")
                .arg(&runner)
                .arg("/runner")
                .arg("--ro-bind")
                .arg(&sandbox)
                .arg("/near-sandbox")
                .arg("--ro-bind")
                .arg(out.join("wasm"))
                .arg("/wasm")
                .args([
                    "--setenv",
                    "NEAR_SANDBOX_BIN_PATH",
                    "/near-sandbox",
                    "--setenv",
                    "WC_NEAR_OUT",
                    "/work/out",
                    "--setenv",
                    "WC_NEAR_WASM",
                    "/wasm",
                    "/runner",
                    "--exact",
                    "interleaved",
                    "--nocapture",
                ]);
            tools.push((sandbox, NEAR.into()));
            tools.push((runner, hash));
        }
        Target::Acki => {
            let sdk = variable("SDK_SOURCE")?;
            let stand = sdk.join("bin/avm-local-stand");
            pin(&stand, STAND)?;
            put(root, "run.sh", AVM_SCRIPT)?;
            cmd.arg("--ro-bind").arg(&sdk).args([
                "/sdk",
                "--setenv",
                "SDK_SOURCE",
                "/sdk",
                "/bin/bash",
                "/work/run.sh",
                "/build",
                "/work/out",
            ]);
            tools.push((stand, STAND.to_string()));
        }
    }
    finish(&mut cmd, &log, tools)?;
    Ok(out)
}

fn finish(
    cmd: &mut Command,
    log: &tempfile::NamedTempFile,
    tools: Vec<(PathBuf, String)>,
) -> Result<()> {
    let status = cmd.status().map_err(io)?;
    if !status.success() {
        let log = input::read(log.path(), 4 * 1024 * 1024).unwrap_or_default();
        let tail = String::from_utf8_lossy(&log[log.len().saturating_sub(1000)..]);
        let failed = status.code().is_none_or(|n| matches!(n, 124..=137))
            || tail.contains("bwrap:")
            || tail.contains("Cannot allocate memory");
        return Err(Problem(
            if failed { 5 } else { 1 },
            "HOST_WORKER",
            format!("{status}: {tail}"),
        ));
    }
    for (p, h) in tools {
        pin(&p, &h)?;
    }
    Ok(())
}

pub fn fork_view(data: &Value, wasm: &[u8]) -> Result<Value> {
    let tmp = tempfile::tempdir().map_err(io)?;
    let dir = tmp.path().join("input");
    let work = tmp.path().join("work");
    fs::create_dir(&work).map_err(io)?;
    let bytes = json_bytes(data);
    if bytes.len() as u64 > input::BYTE_LIMIT {
        return Err(incomplete("Fork input exceeds the worker limit"));
    }
    put(&dir, "input.json", &bytes)?;
    put(&dir, "code.wasm", wasm)?;
    let runner = variable("WC_FORK_RUNNER")?;
    let hash =
        env::var("WC_FORK_RUNNER_SHA256").map_err(|_| incomplete("Pin WC_FORK_RUNNER_SHA256"))?;
    let sandbox = variable("NEAR_SANDBOX_BIN_PATH")?;
    pin(&sandbox, NEAR)?;
    pin(&runner, &hash)?;
    let log = tempfile::NamedTempFile::new().map_err(io)?;
    let mut cmd = isolated(&work, &dir, &log, Isolation::Contract)?;
    cmd.arg("--ro-bind")
        .arg(&runner)
        .arg("/runner")
        .arg("--ro-bind")
        .arg(&sandbox)
        .arg("/near-sandbox")
        .args([
            "--setenv",
            "NEAR_SANDBOX_BIN_PATH",
            "/near-sandbox",
            "/runner",
            "--exact",
            "read_receiver",
            "--nocapture",
        ]);
    finish(
        &mut cmd,
        &log,
        vec![(sandbox, NEAR.into()), (runner, hash.clone())],
    )?;
    let observed = wire::read(&input::confined(&work, Path::new("observed.json"))?)?;
    if observed["receiver"] != data["receiver"]
        || observed["method"] != data["method"]
        || observed["keys"] != data["rows"].as_array().unwrap().len()
        || observed["stateUnchanged"] != true
        || observed["wasmSha256"] != digest(wasm)
        || !observed["resultBase64"].is_string()
    {
        return Err(incomplete(
            "Fork execution differs from the imported receiver",
        ));
    }
    let mut budget = limits();
    budget["hostOrders"] = json!(0);
    budget["modelOrders"] = json!(0);
    budget["viewCalls"] = json!(1);
    Ok(
        json!({"observed":observed,"hostSha256":NEAR,"runnerSha256":hash,"inputSha256":digest(&bytes),
        "collectorSha256":digest(include_bytes!("../adapters/near/tests/fork.rs")),"limits":budget}),
    )
}

fn artifact(t: Target, actor: &str, ext: &str) -> String {
    match t {
        Target::Near => format!("native/wasm/{actor}.wasm"),
        Target::Acki => format!("native/{actor}/contract.{ext}"),
    }
}

pub fn execute(project: &Path, lock: &Value, files: &mut Files) -> Result<()> {
    let m = load(project)?;
    let t = target(&m)?;
    let runtime = &lock["inputs"]["runtime.json"];
    if lock["inputs"][SCOPE] != scope(t, true)
        || lock["inputs"][INTERFACE] != interface(t, false)
        || runtime != &profile(t, &m["bounds"], true)?
        || m["bounds"] != manifest(t)["bounds"]
    {
        return Err(Problem(
            5,
            "UNAPPROVED_SCOPE",
            "Review the local reference scope and pins".into(),
        ));
    }
    let tmp = tempfile::tempdir().map_err(io)?;
    let dir = tmp.path().join("build");
    let mut built = build::guests(project, &dir)?;
    if built["sourceBinding"] != "exact-bytes" || !built["exit"].is_null() {
        return Err(incomplete(
            "Guest builds disagree or have profile conflicts",
        ));
    }
    let work = tmp.path().join("work");
    fs::create_dir(&work).map_err(io)?;
    require_helpers(t, lock, true)?;
    let out = worker(t, &work, &dir, runtime)?;
    native::collect(&out, &id(t), files)?;
    if verify(project)? != *lock {
        return Err(invalid("Project changed during execution"));
    }
    built.as_object_mut().unwrap().remove("out");
    files.insert("host/build.json".into(), json_bytes(&built));
    files.insert("host/run.json".into(),json_bytes(&json!({"schema":"wc/execution/1","runtime":runtime,
        "lockSha256":digest(&files["lock.json"]),"limits":limits(),"status":"completed","actorRoles":["vault","P","Q"]})));
    Ok(())
}

/// Replay binds the raw guest artifacts to the original build and host record.
/// No tools, paths or environment variables are taken from the archive.
pub fn validate(files: &Files, lock: &Value) -> Result<()> {
    let get = |name: &str| {
        files
            .get(name)
            .ok_or_else(|| incomplete(format!("Missing {name}")))
    };
    let m = wire::parse(get("manifest.json")?)?;
    let t = target(&m)?;
    require_helpers(t, lock, false)?;
    let mut baseline = manifest(t);
    baseline["model"] = json!("reservation-v1");
    let run = wire::parse(get("host/run.json")?)?;
    let built = wire::parse(get("host/build.json")?)?;
    let runtime = &lock["inputs"]["runtime.json"];
    let runner = &runtime["collector"]["runnerSha256"];
    if m != baseline
        || lock["inputs"][SCOPE] != scope(t, true)
        || lock["inputs"][INTERFACE] != interface(t, false)
        || *runtime != config(t, &m["bounds"], runner)
        || (t == Target::Near
            && runner
                .as_str()
                .and_then(|v| hex::decode(v).ok())
                .is_none_or(|b| b.len() != 32))
        || run
            != json!({"schema":"wc/execution/1","runtime":runtime,"lockSha256":digest(get("lock.json")?),
            "limits":limits(),"status":"completed","actorRoles":["vault","P","Q"]})
        || built["target"] != id(t)
        || built["mode"] != "isolated-rebuild"
        || built["sourceBinding"] != "exact-bytes"
        || built["actors"].as_array().is_none_or(|a| a.len() != 2)
    {
        return Err(incomplete("Host execution differs from the reviewed scope"));
    }
    for (i, name) in ["vault", "worker"].iter().enumerate() {
        let a = &built["actors"][i];
        if a["actor"] != *name || a["profile"]["conflicts"] != json!([]) {
            return Err(incomplete("Missing host profile or conflicting guest"));
        }
        let outputs: &[&str] = if t == Target::Near {
            &["wasm"]
        } else {
            &["wasm", "acab", "descriptor"]
        };
        for ext in outputs {
            let bytes = get(&artifact(t, name, ext))?;
            let hash = digest(bytes);
            let d = &a["comparison"][format!("contract.{ext}")];
            if d["leftSha256"] != hash
                || d["rightSha256"] != hash
                || d["identical"] != true
                || d["leftSize"] != bytes.len()
                || d["rightSize"] != bytes.len()
                || !d["firstDifference"].is_null()
            {
                return Err(incomplete(format!(
                    "Executed {name}.{ext} differs from rebuild"
                )));
            }
        }
        if t == Target::Acki
            && a["triple"]
                != crate::binding::avm(
                    get(&artifact(t, name, "wasm"))?,
                    get(&artifact(t, name, "acab"))?,
                    get(&artifact(t, name, "descriptor"))?,
                )?
        {
            return Err(incomplete("AVM registry triple differs from build"));
        }
    }
    Ok(())
}
