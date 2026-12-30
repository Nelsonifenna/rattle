use super::*;
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Seek, SeekFrom};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

const COMPILER: &str = "//compiler/cli/rattle:rattle";
const CAT: &str = "//tests/programs/cat:cat_test";
const BAZEL: &str = "https://releases.bazel.build/9.3.1/release/bazel-9.3.1-linux-x86_64";
const DIFF: &str =
    "https://github.com/Tinder/bazel-diff/releases/download/v87.0.0/bazel-diff-rust-linux-amd64";
const BEP_JQ: &str = r#"
def canonical:
  if type == "object" then
    to_entries | map(.value |= canonical) | sort_by(.key) | from_entries
  elif type == "array" then map(canonical)
  else . end;
def key: canonical | tojson;
def config_id:
  if (.configuration.id | type) == "string" and (.configuration.id | length) > 0
  then .configuration.id
  else error("missing configuration id") end;

($expected | split("\n") | map(select(length > 0))) as $wanted_list
| if ($wanted_list | length) == 0 or ($wanted_list | length) != ($wanted_list | unique | length)
  then error("invalid expected test labels") else . end
| ($wanted_list | map({(.): true}) | add) as $wanted
| ({"started": {}} | key) as $root
| reduce inputs as $event
    ({ids: {}, announced: {}, roots: 0, finishes: 0, targets: {}, target_labels: {}, expected_summaries: {},
      summaries: {}, bad_summary: false, last: false};
      if .last then error("event after the end of the BEP stream")
      elif ($event | type) != "object" or ($event.id | type) != "object" or ($event.id | keys | length) != 1
      then error("malformed BEP event id")
      elif ($event | has("children")) and ($event.children | type) != "array"
      then error("malformed BEP children")
      elif ($event.id | has("targetCompleted")) and $event.completed.success != true
      then error("unsuccessful target or aspect")
      else
        ($event.id | key) as $event_key
        | if (.ids | has($event_key)) then error("duplicate BEP event id") else . end
        | .last = ($event.lastMessage == true)
        | .ids[$event_key] = true
        | reduce ($event.children // [])[] as $child (.;
            if ($child | type) != "object" or ($child | keys | length) != 1
            then error("malformed BEP child id")
            else .announced[($child | key)] = true end)
        | if $event.id | has("started") then
            if $event.started.command != "test" then error("wrong Bazel command") else .roots += 1 end
          else . end
        | if $event.id | has("buildFinished") then
            if $event.finished.exitCode.name != "SUCCESS"
            then error("BEP did not finish successfully")
            else .finishes += 1 end
          else . end
        | if ($event.id | has("targetCompleted"))
             and ($event.id.targetCompleted.label as $label | $wanted | has($label))
             and (($event.id.targetCompleted.aspect // "") == "")
          then
            ($event.id.targetCompleted.label) as $label
            | ($event.id.targetCompleted | config_id) as $config
            | ([$label, $config] | tojson) as $target_key
            | if (.targets | has($target_key)) then error("duplicate test target configuration") else . end
            | .targets[$target_key] = true
            | .target_labels[$label] = true
            | ([$event.children[]? | select(has("testSummary")) | .testSummary]) as $test_children
            | if ($test_children | length) != 1 then error("test target did not announce one summary") else . end
            | $test_children[0] as $summary_id
            | if $summary_id.label != $label or ($summary_id | config_id) != $config
              then error("test summary configuration differs from announced target") else . end
            | ($summary_id | key) as $summary_key
            | if (.expected_summaries | has($summary_key)) then error("duplicate expected test summary") else . end
            | .expected_summaries[$summary_key] = true
          else . end
        | if ($event.id | has("testSummary")) then
            ($event.id.testSummary | key) as $summary_key
            | .summaries[$summary_key] = true
            | if $event.testSummary.overallStatus != "PASSED" then .bad_summary = true else . end
          else . end
      end)
| if .roots != 1 then error("missing or duplicate BEP root") else . end
| if .last != true then error("missing final BEP marker") else . end
| if .finishes != 1 then error("missing or duplicate BEP finish") else . end
| if (($wanted | keys) - (.target_labels | keys)) | length != 0
  then error("missing expected test target configuration") else . end
| . as $state
| if ([$state.announced | keys[] | . as $key | select(($state.ids | has($key)) | not)] | length) != 0
  then error("missing announced BEP event") else . end
| if ([$state.ids | keys[] | . as $key | select($key != $root and (($state.announced | has($key)) | not))] | length) != 0
  then error("unannounced BEP event; stream is incomplete") else . end
| if .expected_summaries != .summaries then error("test summaries do not match announced configurations") else . end
| if .bad_summary then error("a required test summary did not pass") else . end
| true
"#;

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
fn verify_bep(file: &Path, tests: &Labels) -> Result<()> {
    let mut stream = fs::File::open(file)?;
    let len = stream.metadata()?.len();
    if len == 0 {
        return Err("empty or truncated Bazel event stream".into());
    }
    stream.seek(SeekFrom::End(-1))?;
    let mut last = [0];
    stream.read_exact(&mut last)?;
    if last[0] != b'\n' {
        return Err("empty or truncated Bazel event stream".into());
    }
    let expected = file.with_extension("expected-tests.txt");
    fs::write(
        &expected,
        tests.iter().cloned().collect::<Vec<_>>().join("\n") + "\n",
    )?;
    let result = text(
        Command::new("jq")
            .args(["-e", "-n", "--rawfile", "expected"])
            .arg(&expected)
            .arg(BEP_JQ)
            .arg(file),
    );
    let _ = fs::remove_file(expected);
    result?;
    Ok(())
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

fn full_impact(mut selected: Selection, all: &Labels) -> Selection {
    selected.tests = all.clone();
    selected.isolated = false;
    selected
}

fn should_execute(selected: &Selection, full: bool, matches_reference: bool) -> bool {
    !selected.tests.is_empty() && (!selected.compiler || full || matches_reference)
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
    let full = env::var("RATTLE_FULL_IMPACT").as_deref() == Ok("1");
    let selected = if full {
        full_impact(selected, &all)
    } else {
        selected
    };
    // Reverting the compiler can affect targets while restoring the exact
    // reference inputs. Tolk skips its packaged compiler job in that case.
    let matches_reference =
        selected.compiler && !full && compiler_matches(COMPILER_REFERENCE, &head)?;
    let execute = should_execute(&selected, full, matches_reference);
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
        r#"{{"graph":{},"impacted":{},"total_tests":{},"impacted_tests":{},"compiler":{compiler},"isolated":{isolated},"reference_tests_required":{execute}}}"#,
        after.len(),
        changed.len(),
        all.len(),
        tests.len()
    );
    fs::write(out.join("result.json"), &result)?;
    report("GITHUB_STEP_SUMMARY", &result)?;
    if env::var("RUN_BAZEL_TESTS").as_deref() == Ok("1") {
        report("GITHUB_OUTPUT", &format!("compiler={compiler}"))?;
        report("GITHUB_OUTPUT", &format!("total_tests={}", all.len()))?;
        report("GITHUB_OUTPUT", &format!("impacted_tests={}", tests.len()))?;
        if execute {
            let bep = out.join("bazel-bep.jsonl");
            let mut cmd = Command::new(bazel);
            cmd.current_dir(workspace)
                .args(startup)
                .args(["test", "--jobs=2", "--define", "checked=off"])
                .arg(format!("--build_event_json_file={}", bep.display()));
            if let Ok(cache) = env::var("BAZEL_DISK_CACHE") {
                cmd.arg(format!("--disk_cache={cache}"));
            }
            run(cmd.arg(format!(
                "--target_pattern_file={}",
                out.join("tests.txt").display()
            )))?;
            verify_bep(&bep, &tests)?;
        }
        report("GITHUB_OUTPUT", &format!("executed={execute}"))?;
        report("GITHUB_OUTPUT", &format!("isolated={isolated}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    const SOURCE: &str = "//tests/programs/hello:output";
    const TEST: &str = "//tests/programs/hello:hello_test";
    static NEXT_TEMP: AtomicUsize = AtomicUsize::new(0);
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
    fn bep(configs: &[&str], statuses: &[&str], exit: &str) -> String {
        assert_eq!(configs.len(), statuses.len());
        let target_ids: Vec<_> = configs
            .iter()
            .map(|config| {
                format!(
                    r#"{{"targetCompleted":{{"label":"{TEST}","configuration":{{"id":"{config}"}}}}}}"#
                )
            })
            .collect();
        let summary_ids: Vec<_> = configs
            .iter()
            .map(|config| {
                format!(
                    r#"{{"testSummary":{{"label":"{TEST}","configuration":{{"id":"{config}"}}}}}}"#
                )
            })
            .collect();
        let mut records = vec![format!(
            r#"{{"id":{{"started":{{}}}},"children":[{},{{"buildFinished":{{}}}}],"started":{{"command":"test"}}}}"#,
            target_ids.join(",")
        )];
        for ((target_id, summary_id), status) in target_ids.iter().zip(&summary_ids).zip(statuses) {
            records.push(format!(
                r#"{{"id":{target_id},"children":[{summary_id}],"completed":{{"success":true}}}}"#
            ));
            records.push(format!(
                r#"{{"id":{summary_id},"testSummary":{{"overallStatus":"{status}","totalRunCount":1}}}}"#
            ));
        }
        records.push(format!(
            r#"{{"id":{{"buildFinished":{{}}}},"finished":{{"exitCode":{{"name":"{exit}"}}}},"lastMessage":true}}"#
        ));
        records.join("\n") + "\n"
    }
    fn verify_bep_text(stream: &str, expected: &[&str]) -> bool {
        let dir = std::env::temp_dir().join(format!(
            "rattle-impact-bep-{}-{}",
            std::process::id(),
            NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&dir).unwrap();
        let _scratch = Scratch(dir.clone());
        let path = dir.join("bazel-bep.jsonl");
        fs::write(&path, stream).unwrap();
        verify_bep(&path, &labels(expected)).is_ok()
    }
    #[test]
    fn fixture_only() {
        let r = check(&[], &[]);
        assert!(r.isolated);
        assert_eq!(r.tests, labels(&[TEST]));
    }
    #[test]
    fn full_impact_runs_all_tests_with_reference_compiler_even_for_compiler_changes() {
        let all = labels(&[CAT, TEST]);
        let full = full_impact(check(&[], &[]), &all);
        assert_eq!(full.tests, all);
        assert!(!full.isolated);
        assert!(should_execute(&full, true, false));

        let compiler = check(&[COMPILER], &[]);
        assert!(compiler.compiler);
        assert_eq!(compiler.tests, labels(&[TEST]));
        assert!(!should_execute(&compiler, false, false));

        let full_compiler = full_impact(compiler, &all);
        assert!(full_compiler.compiler);
        assert_eq!(full_compiler.tests, all);
        assert!(should_execute(&full_compiler, true, false));

        let empty = Selection {
            tests: Labels::new(),
            compiler: false,
            isolated: false,
        };
        assert!(!should_execute(&empty, false, false));
    }
    #[test]
    fn revert_to_reference_runs_the_impacted_tests_without_a_packaged_compiler() {
        for label in [COMPILER, "//:bootstrapped"] {
            let mut selected = check(&[label], &[]);
            assert!(selected.compiler);
            assert_eq!(selected.tests, labels(&[TEST]));
            assert!(should_execute(&selected, false, true));
            assert!(!should_execute(&selected, false, false));
            selected.tests.clear();
            assert!(!should_execute(&selected, false, true));
        }
        // A fixture change still needs its Bazel tests on an off-pin branch.
        assert!(should_execute(&check(&[], &[]), false, false));
    }
    #[test]
    fn bep_requires_complete_successful_test_configurations() {
        let complete = bep(&["cfg-a", "cfg-b"], &["PASSED", "PASSED"], "SUCCESS");
        assert!(verify_bep_text(&complete, &[TEST]));
        for field in ["lastMessage", "success"] {
            let failed =
                complete.replace(&format!("\"{field}\":true"), &format!("\"{field}\":false"));
            assert!(!verify_bep_text(&failed, &[TEST]));
        }

        assert!(!verify_bep_text(
            &bep(&["cfg-a"], &["FAILED"], "TESTS_FAILED"),
            &[TEST]
        ));
        assert!(!verify_bep_text(
            &bep(&["cfg-a"], &["PASSED"], "BUILD_FAILURE"),
            &[TEST]
        ));
        assert!(!verify_bep_text(
            &bep(&["cfg-a"], &["PASSED"], "SUCCESS"),
            &[CAT]
        ));

        let mut missing = complete.clone();
        let last_summary = missing.rfind("{\"id\":{\"testSummary\"").unwrap();
        missing.truncate(last_summary);
        assert!(!verify_bep_text(&missing, &[TEST]));

        assert!(!verify_bep_text("{\"id\":\n", &[TEST]));
        assert!(!verify_bep_text(complete.trim_end_matches('\n'), &[TEST]));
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
