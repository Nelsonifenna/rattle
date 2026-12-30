mod common;
mod documentation;
mod impact;
mod inputs;
mod native_inputs;
mod nix;
mod plan;
use common::*;
use std::io::{self, BufRead};

fn main() -> Result<()> {
    if let Some(dir) = env::var_os("BUILD_WORKSPACE_DIRECTORY") {
        env::set_current_dir(dir)?;
    }
    let args: Vec<_> = env::args().skip(1).collect();
    let rest = args.get(1..).unwrap_or_default();
    match args.first().map(String::as_str) {
        Some("affected") => plan::affected(rest),
        Some("verify") => plan::verify(),
        Some("compiler") if rest.len() == 1 => {
            println!("{}", compiler_matches(&rest[0], "HEAD")?);
            Ok(())
        }
        Some("tvm-inputs") => plan::tvm(io::stdin().lines().collect::<io::Result<_>>()?),
        Some("nix-plan") if rest.is_empty() => {
            let lines = io::stdin().lock().lines().collect::<io::Result<Vec<_>>>()?;
            print!("{}", nix::plan(&lines)?);
            Ok(())
        }
        Some("impact") if rest.len() == 4 => impact::compare(rest),
        Some("native-smoke") if rest.is_empty() => native_smoke(),
        Some("archive") if rest.is_empty() => archive(),
        Some("package") if rest.is_empty() => {
            native_smoke()?;
            archive()
        }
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
        _ => Err("expected affected, verify, nix-plan, compiler, documentation, helpers, tvm-inputs, impact, native-smoke, archive, package or release".into()),
    }
}

// Release owns all approvals, version validation, attestations and publication.
fn release(args: &[String]) -> Result<()> {
    let mut cmd = Command::new("gh");
    cmd.args(["workflow", "run", "release.yml", "--ref", "main"]);
    match args {
        [] | [_] if args.is_empty() || args[0] == "--inspect" => {
            let mode = if args.is_empty() { "build" } else { "inspect" };
            return run(Command::new("python3").args([".github/scripts/seed.py", mode]));
        }
        [full] if full == "--full" => {
            cmd.args(["-f", "channel=build", "-f", "full_checks=true"]);
        }
        [channel, version, tag] | [channel, version, tag, _]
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
            if let Some(id) = args.get(3) {
                if channel != "alpha" || !id.parse::<u64>().is_ok_and(|n| n > 0) {
                    return Err("Expected a positive build run ID for alpha".into());
                }
                cmd.args(["-f", &format!("candidate_run={id}")]);
            }
        }
        _ => {
            return Err(
                "release [--inspect | --full | CHANNEL VERSION EXPECTED_TAG [RUN_ID]]".into(),
            );
        }
    }
    run(&mut cmd)
}
