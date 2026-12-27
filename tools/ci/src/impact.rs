use super::*;
use std::collections::{BTreeMap, BTreeSet};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

const COMPILER: &str = "//compiler/cli/rattle:rattle";
const CAT: &str = "//tests/programs/cat:cat_test";
const BAZEL: &str = "https://releases.bazel.build/9.3.1/release/bazel-9.3.1-linux-x86_64";
const DIFF: &str =
    "https://github.com/Tinder/bazel-diff/releases/download/v87.0.0/bazel-diff-rust-linux-amd64";

fn verify(path: &Path, sha: &str) -> Result<()> {
    if text(Command::new("sha256sum").arg(path))?
        .split_whitespace()
        .next()
        != Some(sha)
    {
        return Err(format!("wrong checksum for {}", path.display()).into());
    }
    Ok(())
}
fn tool(dir: &Path, name: &str, url: &str, sha: &str) -> Result<PathBuf> {
    let file = dir.join(name);
    if !file.exists() {
        run(Command::new("curl")
            .args(["-fsSL", "--retry", "3", url, "-o"])
            .arg(&file))?
    }
    verify(&file, sha)?;
    fs::set_permissions(&file, fs::Permissions::from_mode(0o755))?;
    Ok(file)
}
type Hashes = BTreeMap<String, bool>;
type Labels = BTreeSet<String>;
fn hashes(file: &Path) -> Result<Hashes> {
    // jq streams just the label and type to avoid a second copy of both hash maps.
    let raw = text(
        Command::new("jq")
            .args([
                "-r",
                r#".hashes | to_entries[] | [.key, (.value | startswith("SourceFile#"))] | @tsv"#,
            ])
            .arg(file),
    )?;
    raw.lines()
        .map(|line| {
            let (name, src) = line.split_once('\t').ok_or("invalid target")?;
            Ok((name.to_owned(), src.parse()?))
        })
        .collect()
}
fn labels(file: &Path) -> Result<Labels> {
    Ok(fs::read_to_string(file)?
        .lines()
        .map(String::from)
        .collect())
}
#[derive(Debug)]
struct Selection {
    tests: Labels,
    compiler: bool,
    isolated: bool,
}
fn select(
    before: &Hashes,
    after: &Hashes,
    changed: &Labels,
    tests: &Labels,
    paths: &[String],
) -> Result<Selection> {
    if [COMPILER, CAT]
        .iter()
        .any(|k| !before.contains_key(*k) || !after.contains_key(*k))
        || tests.is_empty()
        || tests.iter().any(|k| !after.contains_key(k))
    {
        return Err("incomplete Rattle graph".into());
    }
    let tests: Labels = changed.intersection(tests).cloned().collect();
    let compiler = changed.contains(COMPILER) || changed.contains("//:bootstrapped");
    let sources: Labels = changed
        .iter()
        .filter(|s| before.get(*s) == Some(&true) && after.get(*s) == Some(&true))
        .filter_map(|s| s.strip_prefix("//"))
        .map(|s| format!("rattle/{}", s.replacen(':', "/", 1)))
        .collect();
    let isolated = !tests.is_empty()
        && !compiler
        && !changed.contains(CAT)
        && !paths.is_empty()
        && paths
            .iter()
            .all(|p| inputs::fixture(p) && sources.contains(p))
        && changed.iter().all(|l| l.starts_with("//tests/programs/"));
    Ok(Selection {
        tests,
        compiler,
        isolated,
    })
}

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
pub fn compare(args: &[String]) -> Result<()> {
    let base = rev(&args[0])?;
    let head = rev(&args[1])?;
    let compiler = fs::canonicalize(&args[2])?;
    verify(
        &compiler,
        "f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0",
    )?;
    fs::create_dir(&args[3])?;
    let out = fs::canonicalize(&args[3])?;
    let tmp = Scratch(PathBuf::from(
        text(Command::new("mktemp").args(["-d", "-t", "rattle-ci.XXXXXXXX"]))?.trim(),
    ));
    let tools = env::var_os("BAZEL_TOOLS")
        .map(PathBuf::from)
        .unwrap_or_else(|| tmp.0.clone())
        .canonicalize()?;
    let bazel = tool(
        &tools,
        "bazel",
        BAZEL,
        "7f775b54bbec487efaf0f49ccda1d2ed02cd34f582edfdd6aeeec76e39ef585c",
    )?;
    let diff = tool(
        &tools,
        "bazel-diff",
        DIFF,
        "9c99f09a83d5afcfeac816e0c0ff5d4ddaee207a878ee9a0916d2a113a0a850a",
    )?;
    let tree = tmp.0.join("tree");
    let workspace = tree.join("rattle");
    let mut startup = vec![
        "--host_jvm_args=-Xmx4g".to_owned(),
        "--max_idle_secs=60".into(),
    ];
    if let Ok(root) = env::var("BAZEL_USER_ROOT") {
        startup.push(format!("--output_user_root={root}"))
    }
    let command = |mode: &str| {
        let mut c = Command::new(&diff);
        c.arg(mode)
            .arg("-w")
            .arg(&workspace)
            .arg("-b")
            .arg(&bazel)
            .arg(format!("--bazelStartupOptions={}", startup.join(" ")));
        c
    };
    let archive = tmp.0.join("source.tar");
    for (rev, name) in [(&base, "base.json"), (&head, "head.json")] {
        if tree.exists() {
            fs::remove_dir_all(&tree)?
        }
        fs::create_dir(&tree)?;
        run(Command::new("git")
            .arg("archive")
            .arg("-o")
            .arg(&archive)
            .args([rev.as_str(), "rattle", "antt", "x86-model"]))?;
        run(Command::new("tar")
            .arg("-xf")
            .arg(&archive)
            .arg("-C")
            .arg(&tree))?;
        fs::remove_file(&archive)?;
        if fs::read_to_string(workspace.join(".bazelversion"))?.trim() != "9.3.1" {
            return Err("unexpected Bazel version".into());
        }
        fs::create_dir(workspace.join("build"))?;
        fs::copy(&compiler, workspace.join("build/rattle"))?;
        run(command("generate-hashes")
            .args([
                "--includeTargetType",
                "--fineGrainedHashExternalRepos=@antt_src,@x86_model,@call_table",
            ])
            .arg(out.join(name)))?;
    }
    run(command("get-impacted-targets")
        .arg("--startingHashes")
        .arg(out.join("base.json"))
        .arg("--finalHashes")
        .arg(out.join("head.json"))
        .arg("--output")
        .arg(out.join("targets.txt")))?;
    run(Command::new(&bazel)
        .current_dir(&workspace)
        .args(&startup)
        .args(["query", "tests(//...)", "--output=label"])
        .stdout(fs::File::create(out.join("all-tests.txt"))?))?;
    let changed = labels(&out.join("targets.txt"))?;
    let all = labels(&out.join("all-tests.txt"))?;
    let after = hashes(&out.join("head.json"))?;
    let selected = select(
        &hashes(&out.join("base.json"))?,
        &after,
        &changed,
        &all,
        &paths(&base, &head)?,
    )?;
    let Selection {
        tests,
        compiler,
        isolated,
    } = selected;
    let mut list = fs::File::create(out.join("tests.txt"))?;
    for test in &tests {
        writeln!(list, "{test}")?;
    }
    let result = format!(
        r#"{{"graph":{},"impacted":{},"total_tests":{},"impacted_tests":{},"compiler":{compiler},"isolated":{isolated}}}"#,
        after.len(),
        changed.len(),
        all.len(),
        tests.len()
    );
    fs::write(out.join("result.json"), &result)?;
    report("GITHUB_STEP_SUMMARY", &result)?;
    if env::var("RUN_BAZEL_TESTS").as_deref() == Ok("1") {
        if !compiler && !tests.is_empty() {
            let mut cmd = Command::new(bazel);
            cmd.current_dir(workspace).args(startup).args([
                "test",
                "--jobs=2",
                "--define",
                "checked=off",
            ]);
            if let Ok(cache) = env::var("BAZEL_DISK_CACHE") {
                cmd.arg(format!("--disk_cache={cache}"));
            }
            run(cmd.arg(format!(
                "--target_pattern_file={}",
                out.join("tests.txt").display()
            )))?;
            report("GITHUB_OUTPUT", "executed=true")?;
        }
        report("GITHUB_OUTPUT", &format!("isolated={isolated}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const SOURCE: &str = "//tests/programs/hello:output";
    const TEST: &str = "//tests/programs/hello:hello_test";
    fn graph() -> Hashes {
        [COMPILER, CAT, SOURCE, TEST]
            .into_iter()
            .map(|k| (k.into(), k == SOURCE))
            .collect()
    }
    fn labels(items: &[&str]) -> Labels {
        items.iter().map(|s| s.to_string()).collect()
    }
    fn check(extra: &[&str], other: &[&str]) -> Selection {
        let mut changed = labels(&[SOURCE, TEST]);
        changed.extend(labels(extra));
        let mut files = vec!["rattle/tests/programs/hello/output".to_owned()];
        files.extend(other.iter().map(|s| s.to_string()));
        select(&graph(), &graph(), &changed, &labels(&[CAT, TEST]), &files).unwrap()
    }
    #[test]
    fn fixture_only() {
        let r = check(&[], &[]);
        assert!(r.isolated);
        assert_eq!(r.tests, labels(&[TEST]));
    }
    #[test]
    fn broader_changes_keep_models() {
        for extra in [CAT, COMPILER, "//:bootstrapped", "//library:core"] {
            assert!(!check(&[extra], &[]).isolated)
        }
        for path in [
            "README.md",
            "rattle/tests/programs/hello/BUILD",
            "rattle/tests/programs/cat/output",
            "rattle/tests/programs/hello/extra.rt",
        ] {
            assert!(!check(&[], &[path]).isolated)
        }
        assert!(check(&[COMPILER], &[]).compiler);
    }
    #[test]
    fn missing_and_added_sources() {
        let files = ["rattle/tests/programs/hello/output".into()];
        let mut base = graph();
        base.remove(SOURCE);
        let tests = labels(&[TEST]);
        for changed in [labels(&[TEST, SOURCE]), labels(&[])] {
            assert!(
                !select(&base, &graph(), &changed, &tests, &files)
                    .unwrap()
                    .isolated
            );
        }
        for k in [COMPILER, CAT, TEST] {
            let mut after = graph();
            after.remove(k);
            assert!(select(&graph(), &after, &tests, &tests, &files).is_err());
        }
    }
}
