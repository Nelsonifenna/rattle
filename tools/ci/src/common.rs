pub(crate) use std::{
    env, fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

pub(crate) type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
pub(crate) fn run(cmd: &mut Command) -> Result<()> {
    let status = cmd.status()?;
    if !status.success() {
        return Err(format!("{cmd:?} returned {status}").into());
    }
    Ok(())
}
pub(crate) fn text(cmd: &mut Command) -> Result<String> {
    let output = cmd.stderr(Stdio::inherit()).output()?;
    if !output.status.success() {
        return Err(format!("{cmd:?} returned {}", output.status).into());
    }
    Ok(String::from_utf8(output.stdout)?)
}
pub(crate) fn git(args: &[&str]) -> Result<String> {
    text(Command::new("git").args(args))
}
pub(crate) fn rev(name: &str) -> Result<String> {
    resolve(name, "commit")
}
fn resolve(name: &str, kind: &str) -> Result<String> {
    Ok(git(&[
        "rev-parse",
        "--verify",
        "--end-of-options",
        &format!("{name}^{{{kind}}}"),
    ])?
    .trim()
    .to_owned())
}
pub(crate) fn paths(base: &str, head: &str) -> Result<Vec<String>> {
    diff_paths(&rev(base)?, &rev(head)?)
}
fn diff_paths(base: &str, head: &str) -> Result<Vec<String>> {
    Ok(git(&[
        "diff",
        "--name-only",
        "--no-renames",
        "--ignore-submodules=none",
        "-z",
        base,
        head,
        "--",
    ])?
    .split_terminator('\0')
    .map(String::from)
    .collect())
}
pub(crate) fn report(var: &str, msg: &str) -> Result<()> {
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
pub(crate) fn bazel() -> Command {
    let mut cmd = Command::new(env::var_os("BAZEL").unwrap_or_else(|| "bazel".into()));
    if let Ok(root) = env::var("BAZEL_USER_ROOT") {
        cmd.arg(format!("--output_user_root={root}"));
    }
    cmd
}
pub(crate) fn native_smoke() -> Result<()> {
    run(bazel().current_dir("rattle").args([
        "test",
        "--jobs=2",
        "--define",
        "checked=off",
        "//tests/programs/cat:cat_test",
    ]))
}
pub(crate) fn archive() -> Result<()> {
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

// Tolk and Bazel use the same release compiler. Its inputs are independent of
// the base revision against which bazel-diff computes the affected targets.
pub(crate) const COMPILER_REFERENCE: &str = "669308c93895f194ade562d7de490e4549706eea";

pub(crate) fn compiler_matches(base: &str, head: &str) -> Result<bool> {
    let files = diff_paths(&resolve(base, "tree")?, &resolve(head, "tree")?)?;
    Ok(!files.iter().any(|path| super::inputs::compiler(path)))
}
