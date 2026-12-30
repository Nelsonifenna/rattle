//! Shared by the functional planner and the native test and compiler jobs.
pub const AUX: [&str; 5] = [
    "antt/bench/workload/",
    "antt/mathlib/tools/",
    "antt/tools/",
    "antt/third_party/cctt/bench/",
    "antt/third_party/smalltt/bench/",
];
pub(crate) const DEMO: &str = "x86-model/x86-examples/java/Demo.java";

pub fn auxiliary(p: &str) -> bool {
    p == DEMO
        || (p.ends_with(".py")
            && AUX.iter().any(|d| p.starts_with(d))
            && !p.starts_with("antt/tools/agda2antt/"))
}
pub(crate) fn antt_docs(p: &str) -> bool {
    p.starts_with("antt/docs/") && p.ends_with(".md")
}
pub fn native(p: &str) -> bool {
    ["antt/", "rattle/", "x86-model/"]
        .iter()
        .any(|d| p.starts_with(d))
        && !auxiliary(p)
        && !antt_docs(p)
}
// The compiler BUILD files load the macro in tests/defs.bzl. Individual
// native test programs are compiled only by their test targets.
pub fn compiler(p: &str) -> bool {
    (native(p)
        && !matches!(p, "antt/README.md" | "rattle/README.md")
        && !p.starts_with("antt/docs/")
        && !(p.starts_with("rattle/docs/") && p.ends_with(".md"))
        && (!p.starts_with("rattle/tests/") || p == "rattle/tests/defs.bzl"))
        || p.starts_with(".cargo/")
}
pub fn fixture(p: &str) -> bool {
    p.starts_with("rattle/tests/programs/")
        && !p.starts_with("rattle/tests/programs/cat/")
        && [".rt", ".antt", "/output"]
            .iter()
            .any(|end| p.ends_with(end))
}
