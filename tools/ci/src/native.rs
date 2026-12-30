//! The compiler and native test jobs do not compile the functional planner.
mod common;
mod impact;
mod native_inputs;
use common::*;
use native_inputs as inputs;

// Reuse the compiler comparison's exact predicate for the PR-local cache.
// The stage records preserve file modes and blob IDs for arbitrary path names.
fn compiler_inputs() -> Result<()> {
    let files = git(&[
        "ls-files",
        "--stage",
        "-z",
        "--",
        "antt",
        "rattle",
        "x86-model",
        ".cargo",
    ])?;
    let mut output = std::io::stdout().lock();
    for record in files.split_terminator('\0') {
        let (_, path) = record
            .split_once('\t')
            .ok_or("invalid compiler index entry")?;
        if inputs::compiler(path) {
            write!(output, "{record}\0")?;
        }
    }
    Ok(())
}

fn main() -> Result<()> {
    let argv: Vec<_> = env::args().skip(1).collect();
    let args = argv.get(1..).unwrap_or_default();
    match argv.first().map(String::as_str) {
        Some("compiler-reference") if args.is_empty() => {
            println!("{COMPILER_REFERENCE}");
            Ok(())
        }
        Some("compiler") if (1..=2).contains(&args.len()) => {
            let head = args.get(1).map_or("HEAD", String::as_str);
            println!("{}", compiler_matches(&args[0], head)?);
            Ok(())
        }
        Some("compiler-inputs") if args.is_empty() => compiler_inputs(),
        Some("impact") if args.len() == 4 => impact::compare(args),
        Some("native-smoke") if args.is_empty() => native_smoke(),
        Some("archive") if args.is_empty() => archive(),
        _ => Err("expected compiler-reference, compiler, compiler-inputs, impact, native-smoke or archive".into()),
    }
}
