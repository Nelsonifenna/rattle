// Inputs cross module boundaries. Keep deleted paths classifiable, too.
pub const AUX: [&str; 5] = [
    "antt/bench/workload/",
    "antt/mathlib/tools/",
    "antt/tools/",
    "antt/third_party/cctt/bench/",
    "antt/third_party/smalltt/bench/",
];
const DEMO: &str = "x86-model/x86-examples/java/Demo.java";

pub fn auxiliary(p: &str) -> bool {
    p == DEMO
        || (p.ends_with(".py")
            && AUX.iter().any(|d| p.starts_with(d))
            && !p.starts_with("antt/tools/agda2antt/"))
}
fn antt_docs(p: &str) -> bool {
    p.starts_with("antt/docs/") && p.ends_with(".md")
}
pub fn native(p: &str) -> bool {
    ["antt/", "rattle/", "x86-model/"]
        .iter()
        .any(|d| p.starts_with(d))
        && !auxiliary(p)
        && !antt_docs(p)
}
pub fn fixture(p: &str) -> bool {
    p.starts_with("rattle/tests/programs/")
        && !p.starts_with("rattle/tests/programs/cat/")
        && [".rt", ".antt", "/output"]
            .iter()
            .any(|end| p.ends_with(end))
}
pub fn skill(p: &str) -> bool {
    p.starts_with("skills/") && p.ends_with("/SKILL.md") && p.matches('/').count() == 2
}
pub fn guide(p: &str) -> bool {
    skill(p)
        || p.starts_with("docs/") && p.ends_with(".md")
        || matches!(
            p,
            "tools/tolk/README.md"
                | "tools/tolk/ACCEPTANCE.md"
                | "tools/tolk/examples/single/README.md"
                | "tools/tolk/examples/pair/README.md"
                | "tools/tolk/research/accounting/README.md"
                | "tools/tolk/research/evaa/README.md"
                | "tools/tolk/research/moon/README.md"
                | "tools/contracts/README.md"
                | "tools/contracts/adapters/acki/stand/README.md"
                | "tools/contract-upgrade/README.md"
                | "tools/wasm/README.md"
                | "tools/wasm/examples/credit/README.md"
                | "tools/wasm/tests/ffi/README.md"
        )
}
pub fn examples<'a>(p: &str, s: &'a str) -> Option<Vec<&'a str>> {
    if s.contains('\0') {
        return None;
    }
    let mut inside = false;
    let mut lines = Vec::new();
    for line in s.split('\n') {
        if line.contains("```") || line.contains("~~~") {
            if !(if inside {
                line == "```"
            } else {
                matches!(
                    line,
                    "```bash" | "```sh" | "```js" | "```json" | "```text" | "```http"
                ) || skill(p) && matches!(line, "```" | "```antt" | "```rattle")
            }) {
                return None;
            }
            inside = !inside;
            lines.push(line);
        } else if inside {
            lines.push(line)
        } else if line.starts_with("    ") || line.starts_with('\t') {
            return None;
        }
    }
    (!inside && (!p.starts_with("tools/tolk/") || !lines.is_empty())).then_some(lines)
}

