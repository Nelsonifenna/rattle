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
            "antt" | "rt" => continue,
            "sh" if path == ".github/scripts/cargo-workspaces.sh"
                || path == ".github/scripts/avm-sdk.sh" =>
            {
                "rust"
            }
            "sh" if path.starts_with("tools/contracts/") => continue,
            "json" if path == "tools/contracts/acceptance/matrix.json" => continue,
            "toml" if name == "avm-contract.toml" => "rust",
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

// Code scanning compares each category with main. Order the affected languages
// first, but always report every category so the PR comparison stays complete.
fn matrix(selected: &BTreeSet<&str>) -> [&'static str; 7] {
    let mut languages = ALL;
    languages.sort_by_key(|language| !selected.contains(language));
    languages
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
    let values = matrix(&selected).join("\",\"");
    super::report("GITHUB_OUTPUT", &format!("languages=[\"{values}\"]"))
}

#[test]
fn pr_matrices_keep_every_baseline_category() {
    for (paths, expected) in [
        // #112
        (
            &[
                "antt/crates/antt-elab/clippy.toml",
                "antt/crates/antt-elab/src/lib.rs",
                "antt/docs/tooling.md",
                "antt/fixtures/surface/accept/axioms/AnAxiomOnAnUnfoldingLineIsIdle.report.json",
            ][..],
            &["rust"][..],
        ),
        // #121
        (
            &[
                ".github/workflows/checks.yml",
                "tools/tvm/lib/consumer.ts",
                "tvm-model/coverage.json",
                "tvm-model/consumer/src/P02.antt",
            ],
            &["actions", "javascript-typescript"],
        ),
        // #122
        (
            &[
                ".github/scripts/cargo-workspaces.sh",
                "tools/contracts/acceptance/avm-metered.sh",
                "tools/contracts/acceptance/matrix.json",
                "tools/contracts/acceptance/meter_check.py",
                "tools/contracts/acceptance/meter_guest.mjs",
                "tools/contracts/adapters/acki/metered/avm-contract.toml",
                "tools/contracts/adapters/acki/metered/proof/src/main.rt",
                "tools/contracts/src/metered.rs",
            ],
            &["javascript-typescript", "python", "rust"],
        ),
    ] {
        let selected = languages(&paths.iter().map(|p| p.to_string()).collect::<Vec<_>>());
        assert_eq!(selected, expected.iter().copied().collect());
        let ordered = matrix(&selected);
        assert_eq!(&ordered[..expected.len()], expected);
        assert_eq!(BTreeSet::from(ordered), ALL.into());
    }
}

#[test]
fn unclassified_changes_keep_default_order() {
    for inputs in [
        &[][..],
        &[".github/workflows/codeql.yml"],
        &["a.rs", "BUILD.bazel"],
        &["a.rs", "unknown"],
    ] {
        assert_eq!(
            matrix(&languages(
                &inputs.iter().map(|p| p.to_string()).collect::<Vec<_>>()
            )),
            ALL
        );
    }
}
