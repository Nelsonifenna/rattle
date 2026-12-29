//! WC/1 driver. Each command reports only the operation it completed.
mod acquire;
mod adapters;
mod avm_history;
mod avm_runtime;
mod binding;
mod build;
mod capture;
mod compare;
mod evidence;
mod host;
mod input;
mod lifecycle;
mod memory;
mod metered;
mod native;
mod near_graph;
mod near_runtime;
mod patches;
mod project;
mod proof;
mod receipts;
mod resources;
mod wasm;
mod wire;

use clap::{Parser, Subcommand, ValueEnum};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::process::ExitCode;

#[derive(Parser)]
#[command(about = "Inspect and compare Rust contract evidence")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    Init(project::Init),
    Capture(acquire::Capture),
    /// Check AVM event and message history from saved captures offline
    History(avm_history::History),
    /// Reconcile the A06 SDK run and optional router journals offline
    Settlement(native::settlement::Args),
    Bind(acquire::Bind),
    /// Import one captured NEAR receiver into a fresh sandbox and call a view
    Fork(acquire::Fork),
    Build(build::Build),
    Attach(project::Attach),
    Doctor(project::Project),
    Generate(project::Generate),
    Lock(project::Lock),
    Prove(project::Project),
    Compare(compare::Run),
    Check(compare::Run),
    Replay(compare::Replay),
    Reexecute(compare::Reexecute),

    /// Inspect a local module or account, or follow AVM messages
    #[command(subcommand_negates_reqs = true, args_conflicts_with_subcommands = true)]
    Inspect {
        #[command(subcommand)]
        command: Option<Inspection>,
        #[command(flatten)]
        inventory: Option<Inspect>,
    },
    /// Check saved observations without invoking a guest or node
    Audit {
        #[arg(value_enum)]
        kind: Audit,
        #[arg(long)]
        evidence: PathBuf,
        /// External digest of the saved AVM events, history or settlement bundle
        #[arg(long)]
        index_sha256: Option<String>,
        /// Compare the open stand's routing journal with a replayed AVM history
        #[arg(long)]
        route_journal: Option<PathBuf>,
    },
    #[command(subcommand)]
    Near(near_runtime::NearCommand),
}

#[derive(Clone, Copy, ValueEnum)]
enum Audit {
    Avm,
    Batch,
    Resources,
    /// Match the metered example’s pure pricing body in a Wasm binary
    MeteredPrice,
    Memory,
    Receipts,
    NearRpc,
    NearTrace,
    AvmTrace,
    AvmEvents,
    AvmHistory,
    AvmSettlement,
    Capture,
}

#[derive(Clone, Copy, PartialEq, ValueEnum)]
enum Target {
    #[value(name = "near-wasm-v1")]
    Near,
    #[value(name = "acki-avm-v2")]
    Acki,
}

#[derive(Subcommand)]
enum Inspection {
    /// Follow messages in a bounded AVM block window
    Avm(Box<avm_history::inspect::Args>),
}

#[derive(clap::Args)]
#[group(id = "InventoryArgs")]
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
    /// Compare a saved ACAB and descriptor against their state schema
    #[arg(long, requires = "wasm")]
    acab: Option<PathBuf>,
    #[arg(long, requires = "wasm")]
    descriptor: Option<PathBuf>,
    /// Bind all three digests to an independently retained build report
    #[arg(long, requires_all=["acab","descriptor"])]
    build_report: Option<PathBuf>,
}

#[derive(Debug)]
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
    if let Some((triple, _)) = binding::companions(args, &bytes)? {
        report["triple"] = triple;
    }
    Ok(if conflict { 2 } else { 0 })
}

