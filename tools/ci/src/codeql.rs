use std::collections::BTreeSet;

const ALL: [&str; 7] = [
    "actions",
    "c-cpp",
    "go",
    "java-kotlin",
    "javascript-typescript",
    "python",
    "rust",
];

fn languages(paths: &[String]) -> BTreeSet<&'static str> {
    let mut selected = BTreeSet::new();
    for path in paths {
        let name = path.rsplit('/').next().unwrap();
        let ext = name.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
        let language = match ext {
            "md" => continue,
            "yml" | "yaml" if path.starts_with(".github/workflows/") && name != "codeql.yml" => {
                "actions"
            }
            "antt" => continue,
            "json" if path.starts_with("tvm-model/") => continue,
            "json" if path.starts_with("antt/fixtures/") && name.ends_with(".report.json") => {
                continue;
            }
            "rs" => "rust",
            "toml" | "lock" if matches!(name, "Cargo.toml" | "Cargo.lock" | "clippy.toml") => {
                "rust"
            }
            "py" | "pyi" | "pyw" => "python",
            "java" | "kt" | "kts" => "java-kotlin",
            "go" => "go",
            "js" | "ts" | "jsx" | "tsx" | "mjs" | "cjs" | "mts" | "cts" => "javascript-typescript",
            "c" | "cpp" | "cc" | "cxx" | "h" | "hpp" | "hh" | "hxx" => "c-cpp",
            // Unknown inputs, including CodeQL configuration changes, may affect every extractor.
            _ => return ALL.into(),
        };
        selected.insert(language);
    }
    if selected.is_empty() {
        ALL.into()
    } else {
        selected
    }
}

pub fn select(args: &[String]) -> super::Result<()> {
    let selected = match args {
        [] => ALL.into(),
        [base, head] => match super::paths(base, head) {
            Ok(paths) => languages(&paths),
            Err(err) => {
                eprintln!("Cannot determine CodeQL inputs ({err}), scanning all languages");
                ALL.into()
            }
        },
        _ => return Err("codeql [BASE HEAD]".into()),
    };
    let values = selected.into_iter().collect::<Vec<_>>().join("\",\"");
    super::report("GITHUB_OUTPUT", &format!("languages=[\"{values}\"]"))
}

#[test]
fn language_selection() {
    assert_eq!(
        languages(&[
            ".github/workflows/checks.yml".into(),
            "tools/tvm/a.ts".into(),
            "tvm-model/a.json".into(),
            "a.antt".into()
        ]),
        ["actions", "javascript-typescript"].into()
    );
    let select =
        |paths: &[&str]| languages(&paths.iter().map(|p| p.to_string()).collect::<Vec<_>>());
    assert_eq!(
        select(&[
            "antt/a.rs",
            "antt/clippy.toml",
            "antt/docs/a.md",
            "antt/fixtures/a.report.json"
        ]),
        ["rust"].into()
    );
    assert_eq!(
        select(&["old.py", "new.ts", "also.ts"]),
        ["python", "javascript-typescript"].into()
    );
    for inputs in [
        &[][..],
        &[".github/workflows/codeql.yml"],
        &["a.rs", "BUILD.bazel"],
        &["a.rs", "unknown"],
    ] {
        assert_eq!(select(inputs), ALL.into());
    }
}
