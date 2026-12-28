//! A06. Reconstruct the nine route.send calls from SDK bytes, then compare both
//! router journals if supplied. No host code or network access on either path.
use super::{Cursor, Frame, array, check, journal, unhex};
use crate::{
    Problem, Result, binding, digest, evidence, incomplete, input,
    native::{bad, raw, read, text},
    project::{Files, json_bytes},
    resources, wire,
};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

mod account;
mod execution;
mod ledger;
mod router;
use account::Account;

const SELECTION: &str = "469bc54e7d5f5abd1f2d90208d5d616a1224078dfbe0b43d473f92b07fea9117";
const ABI: &str = "ef92fd71e82e38ce34e4ee8dcbf9798a037c5e9c82273d1166329afc8a4498a5";
const WASM: &str = "ca68e29d49230a05c6dc4ac3b3b51ed2fc879f2f3960295b0434da8ce17bfce7";
const PROFILE: &str = "a695a1e5aa78576927f2c5e563202450c20e9eaee3611b6326ba3686fc49e9de";
const SDK_SUMS: &str = "c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff";
const CONFIG: &str = "14ef739b5b43778b8bded49b0dbb6c56bed13ef7bb5febf4324af09e7e1d3f47";
const TIME: u32 = 1_800_000_000;
const LIMIT: usize = 8 * 1024 * 1024;
const CAP: u64 = 1_031_871_955;
const SCALE: u128 = 1_000_000;
const PAGE: u128 = 1753;
const ROLES: [&str; 3] = ["sender", "local", "receiver"];

#[derive(clap::Args)]
pub struct Args {
    /// Output of acceptance/avm-routing.sh with AVM SDK 0.7.7
    #[arg(long)]
    sdk_run: PathBuf,
    /// Optional output of acceptance/avm-open.sh --reference for that SDK run
    #[arg(long)]
    router_run: Option<PathBuf>,
    #[arg(long)]
    out: PathBuf,
}

fn inputs(router: bool) -> Vec<String> {
    let mut names = [
        "contract.wasm",
        "contract.acab",
        "contract.descriptor",
        "wasmtime-release-profile.v1",
        "SHA256SUMS",
        "avm-build-provenance.txt",
        "quote.json",
        "remote-quote.json",
        "paid.json",
        "paid.jsonl",
        "paid.err",
        "replay.json",
        "tests.json",
        "tests.tsv",
        "vectors.jsonl",
    ]
    .map(String::from)
    .to_vec();
    for i in 0..=9 {
        names.push(format!("journal-{i}.json"));
        names.extend(ROLES.map(|role| format!("{role}-{i}.json")));
        if i > 0 {
            names.extend(["tsv", "json", "exit", "err"].map(|ext| format!("call-{i}.{ext}")));
            names.push(format!("mem-{i}.jsonl"));
        }
    }
    if router {
        names.extend(["case", "local", "split"].map(|name| format!("router/{name}.json")));
    }
    names
}

fn scope(router: bool) -> Value {
    json!({"schema":"wc/avm-settlement-scope/1","sdk":"0.7.7","configHash":CONFIG,
        "profileSha256":PROFILE,"wasmSha256":WASM,"selectedCodeId":SELECTION,
        "projection":"route.send/1","routerComparison":router,"guestReplays":23,
        "sdkChecksums":SDK_SUMS,
        "trust":["SDK capture and signature admission","recorded Wasmtime meters","SDK replay roots"],
        "network":false,"historicalEligible":false,"implementationEquivalence":"not-proved"})
}

pub fn run(args: Args) -> Result<Value> {
    let router = args.router_run.is_some();
    let mut files = Files::new();
    let mut left = LIMIT;
    for name in inputs(router) {
        let path = match (name.strip_prefix("router/"), &args.router_run) {
            (Some(s), Some(dir)) => input::confined(dir, Path::new(s))?,
            _ => input::confined(&args.sdk_run, Path::new(&name))?,
        };
        let bytes = input::read(&path, left as u64)?;
        left -= bytes.len();
        files.insert(format!("native/{name}"), bytes);
    }
    files.insert("scope.json".into(), json_bytes(&scope(router)));
    let mut report = verify(&files, router)?;
    files.insert("report.json".into(), json_bytes(&report));
    report["indexSha256"] = json!(evidence::write_bundle(&args.out, &files)?);
    Ok(report)
}