fn dispatch(command: Command) -> Result<Value> {
    match command {
        Command::Capture(args) => acquire::capture(args),
        Command::History(args) => avm_history::run(args),
        Command::Settlement(args) => native::settlement::run(args),
        Command::Bind(args) => acquire::bind(args),
        Command::Fork(args) => acquire::fork(args),
        Command::Build(args) => build::run(args),
        Command::Init(args) => project::init(args),
        Command::Attach(args) => project::attach(args),
        Command::Doctor(args) => project::doctor(args),
        Command::Generate(args) => project::generate(args),
        Command::Lock(args) => project::lock(args),
        Command::Prove(args) => proof::prove(args),
        Command::Compare(args) => compare::run(args, false),
        Command::Check(args) => compare::run(args, true),
        Command::Replay(args) => compare::replay(args),
        Command::Reexecute(args) => compare::reexecute(args),

        Command::Inspect { command, inventory } => match command {
            Some(Inspection::Avm(args)) => avm_history::inspect::run(*args),
            None => Ok(inventory_report(
                inventory.ok_or_else(|| invalid("Expected --target or avm"))?,
            )),
        },
        Command::Near(command) => near_runtime::run(command),
        Command::Audit {
            kind: Audit::AvmEvents,
            evidence,
            index_sha256,
            route_journal: None,
        } => acquire::events_report(
            &evidence,
            &index_sha256.ok_or_else(|| invalid("Supply --index-sha256 for avm-events"))?,
        ),
        Command::Audit {
            kind: Audit::AvmSettlement,
            evidence,
            index_sha256,
            route_journal: None,
        } => native::settlement::audit(
            &evidence,
            &index_sha256.ok_or_else(|| invalid("Supply --index-sha256 for avm-settlement"))?,
        ),
        Command::Audit {
            kind: Audit::AvmHistory,
            evidence,
            index_sha256,
            route_journal,
        } => avm_history::audit(
            &evidence,
            &index_sha256.ok_or_else(|| invalid("Supply --index-sha256 for avm-history"))?,
            route_journal.as_deref(),
        ),
        Command::Audit {
            route_journal: Some(_),
            ..
        } => Err(invalid("Only avm-history accepts --route-journal")),
        Command::Audit {
            index_sha256: Some(_),
            ..
        } => Err(invalid(
            "Only avm-events, avm-history and avm-settlement accept --index-sha256",
        )),
        Command::Audit {
            index_sha256: None,
            kind: Audit::MeteredPrice,
            evidence,
            route_journal: None,
        } => metered::audit(&input::read(&evidence, input::BYTE_LIMIT)?),
        Command::Audit {
            index_sha256: None,
            kind: kind @ (Audit::NearTrace | Audit::AvmTrace),
            evidence,
            route_journal: None,
        } => {
            let mut files = project::Files::new();
            let target = if matches!(kind, Audit::NearTrace) {
                "near-wasm-v1"
            } else {
                "acki-avm-v2"
            };
            native::collect(&evidence, target, &mut files)?;
            Ok(
                json!({"operation":"audit","findings":native::project(&files,target)?,"runtimeAdmission":"recorded"}),
            )
        }
        Command::Audit {
            kind,
            evidence,
            index_sha256: None,
            route_journal: None,
        } => {
            let doc = if matches!(kind, Audit::NearRpc | Audit::Batch | Audit::Memory) {
                wire::provider(&input::read(&evidence, input::BYTE_LIMIT)?)?
            } else {
                wire::read(&evidence)?
            };
            let findings = match kind {
                Audit::NearTrace
                | Audit::AvmTrace
                | Audit::AvmEvents
                | Audit::AvmHistory
                | Audit::AvmSettlement
                | Audit::MeteredPrice => {
                    unreachable!()
                }
                Audit::NearRpc => near_graph::audit(&doc),
                Audit::Batch => lifecycle::audit(&doc),
                Audit::Avm => avm_runtime::audit(&doc),
                Audit::Memory => memory::audit(&doc),
                Audit::Resources => resources::audit(&doc),
                Audit::Receipts => receipts::audit(&doc),
                Audit::Capture => capture::audit(&doc),
            }?;
            Ok(json!({"operation":"audit","findings":findings,"runtimeAdmission":"not-run"}))
        }
    }
}

fn main() -> ExitCode {
    let mut report = match dispatch(Cli::parse().command) {
        Ok(v) => v,
        Err(Problem(exit, code, message)) => {
            json!({"exit":exit,"error":{"code":code,"message":message}})
        }
    };
    report["implementationEquivalence"] = json!("not-proved");
    let exit = report["exit"].as_u64().unwrap_or(0) as u8;
    report["exit"] = json!(exit);
    if report["schema"].is_null() {
        report["schema"] = json!("wc/result/1");
    }
    println!("{report:#}");
    if report["schema"] == "wc/avm-inspection/1" {
        let balances = &report["economics"]["reconciliation"];
        if balances.is_object() {
            eprintln!(
                "{} currency rows matched · {} differences · {} possible overlaps · {} unresolved transfer rows · {} account blocks missing images",
                balances["matched"],
                balances["differences"],
                balances["possibleOverlaps"],
                balances["unresolvedTransfers"],
                balances["missingAccountImages"]
            );
        }
        let count = |v: &Value| v.as_array().map_or(0, Vec::len);
        eprintln!(
            "{} blocks · {} messages · {} cross-thread candidates · {} inspection gaps · {} unresolved ledger entries · settlement unknown · exit {exit}",
            report["coverage"]["blocks"],
            count(&report["graph"]["messageIds"]),
            count(&report["routing"]["candidates"]),
            count(&report["gaps"]),
            count(&report["economics"]["unresolved"])
        );
        return ExitCode::from(exit);
    }
    let status = report["error"]["code"]
        .as_str()
        .or_else(|| report["operation"].as_str())
        .unwrap_or("result");
    let detail = report["error"]["message"]
        .as_str()
        .or_else(|| report["traceCheck"].as_str().filter(|s| *s != "not-run"))
        .or_else(|| report["runtimeAdmission"].as_str())
        .unwrap_or("recorded");
    eprintln!("{status} · {detail} · exit {exit}");
    ExitCode::from(exit)
}

fn inventory_report(args: Inspect) -> Value {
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
    report
}
