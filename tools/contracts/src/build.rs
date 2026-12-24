//! Offline guest builds. Only the selected project files enter the build namespace.
use crate::{
    Problem, Result, Target, adapters, binding, digest, incomplete, input, invalid, project::*,
    wasm,
};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::{
    env, fs,
    process::{Command, Stdio},
};

#[derive(clap::Args)]
pub struct Build {
    #[arg(long, default_value = ".")]
    project: PathBuf,
    /// Compare the prebuilt input with an independently supplied artifact
    #[arg(long)]
    rebuilt: Option<PathBuf>,
    /// Retain the exact built artifacts in a new directory
    #[arg(long)]
    out: Option<PathBuf>,
}
fn diff(left: &[u8], right: &[u8]) -> Value {
    let first = left
        .iter()
        .zip(right)
        .position(|(a, b)| a != b)
        .or_else(|| (left.len() != right.len()).then_some(left.len().min(right.len())));
    json!({"leftSha256":digest(left),"rightSha256":digest(right),"leftSize":left.len(),"rightSize":right.len(),
        "firstDifference":first,"identical":first.is_none()})
}
fn executable(root: &Path, name: &str, hash: &str) -> Result<PathBuf> {
    let p = root.join(name);
    if digest(&input::read(&p, 128 * 1024 * 1024)?) != hash {
        return Err(invalid(format!("Wrong tool identity: {name}")));
    }
    Ok(p)
}
fn sdk(work: &Path) -> Result<PathBuf> {
    let path = PathBuf::from(
        env::var_os("SDK_SOURCE")
            .ok_or_else(|| incomplete("Set SDK_SOURCE to the extracted AVM SDK 0.7.7"))?,
    )
    .canonicalize()
    .map_err(io)?;
    let checks = input::read(&path.join("SHA256SUMS"), 1024 * 1024)?;
    if digest(&checks) != "c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff" {
        return Err(invalid("Expected AVM SDK 0.7.7 checksums"));
    }
    for line in std::str::from_utf8(&checks).unwrap().lines() {
        let (hash, file) = line
            .split_once("  ")
            .ok_or_else(|| invalid("Invalid SDK entry"))?;
        if file.starts_with("crates/")
            || matches!(
                file,
                "Cargo.toml" | "Cargo.lock" | ".cargo/config.toml" | "LICENSE.md"
            )
        {
            let bytes = input::read(&input::confined(&path, Path::new(file))?, input::BYTE_LIMIT)?;
            if digest(&bytes) != hash {
                return Err(invalid(format!("SDK input differs: {file}")));
            }
            put(work, file, &bytes)?;
        }
    }
    executable(
        &path,
        "bin/avm-contract-build",
        "24438517359dda65336345f8acbed49d5f9ce65fa7bcab9a57b900ed9e080717",
    )
}
fn compile(root: &Path, lock: &Value, t: Target, actor: &str) -> Result<Files> {
    let home =
        PathBuf::from(env::var_os("HOME").ok_or_else(|| incomplete("Missing home directory"))?);
    let rust = home.join(".rustup/toolchains/1.99.1-x86_64-unknown-linux-gnu");
    executable(
        &rust,
        "bin/cargo",
        "a670e02cfa39ac2e53f77a2d911ca1fc9e2c479b0603ec956625be1daf24e3af",
    )?;
    executable(
        &rust,
        "bin/rustc",
        "b53b780f77f952062f8ca8a3b70aef2390b1e45ad91939be94afdc9543026853",
    )?;
    let work = tempfile::tempdir().map_err(io)?;
    let guest = work.path().join("contracts").join(actor);
    let prefix = format!("contracts/{actor}/");
    for (name, hash) in lock["files"]
        .as_object()
        .ok_or_else(|| invalid("Missing files"))?
    {
        if let Some(rel) = name.strip_prefix(&prefix) {
            let data = input::read(&input::confined(root, Path::new(name))?, input::BYTE_LIMIT)?;
            if digest(&data) != *hash {
                return Err(invalid("Source changed during staging"));
            }
            put(&guest, rel, &data)?;
        }
    }
    let log = tempfile::NamedTempFile::new().map_err(io)?;
    let mut cmd = Command::new("/usr/bin/timeout");
    cmd.env_clear()
        .args([
            "--kill-after=5",
            "600",
            "/usr/bin/prlimit",
            "--as=8589934592",
            "--cpu=600",
            "--fsize=536870912",
            "/usr/bin/bwrap",
            "--unshare-all",
            "--die-with-parent",
            "--new-session",
            "--proc",
            "/proc",
            "--dev",
            "/dev",
            "--tmpfs",
            "/tmp",
            "--setenv",
            "HOME",
            "/tmp",
            "--setenv",
            "CARGO_NET_OFFLINE",
            "true",
            "--setenv",
            "CARGO_HOME",
            "/tmp/cargo",
            "--setenv",
            "RUSTC",
            "/rust/bin/rustc",
            "--setenv",
            "CARGO",
            "/rust/bin/cargo",
            "--setenv",
            "PATH",
            "/rust/bin:/usr/bin:/bin",
            "--setenv",
            "CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER",
            "/usr/bin/gcc",
            "--setenv",
            "CARGO_BUILD_JOBS",
            "2",
            "--setenv",
            "SOURCE_DATE_EPOCH",
            "0",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::from(log.reopen().map_err(io)?))
        .stderr(Stdio::from(log.reopen().map_err(io)?));
    for dir in ["/usr", "/lib", "/lib64", "/bin"] {
        cmd.args(["--ro-bind", dir, dir]);
    }
    cmd.arg("--ro-bind").arg(&rust).arg("/rust");
    cmd.arg("--bind")
        .arg(work.path())
        .arg("/work")
        .arg("--chdir")
        .arg(format!("/work/contracts/{actor}"));
    match t {
        Target::Near => {
            for d in ["index", "cache"] {
                cmd.arg("--ro-bind")
                    .arg(home.join(".cargo/registry").join(d))
                    .arg(format!("/tmp/cargo/registry/{d}"));
            }
            cmd.args([
                "/rust/bin/cargo",
                "build",
                "--offline",
                "--locked",
                "--release",
                "--target",
                "wasm32-unknown-unknown",
            ]);
        }
        Target::Acki => {
            let tool = sdk(work.path())?;
            cmd.arg("--ro-bind").arg(tool).args([
                "/avm-contract-build",
                "/avm-contract-build",
                "build",
                "--manifest-path",
                "Cargo.toml",
            ]);
        }
    }
    let status = cmd.status().map_err(io)?;
    if !status.success() {
        let detail = input::read(log.path(), 2 * 1024 * 1024).unwrap_or_default();
        let tail = String::from_utf8_lossy(&detail[detail.len().saturating_sub(1000)..]);
        if status.code().is_none_or(|c| matches!(c, 124..=137)) || tail.contains("bwrap:") {
            return Err(Problem(5, "BUILD_WORKER", format!("{status}: {tail}")));
        }
        return Err(Problem(
            1,
            "BUILD_FAILED",
            format!("{actor} {status}: {tail}"),
        ));
    }
    let mut files = Files::new();
    let mut take = |rel: &str, name: &str| -> Result<()> {
        let path = input::confined(work.path(), &Path::new("contracts").join(actor).join(rel))?;
        files.insert(name.into(), input::read(&path, input::BYTE_LIMIT)?);
        Ok(())
    };
    match t {
        Target::Near => {
            let package = if actor == "worker" { "worker" } else { "near" };
            take(
                &format!("target/wasm32-unknown-unknown/release/wc_{package}_template.wasm"),
                "contract.wasm",
            )?;
        }
        Target::Acki => {
            for name in ["contract.wasm", "contract.acab", "contract.descriptor"] {
                take(&format!("target/avm/{name}"), name)?
            }
            take("target/avm-build-provenance.txt", "provenance.txt")?;
        }
    }
    Ok(files)
}
pub fn guests(project: &Path, out: &Path) -> Result<Value> {
    run(Build {
        project: project.into(),
        rebuilt: None,
        out: Some(out.into()),
    })
}

pub fn run(args: Build) -> Result<Value> {
    let root = &args.project;
    let m = load(root)?;
    let t = target(&m)?;
    let lock = verify(root)?;
    let mut report = json!({"operation":"build","target":id(t),"runtimeAdmission":"not-run","sourceBinding":"missing","actors":[]});
    if let Some(expected) = m["wasmSha256"].as_str() {
        let raw = input::read(
            &input::confined(root, Path::new("artifacts/contract.wasm"))?,
            input::BYTE_LIMIT,
        )?;
        if digest(&raw) != expected {
            return Err(invalid("Attached binary changed"));
        }
        if let Some(triple) = m["actors"][0].get("triple") {
            if t != Target::Acki {
                return Err(invalid("Unexpected AVM companions"));
            }
            report["triple"] = binding::attached(root, &raw, triple)?;
        }
        report["mode"] = json!("prebuilt");
        report["inventory"] = json!(wasm::inventory(&raw)?);
        if let Some(path) = args.rebuilt {
            let d = diff(&raw, &input::read(&path, input::BYTE_LIMIT)?);
            if d["identical"] == false {
                report["sourceBinding"] = json!("different")
            }
            report["comparison"] = d;
        }
        return Ok(report);
    }
    if args.rebuilt.is_some() {
        return Err(invalid("Use --rebuilt with an attached artifact"));
    }
    if m["actors"] != crate::project::manifest(t)["actors"] {
        return Err(invalid("Unknown actor build recipe"));
    }
    require_helpers(t, &lock, true)?;
    let out = match args.out {
        Some(dir) => dir,
        None => crate::compare::bundle_dir(root)?,
    };
    fs::create_dir(&out).map_err(io)?;
    let mut identical = true;
    for actor in m["actors"].as_array().unwrap() {
        let name = actor["id"].as_str().unwrap();
        let first = compile(root, &lock, t, name)?;
        let second = compile(root, &lock, t, name)?;
        let bytes = &first["contract.wasm"];
        let inv = wasm::inventory(bytes)?;
        let mut comparisons = json!({});
        for (file, data) in &first {
            put(&out, &format!("{name}/{file}"), data)?;
            put(&out, &format!("rebuild/{name}/{file}"), &second[file])?;
            if file != "provenance.txt" {
                let d = diff(data, &second[file]);
                identical &= d["identical"] == true;
                comparisons[file] = d;
            }
        }
        let profile = match t {
            Target::Near => adapters::near::inspect(&inv),
            Target::Acki => adapters::acki::inspect(&inv, bytes),
        };
        let triple = if t == Target::Acki {
            binding::avm(
                bytes,
                &first["contract.acab"],
                &first["contract.descriptor"],
            )?
        } else {
            Value::Null
        };
        if !profile.conflicts.is_empty() {
            report["exit"] = json!(2)
        }
        report["actors"]
            .as_array_mut()
            .unwrap()
            .push(json!({"actor":name,"profile":profile,"comparison":comparisons,"triple":triple}));
    }
    if verify(root)? != lock {
        return Err(invalid("Inputs changed during build"));
    }
    report["mode"] = json!("isolated-rebuild");
    report["limits"] =
        json!({"wallSeconds":600,"memoryBytes":"8589934592","cpuSeconds":600,"network":false});
    report["sourceBinding"] = json!(if identical {
        "exact-bytes"
    } else {
        "different"
    });
    report["out"] = json!(out);
    put(&out, "build.json", &json_bytes(&report))?;
    Ok(report)
}

#[test]
fn first_difference_includes_metadata_and_length() {
    assert_eq!(diff(b"wasm1", b"wasm2")["firstDifference"], 4);
    assert_eq!(diff(b"wasm", b"wasm2")["firstDifference"], 4);
    assert_eq!(diff(b"wasm", b"wasm")["identical"], true);
}