pub fn audit(root: &Path, index: &str) -> Result<Value> {
    let mut files = evidence::verify_bundle(root, index)?;
    let saved = files
        .remove("report.json")
        .ok_or_else(|| incomplete("Missing settlement report"))?;
    let router = files.contains_key("native/router/case.json");
    let names = inputs(router);
    if files.len() != names.len() + 1
        || files.get("scope.json") != Some(&json_bytes(&scope(router)))
        || files
            .iter()
            .filter(|(k, _)| k.starts_with("native/"))
            .map(|(_, b)| b.len())
            .sum::<usize>()
            > LIMIT
    {
        return Err(incomplete("Unexpected settlement inputs"));
    }
    for name in names {
        raw(&files, &name)?;
    }
    let mut report = verify(&files, router)?;
    if json_bytes(&report) != saved {
        return Err(Problem(
            5,
            "SETTLEMENT_REPLAY_MISMATCH",
            "Recomputed settlement differs from report.json".into(),
        ));
    }
    report["operation"] = json!("audit");
    report["indexSha256"] = json!(index);
    Ok(report)
}

// Compare expected fields in the declared call order. Point at the raw file,
// and keep the first differing leaf even when later account balances agree.
#[derive(Default)]
struct Comparison {
    step: usize,
    first: Option<Value>,
}

impl Comparison {
    fn same(&mut self, file: &str, path: &str, expected: &Value, actual: &Value) {
        if self.first.is_some() || expected == actual {
            return;
        }
        if let (Some(a), Some(b)) = (expected.as_object(), actual.as_object()) {
            for key in a.keys().chain(b.keys().filter(|k| !a.contains_key(*k))) {
                if a.get(key) != b.get(key) {
                    let child = format!("{path}/{}", key.replace('~', "~0").replace('/', "~1"));
                    if let (Some(e), Some(o)) = (a.get(key), b.get(key)) {
                        self.same(file, &child, e, o);
                    } else {
                        self.first = Some(
                            json!({"case":self.step,"file":format!("native/{file}"),"path":child,
                            "expectedPresent":a.contains_key(key),"observedPresent":b.contains_key(key),
                            "expected":a.get(key),"observed":b.get(key)}),
                        );
                    }
                    return;
                }
            }
        }
        if let (Some(a), Some(b)) = (expected.as_array(), actual.as_array())
            && let Some((i, (e, o))) = a.iter().zip(b).enumerate().find(|(_, (e, o))| e != o)
        {
            self.same(file, &format!("{path}/{i}"), e, o);
            return;
        }
        self.first = Some(
            json!({"case":self.step,"file":format!("native/{file}"),"path":path,
            "expected":expected,"observed":actual}),
        );
    }
}

fn verify(files: &Files, router: bool) -> Result<Value> {
    let mut cmp = Comparison::default();
    let mut calls = vec![];
    let result = ledger::reconcile(files, router, &mut cmp, &mut calls);
    if let Err(Problem(code, kind, reason)) = result {
        if code != 4 && cmp.first.is_none() {
            return Err(Problem(code, kind, reason));
        }
        cmp.first
            .get_or_insert_with(|| json!({"case":cmp.step,"code":kind,"reason":reason}));
    }
    let complete = cmp.first.is_none();
    let prefix = cmp
        .first
        .as_ref()
        .and_then(|v| v["case"].as_u64())
        .map_or(9, |n| n.saturating_sub(1));
    calls.truncate(prefix as usize);
    let report = json!({"schema":"wc/avm-settlement/1","operation":"settlement","target":"acki-avm-v2",
        "scope":scope(router),"canonical":false,"runtimeAdmission":"recorded",
        "implementationEquivalence":"not-proved","targetSplit":"unobserved",
        "matchedPrefix":prefix,"calls":calls,"firstMismatch":cmp.first,"exit":if complete {0}else{4}});
    wire::parse(&json_bytes(&report))?;
    Ok(report)
}