// Labels here are inputs, never a transitive list of jobs.
pub fn labels(p: &str) -> Option<&'static [&'static str]> {
    let under = |dir: &str| p.starts_with(dir);
    Some(match p {
        DEMO => &["demo"],
        _ if auxiliary(p) => &["auxiliary"],
        "antt/docs/soundness-record.md" => &["notes"],
        _ if antt_docs(p) => &[],
        _ if under("antt/") => &["antt_source"],
        _ if under("rattle/tests/first_programs/") => &["native", "archive"],
        _ if native(p) => &["native"],
        "lighthouserc.js" => &["workflow"],
        "docs/.nojekyll"
        | "docs/index.html"
        | "docs/preview/index.html"
        | "docs/index.md"
        | "docs/rattle.svg"
        | "docs/llms.txt"
        | "docs/social/preview.svg" => &[],
        _ if !p.contains('/') && p.ends_with(".md") => &[],
        _ if under("tools/tvm/") || under("tvm-model/") => &["machine"],
        "tools/contracts/Cargo.toml"
        | "tools/contracts/Cargo.lock"
        | "tools/contracts/adapters/acki/metered/src/price.rs" => &["contract_driver"],
        "tools/contracts/src/avm_history.rs" => &["history"],
        _ if under("tools/contracts/src/avm_history/") && p.ends_with(".rs") => &["history"],
        "tools/contracts/schemas/avm-history.json" => &["history_schema"],
        _ if under("tools/contracts/src/") && p.ends_with(".rs") => &["contract_driver"],
        _ if under("tools/contracts/adapters/acki/") => {
            // The AVM scripts copy only these guest inputs. price.rs is shared
            // with the Rust driver and handled above.
            match p["tools/contracts/adapters/acki/".len()..].split_once('/') {
                Some((guest, "Cargo.toml" | "Cargo.lock" | "avm-contract.toml" | "src/lib.rs")) => {
                    match guest {
                        "metered" => &["metered"],
                        "routing" => &["deliveries"],
                        "probe" => &["shellnet"],
                        "limits" => &["avm_limits"],
                        _ => &["contract"],
                    }
                }
                _ => &["contract"],
            }
        }
        "tools/contracts/packaging/smoke.sh" | "tools/contracts/packaging/bundle.py" => {
            &["packaging"]
        }
        _ if under("tools/contracts/tests/") && p.ends_with(".rs") => &["rust_tests"],
        _ if under("tools/contracts/acceptance/") => {
            match &p["tools/contracts/acceptance/".len()..] {
                "inspect_avm.sh" | "inspect_balances.py" | "inspect_retention.py" => {
                    &["inspection"]
                }
                "audit.py" | "matrix.json" => &["audit"],
                "schedules.py" | "schedule-fixture.json" | "interruption.py" => &["schedules"],
                "avm-metered.sh" | "meter.py" | "meter_check.py" | "meter_stand.py"
                | "meter_vectors.py" => &["metered"],
                "routing.py" => &["routing_helpers"],
                "avm-start.bash" | "avm-remote.bash" => &["avm_start"],
                "avm-peers.bash" => &["peers"],
                "avm-routing.sh" | "avm_settlement.py" => &["deliveries"],
                "avm-open.sh" => &["router"],
                "avm-probe.sh"
                | "probe_compare.py"
                | "shellnet-probe.json"
                | "shellnet-boundaries.json" => &["shellnet"],
                "avm_probe.py" | "probe_stand.py" => &["probe_helpers"],
                "partition_candidates.py" => &["probe_tests", "shellnet"],
                "avm_probe_test.py" | "shellnet_opening_test.py" | "shellnet_probe.py" => {
                    &["probe_tests"]
                }
                "avm-limits.sh" | "probe_limits.py" => &["avm_limits"],
                _ => &["contract"],
            }
        }
        _ if under("tools/contracts/") || under("skills/rattle-contract/") => &["contract"],
        _ if under("tools/contract-upgrade/") => &["caller"],
        _ if under("tools/wasm/tests/counter/") || under("tools/wasm/vendor/diagnostic/") => {
            &["wasm_fixture"]
        }
        _ if under("tools/wasm/") || under("spec/wasm/") => &["host"],
        _ if under("tools/tolk/examples/single/") => &["shared"],
        _ if under("tools/tolk/tests/") && p.ends_with(".test.ts") => &["unit_test"],
        _ if under("tools/tolk/research/accounting/") => &["settlement"],
        _ if under("tools/tolk/tests/limits/") => &["limits"],
        _ if under("tools/tolk/") || under("spec/tolk") => &["runtime"],
        ".gitignore" => &[],
        "ci.bzl"
        | ".github/scripts/pr-base.sh"
        | ".github/scripts/pr-results.sh"
        | ".github/scripts/test-pr-results.sh" => &["ci"],
        _ if under("tools/ci/src/") && p.ends_with(".rs") => &["ci"],
        _ if under(".github/runner/") => &["ci"],
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guides() {
        let p = "tools/tolk/README.md";
        let src = "```bash\nrun\n```";
        assert_eq!(examples(p, src), examples(p, &format!("intro\n{src}")));
        for extra in ["\n```", "\n    block", "\n~~~", "\0", "\n> ```"] {
            assert_eq!(examples(p, &format!("{src}{extra}")), None);
        }
        assert_ne!(examples(p, src), examples(p, "```sh\nrun\n```"));
        assert_eq!(examples(p, "text"), None);
        assert!(examples("skills/rattle/SKILL.md", "```rattle\ncode\n```").is_some());
    }
    #[test]
    fn antt_docs_do_not_rebuild_the_compiler() {
        for p in ["antt/docs/tooling.md", "antt/docs/guide/intro.md"] {
            assert!(!native(p));
            assert_eq!(labels(p), Some([].as_slice()));
        }
        assert!(!native("antt/docs/soundness-record.md"));
        assert!(native("antt/docs/primer/src/Cubes.antt"));
        assert!(native("antt/crates/antt-elab/src/session/graph.rs"));
    }
    #[test]
    fn native_inputs() {
        for p in [
            "antt/tools/agda2antt/build.py",
            "antt/Cargo.lock",
            "x86-model/a",
            "rattle/source\nfile",
        ] {
            assert!(native(p))
        }
        for p in [DEMO, "antt/tools/abc.py", "tools/ci/src/main.rs"] {
            assert!(!native(p))
        }
    }
    #[test]
    fn unclassified_paths_are_not_silently_excluded() {
        assert_eq!(labels("new/area"), None);
        assert_eq!(labels("other.js"), None);
        assert_eq!(labels("lighthouserc.js"), Some(["workflow"].as_slice()));
        assert_eq!(labels("README.md"), Some([].as_slice()));
        assert_eq!(labels("tools/tolk/cli.ts"), Some(["runtime"].as_slice()));
    }
}
