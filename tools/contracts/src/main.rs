//! Static inventory. No Cargo invocation, module instantiation or network calls.
mod adapters;
mod input;
mod wasm;

use clap::{Parser, Subcommand, ValueEnum};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::process::ExitCode;

#[derive(Parser)]
#[command(about = "Inspect saved contract bytes without running a guest or build")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Inventory a prebuilt module or a decoded Acki Nacki account payload
    Inspect(Inspect),
}

#[derive(Clone, Copy, PartialEq, ValueEnum)]
enum Target {
    #[value(name = "near-wasm-v1")]
    Near,
    #[value(name = "acki-avm-v2")]
    Acki,
}

#[derive(clap::Args)]
struct Inspect {
    #[arg(long, value_enum)]
    target: Target,
    /// Exact prebuilt output, relative to the workspace when --source is present
    #[arg(long, conflicts_with = "readback")]
    wasm: Option<PathBuf>,
    /// Inspect a Cargo workspace without executing build scripts or resolving dependencies
    #[arg(long, conflicts_with = "readback")]
    source: Option<PathBuf>,
    #[arg(long, requires = "source")]
    package: Option<String>,
    /// Explicit comma-separated build features or "none"
    #[arg(long, requires = "source")]
    features: Option<String>,
    /// Comma-separated entrypoint exports
    #[arg(long, requires = "source")]
    methods: Option<String>,
    /// Raw bytes after base64 decoding the account response's boc field
    #[arg(long, requires = "account_id")]
    readback: Option<PathBuf>,
    /// Expected 32-byte account ID in lowercase hex
    #[arg(long, requires = "readback")]
    account_id: Option<String>,
}

struct Problem(u8, &'static str, String);
type Result<T> = std::result::Result<T, Problem>;

fn invalid(detail: impl Into<String>) -> Problem {
    Problem(2, "INVALID_SELECTION", detail.into())
}

fn incomplete(detail: impl Into<String>) -> Problem {
    Problem(5, "INVALID_INPUT", detail.into())
}

fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn inspect(args: &Inspect, report: &mut Value) -> Result<u8> {
    if let Some(path) = &args.readback {
        if args.target != Target::Acki {
            return Err(invalid("Readback requires acki-avm-v2"));
        }
        let id = args.account_id.as_deref().unwrap_or_default();
        if id.len() != 64
            || !id
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err(invalid("Expected 64 lowercase hex digits for --account-id"));
        }
        let bytes = input::read(path, input::BYTE_LIMIT)?;
        report["sha256"] = json!(digest(&bytes));
        report["size"] = json!(bytes.len());
        report["anchor"] = json!("latest-only");
        report["account"] = adapters::acki::readback(&bytes, id)?;
        return Ok(0);
    }

    let path = input::select(args, report)?;
    let bytes = input::read(&path, input::BYTE_LIMIT)?;
    report["sha256"] = json!(digest(&bytes));
    report["size"] = json!(bytes.len());
    let inventory = wasm::inventory(&bytes)?;
    let mut findings = match args.target {
        Target::Near => adapters::near::inspect(&inventory),
        Target::Acki => adapters::acki::inspect(&inventory, &bytes),
    };
    if let Some(methods) = &args.methods {
        for name in methods.split(',') {
            if !findings.entrypoints.iter().any(|entry| entry == name) {
                findings.reject("ENTRYPOINT_MISSING", name);
            }
        }
    }
    let conflict = !findings.conflicts.is_empty();
    report["interfaceBinding"] = json!(if conflict { "conflict" } else { "raw-only" });
    report["codeBinding"] = json!("local-only");
    report["inventory"] = json!(inventory);
    report["profile"] = json!(findings);
    Ok(if conflict { 2 } else { 0 })
}

fn main() -> ExitCode {
    let Command::Inspect(args) = Cli::parse().command;
    let target = args.target.to_possible_value().unwrap();
    let mut report = json!({
        "schema": "wc/inspect/1", "operation": "inspect", "target": target.get_name(),
        "referenceRevision": match args.target {
            Target::Acki => "da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc",
            Target::Near => "b93ea8499e8956462f72a60fa9ecdb68b2ef042a",
        },
        "claim": "local", "anchor": "local", "codeBinding": "unknown",
        "sourceBinding": if args.source.is_some() { "missing" } else { "not-requested" },
        "interfaceBinding": "unknown", "runtimeAdmission": "not-run",
        "modelProof": "not-run", "traceCheck": "not-run", "coverage": "none",
        "implementationEquivalence": "not-proved",
    });
    let exit = match inspect(&args, &mut report) {
        Ok(exit) => exit,
        Err(Problem(exit, code, message)) => {
            report["error"] = json!({"code": code, "message": message});
            exit
        }
    };
    report["exit"] = json!(exit);
    println!("{report:#}");
    let summary = if let Some(inventory) = report.get("inventory") {
        format!(
            "{} imports, {} exports, {} conflicts",
            inventory["imports"].as_array().unwrap().len(),
            inventory["exports"].as_array().unwrap().len(),
            report["profile"]["conflicts"].as_array().unwrap().len()
        )
    } else if let Some(account) = report.get("account") {
        format!("{} · {}", account["route"], account["state"])
    } else {
        format!(
            "{} · {}",
            report["error"]["code"], report["error"]["message"]
        )
    };
    eprintln!(
        "{} · {summary} · exit {exit} · no runtime or proof",
        target.get_name()
    );
    ExitCode::from(exit)
}
