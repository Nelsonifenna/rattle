mod codeql;
mod documentation;
mod impact;
mod inputs;
mod plan;
use std::{
    env, fs,
    io::{self, Write},
    path::Path,
    process::{Command, Stdio},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
fn run(cmd: &mut Command) -> Result<()> {
    let status = cmd.status()?;
    if !status.success() {
        return Err(format!("{cmd:?} returned {status}").into());
    }
    Ok(())
}
fn text(cmd: &mut Command) -> Result<String> {
    let output = cmd.stderr(Stdio::inherit()).output()?;
    if !output.status.success() {
        return Err(format!("{cmd:?} returned {}", output.status).into());
    }
    Ok(String::from_utf8(output.stdout)?)
}
fn git(args: &[&str]) -> Result<String> {
    text(Command::new("git").args(args))
}
fn rev(name: &str) -> Result<String> {
    Ok(git(&[
        "rev-parse",
        "--verify",
        "--end-of-options",
        &format!("{name}^{{commit}}"),
    ])?
    .trim()
    .to_owned())
}
fn paths(base: &str, head: &str) -> Result<Vec<String>> {
    Ok(git(&[
        "diff",
        "--name-only",
        "--no-renames",
        "--ignore-submodules=none",
        "-z",
        &rev(base)?,
        &rev(head)?,
        "--",
    ])?
    .split_terminator('\0')
    .map(String::from)
    .collect())
}
fn report(var: &str, msg: &str) -> Result<()> {
    if let Some(file) = env::var_os(var) {
        writeln!(
            fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(file)?,
            "{msg}"
        )?;
    } else {
        println!("{msg}")
    }
    Ok(())
}
fn bazel() -> Command {
    let mut cmd = Command::new(env::var_os("BAZEL").unwrap_or_else(|| "bazel".into()));
    if let Ok(root) = env::var("BAZEL_USER_ROOT") {
        cmd.arg(format!("--output_user_root={root}"));
    }
    cmd
}
fn package() -> Result<()> {
    run(bazel().current_dir("rattle").args([
        "test",
        "--jobs=2",
        "--define",
        "checked=off",
        "//tests/programs/cat:cat_test",
    ]))?;
    let dir = Path::new("rattle/build");
    fs::write(dir.join("REVISION"), rev("HEAD")? + "\n")?;
    let archive = "rattle-linux-x86_64.tar.gz";
    run(Command::new("tar")
        .current_dir(dir)
        .args(["-czf", archive, "rattle", "notices", "REVISION"]))?;
    fs::write(
        dir.join("SHA256SUMS"),
        text(Command::new("sha256sum").current_dir(dir).arg(archive))?,
    )?;
    Ok(())
}
fn main() -> Result<()> {
    if let Some(dir) = env::var_os("BUILD_WORKSPACE_DIRECTORY") {
        env::set_current_dir(dir)?;
    }
    let args: Vec<_> = env::args().skip(1).collect();
    let rest = args.get(1..).unwrap_or_default();
    match args.first().map(String::as_str) {
        Some("codeql") => codeql::select(rest),
        Some("affected") => plan::affected(rest),
        Some("verify") => plan::verify(),
        Some("compiler") if rest.len() == 1 => {
            println!("{}", !paths(&rest[0], "HEAD")?.iter().any(|p| inputs::native(p)));
            Ok(())
        }
        Some("tvm-inputs") => plan::tvm(io::stdin().lines().collect::<io::Result<_>>()?),
        Some("impact") if rest.len() == 4 => impact::compare(rest),
        Some("package") if rest.is_empty() => package(),
        Some("documentation") => documentation::validate(),
        Some("helpers") => {
            for dir in inputs::AUX {
                if Path::new(dir).is_dir() {
                    run(Command::new("python3").args(["-m", "compileall", "-q", "-x", "^antt/tools/agda2antt/", dir]))?;
                }
            }
            Ok(())
        }
        Some("release") => release(rest),
        _ => Err("expected codeql, affected, verify, compiler, documentation, helpers, tvm-inputs, impact, package or release".into()),
    }
}

// Release owns all approvals, version validation, attestations and publication.
fn release(args: &[String]) -> Result<()> {
    let mut cmd = Command::new("gh");
    cmd.args(["workflow", "run", "release.yml", "--ref", "main"]);
    match args {
        [] => {
            cmd.args(["-f", "channel=build"]);
        }
        [channel, version, tag]
            if matches!(channel.as_str(), "alpha" | "beta" | "stable")
                && !version.is_empty()
                && !tag.is_empty() =>
        {
            cmd.args([
                "-f",
                &format!("channel={channel}"),
                "-f",
                &format!("version={version}"),
                "-f",
                &format!("expected={tag}"),
            ]);
        }
        _ => return Err("release [CHANNEL VERSION EXPECTED_TAG]".into()),
    }
    run(&mut cmd)
}
