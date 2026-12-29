//! Verify membership and trace observations across saved AVM captures. No live reads.
mod event_links;
pub(crate) mod inspect;
mod journal;
mod ledger;
mod links;
mod order;
mod payments;
mod routes;
mod stage;
#[cfg(test)]
mod tests;
mod validate;
mod worker;

use crate::{
    Problem, Result, Target, acquire, digest, evidence, incomplete, input, invalid,
    project::{self, Files, json_bytes},
    wire,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

const MAX_SNAPSHOTS: usize = 16;
const MAX_INPUT: usize = 48 * 1024 * 1024;
const MAX_REGISTRY: u64 = 1024 * 1024;
const REQUEST: &str = "wc/avm-history-request/1";
const ROUTES: &str = "wc/avm-routes-request/1";

fn array<'a>(v: &'a Value, k: &str) -> Result<&'a [Value]> {
    v[k].as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| incomplete(format!("Missing {k} array")))
}

fn text<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| incomplete(format!("Missing {k}")))
}

fn hex_id(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

fn amount(v: &Value, k: &str) -> Result<u128> {
    wire::decimal(&v[k]).ok_or_else(|| incomplete(format!("Invalid {k} amount")))
}

fn currency(v: &Value) -> Result<u32> {
    v["currencyId"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| incomplete("Invalid currency ID"))
}

fn ordinary(m: &Value) -> bool {
    m["deploy"] == false && m["vmCredit"] == false && m["callback"].is_null()
}

fn address(v: &Value) -> Result<String> {
    let dapp = text(v, "dappId")?;
    let account = text(v, "accountId")?;
    if !hex_id(dapp) || !hex_id(account) {
        return Err(incomplete("Invalid AVM address"));
    }
    Ok(format!("{dapp}:{account}"))
}

#[derive(clap::Args)]
pub struct History {
    /// Require every snapshot to match the verified AVM project lock
    #[arg(long, required_unless_present = "target", conflicts_with = "target")]
    project: Option<PathBuf>,
    /// Inspect captures without consulting a local project
    #[arg(long, value_enum)]
    target: Option<Target>,
    /// Account event capture, or a block window with --routes
    #[arg(long)]
    snapshot: PathBuf,
    /// Export same-DApp calls from block windows or the selected event participants
    #[arg(long)]
    routes: bool,
    #[arg(long)]
    index_sha256: String,
    /// Another capture of the same kind in this network and project scope
    #[arg(long, num_args=2, value_names=["PATH","INDEX_SHA256"],action=clap::ArgAction::Append)]
    peer: Vec<String>,
    /// Check indexed AVM events against an existing block window. Repeat for more accounts
    #[arg(long, requires="routes", num_args=2, value_names=["PATH","INDEX_SHA256"],action=clap::ArgAction::Append)]
    event_source: Vec<String>,
    /// Require an indexed event on the producer, receiver or callback execution of this call
    #[arg(long, requires = "event_source", value_name = "MESSAGE_ID")]
    require_event_link: Vec<String>,
    /// Account bytes to check against an old image hash in the supplied blocks
    #[arg(long, num_args=2, value_names=["PATH","INDEX_SHA256"],action=clap::ArgAction::Append)]
    base: Vec<String>,
    /// Ordered SDK registry. No system minters are assumed by default
    #[arg(long)]
    system_minters: Option<PathBuf>,
    /// Require delivery of both this request and its matching callback. Repeat for more requests
    #[arg(long, value_name = "MESSAGE_ID")]
    require_callback: Vec<String>,
    /// Require both deliveries and compare the remote status and raw callback body digest
    #[arg(long, num_args=3, value_names=["MESSAGE_ID","STATUS","BODY_SHA256"],action=clap::ArgAction::Append)]
    expect_callback: Vec<String>,
    /// Compare ordered payments and their replies against a wc/avm-payments/1 file
    #[arg(long, value_name = "PATH")]
    expect_payments: Option<PathBuf>,
    /// Preserve the evidence and exit 5 if settlement remains unknown
    #[arg(long)]
    require_settlement: bool,
    #[arg(long)]
    out: PathBuf,
}

struct Snapshot {
    digest: String,
    facts: Value,
    files: Files,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ExpectedCallback {
    message_id: String,
    remote_status: u32,
    body_sha256: String,
}

impl ExpectedCallback {
    fn parse([message_id, status, body_sha256]: &[String; 3]) -> Result<Self> {
        let remote_status = status
            .parse::<u32>()
            .ok()
            .filter(|n| n.to_string() == *status)
            .ok_or_else(|| invalid("Expected a decimal u32 callback status"))?;
        Ok(Self {
            message_id: message_id.clone(),
            remote_status,
            body_sha256: body_sha256.clone(),
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    inspection: Option<inspect::Selection>,
    schema: String,
    captures: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    event_sources: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    require_event_link: Vec<String>,
    bases: Vec<String>,
    project_lock_sha256: Option<String>,
    system_minters_sha256: String,
    require_callback: Vec<String>,
    expect_callback: Vec<ExpectedCallback>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    payments_sha256: Option<String>,
    require_settlement: bool,
    parser: Value,
}

impl Request {
    fn check(&self) -> Result<()> {
        if let Some(sel) = &self.inspection {
            sel.validate()?;
            if self.schema != ROUTES
                || !self.bases.is_empty()
                || self.project_lock_sha256.is_some()
                || !self.event_sources.is_empty()
                || !self.require_callback.is_empty()
                || !self.expect_callback.is_empty()
                || self.require_settlement
                || self.payments_sha256.is_some()
            {
                return Err(invalid("Unexpected inspection options"));
            }
        }
        let mut ids = BTreeSet::new();
        if self.require_callback.len() + self.expect_callback.len() > 256
            || self
                .require_callback
                .iter()
                .chain(self.expect_callback.iter().map(|e| &e.message_id))
                .any(|id| !hex_id(id) || !ids.insert(id))
        {
            return Err(invalid("Expected at most 256 distinct request message IDs"));
        }
        if self.expect_callback.iter().any(|e| !hex_id(&e.body_sha256)) {
            return Err(invalid(
                "Expected the lowercase SHA-256 of the callback body",
            ));
        }
        let mut linked = BTreeSet::new();
        if (!self.event_sources.is_empty() && self.schema != ROUTES)
            || (!self.require_event_link.is_empty() && self.event_sources.is_empty())
            || self.require_event_link.len() > 256
            || self
                .require_event_link
                .iter()
                .any(|id| !hex_id(id) || !linked.insert(id))
        {
            return Err(invalid(
                "Expected event sources with --routes and at most 256 distinct event link IDs",
            ));
        }
        let n = self.captures.len() + self.bases.len() + self.event_sources.len();
        if !matches!(self.schema.as_str(), REQUEST | ROUTES)
            || self.captures.is_empty()
            || n > MAX_SNAPSHOTS
        {
            return Err(incomplete(
                "Expected 1 to 16 history inputs including bases",
            ));
        }
        let unique: BTreeSet<_> = self
            .captures
            .iter()
            .chain(&self.bases)
            .chain(&self.event_sources)
            .collect();
        if unique.len() != n {
            return Err(invalid("Duplicate capture or base index"));
        }
        Ok(())
    }
}

fn save(
    files: &mut Files,
    prefix: &str,
    ordinal: usize,
    root: &Path,
    expected: &str,
) -> Result<()> {
    let mut snapshot = evidence::verify_bundle(root, expected)?;
    snapshot.insert("index.json".into(), evidence::index_bytes(&snapshot)?);
    files.extend(
        snapshot
            .into_iter()
            .map(|(key, data)| (format!("{prefix}/{ordinal:03}/{key}"), data)),
    );
    if files.values().map(Vec::len).sum::<usize>() > MAX_INPUT || files.len() + 3 > 1024 {
        return Err(incomplete("History inputs exceed the bundle budget"));
    }
    Ok(())
}

pub fn run(args: History) -> Result<Value> {
    run_with(args, None)
}

fn run_with(args: History, inspection: Option<inspect::Selection>) -> Result<Value> {
    let mut files = Files::new();
    let lock = match (args.project, args.target) {
        (Some(root), None) if project::target(&project::load(&root)?)? == Target::Acki => {
            let bytes = json_bytes(&project::verify(&root)?);
            let lock = digest(&bytes);
            files.insert("project.lock.json".into(), bytes);
            Some(lock)
        }
        (None, Some(Target::Acki)) => None,
        _ => return Err(invalid("Choose an AVM project or --target acki-avm-v2")),
    };
    let minters = match args.system_minters {
        Some(path) => input::read(&path, MAX_REGISTRY)?,
        None => Vec::new(),
    };
    let payments_sha256 = if let Some(path) = args.expect_payments {
        let bytes = input::read(&path, payments::LIMIT)?;
        let sha = digest(&bytes);
        files.insert("payments.json".into(), bytes);
        Some(sha)
    } else {
        None
    };
    let mut req = Request {
        inspection,
        schema: if args.routes { ROUTES } else { REQUEST }.into(),
        captures: std::iter::once(args.index_sha256)
            .chain(args.peer.iter().skip(1).step_by(2).cloned())
            .collect(),
        event_sources: args
            .event_source
            .iter()
            .skip(1)
            .step_by(2)
            .cloned()
            .collect(),
        require_event_link: args.require_event_link,
        bases: args.base.iter().skip(1).step_by(2).cloned().collect(),
        project_lock_sha256: lock,
        system_minters_sha256: digest(&minters),
        require_callback: args.require_callback,
        expect_callback: args
            .expect_callback
            .as_chunks::<3>()
            .0
            .iter()
            .map(ExpectedCallback::parse)
            .collect::<Result<_>>()?,
        payments_sha256,
        require_settlement: args.require_settlement,
        parser: Value::Null,
    };
    req.check()?;
    files.insert("system-minters.txt".into(), minters);
    save(&mut files, "captures", 0, &args.snapshot, &req.captures[0])?;
    for (i, [path, index]) in args.peer.as_chunks::<2>().0.iter().enumerate() {
        save(&mut files, "captures", i + 1, Path::new(path), index)?;
    }
    for (i, [path, index]) in args.event_source.as_chunks::<2>().0.iter().enumerate() {
        save(&mut files, "events", i, Path::new(path), index)?;
    }
    for (i, [path, index]) in args.base.as_chunks::<2>().0.iter().enumerate() {
        save(&mut files, "bases", i, Path::new(path), index)?;
    }
    let parser = worker::Parser::load()?;
    req.parser = parser.identity.clone();
    files.insert("request.json".into(), json_bytes(&json!(&req)));
    let (mut report, history) = check(&files, &req, &parser)?;
    files.insert("history.json".into(), history);
    files.insert("report.json".into(), json_bytes(&report));
    report["indexSha256"] = json!(evidence::write_bundle(&args.out, &files)?);
    Ok(report)
}

fn restore(
    files: &Files,
    prefix: &str,
    ids: &[String],
    remaining: &mut usize,
) -> Result<Vec<Snapshot>> {
    ids.iter()
        .enumerate()
        .map(|(i, id)| {
            let prefix = format!("{prefix}/{i:03}/");
            let mut raw: Files = files
                .iter()
                .filter_map(|(name, data)| {
                    name.strip_prefix(&prefix)
                        .map(|p| (p.to_owned(), data.clone()))
                })
                .collect();
            *remaining = remaining
                .checked_sub(raw.len())
                .ok_or_else(|| incomplete("Missing nested input"))?;
            let index = raw
                .remove("index.json")
                .ok_or_else(|| incomplete("Snapshot index missing"))?;
            if digest(&index) != *id || evidence::index_bytes(&raw)? != index {
                return Err(incomplete("Nested capture index differs"));
            }
            let facts = acquire::reconstruct(&raw)?;
            Ok(Snapshot {
                digest: id.clone(),
                facts,
                files: raw,
            })
        })
        .collect()
}

// Compare only delivered pairs in operator order. A gap ends the matching prefix,
// but cannot hide a later contradiction on another independently identified pair.
fn callbacks(
    links: &Value,
    required: &[String],
    expected: &[ExpectedCallback],
    gaps: &mut Vec<Value>,
) -> Result<(Value, usize)> {
    let calls = array(links, "calls")?;
    let mut first = Value::Null;
    let mut prefix = 0;
    for (id, expectation) in required.iter().map(|id| (id, None)).chain(
        expected
            .iter()
            .enumerate()
            .map(|(i, e)| (&e.message_id, Some((i, e)))),
    ) {
        let Some((index, call)) = calls.iter().enumerate().find(|(_, call)| {
            call["messageId"] == *id && call["callback"]["bothDelivered"] == true
        }) else {
            gaps.push(json!({"code":"REQUIRED_CALLBACK_UNOBSERVED","messageId":id}));
            continue;
        };
        let Some((i, e)) = expectation else { continue };
        let reply = &call["callback"];
        let fields = [
            ("remoteStatus", json!(e.remote_status)),
            ("bodySha256", json!(e.body_sha256)),
        ];
        if let Some((field, value)) = fields.into_iter().find(|(k, v)| reply[*k] != *v) {
            if first.is_null() {
                first = json!({"expectation":i,"messageId":id,"callbackId":reply["messageId"],
                    "path":format!("/findings/links/calls/{index}/callback/{field}"),
                    "expected":value,"observed":reply[field],"evidence":reply["evidence"]});
            }
        } else if prefix == i {
            prefix += 1;
        }
    }
    Ok((first, prefix))
}

fn has_participant(block: &Value, receivers: &[Value]) -> Result<bool> {
    Ok(array(block, "incoming")?
        .iter()
        .any(|m| receivers.contains(&m["destination"]))
        || array(block, "queueInternal")?
            .iter()
            .any(|m| receivers.contains(&m["source"]) || receivers.contains(&m["destination"])))
}

fn check(files: &Files, req: &Request, parser: &worker::Parser) -> Result<(Value, Vec<u8>)> {
    req.check()?;
    if req.parser != parser.identity {
        return Err(Problem(
            5,
            "HISTORY_TOOL_MISMATCH",
            "History parser differs from the recorded build".into(),
        ));
    }
    let mut remaining = files.len();
    let captures = restore(files, "captures", &req.captures, &mut remaining)?;
    let events = restore(files, "events", &req.event_sources, &mut remaining)?;
    let bases = restore(files, "bases", &req.bases, &mut remaining)?;
    let minters = files
        .get("system-minters.txt")
        .ok_or_else(|| incomplete("Missing system minters"))?;
    if minters.len() as u64 > MAX_REGISTRY || digest(minters) != req.system_minters_sha256 {
        return Err(incomplete("System minter registry differs"));
    }
    let lock = &captures[0].facts["projectLockSha256"];
    let binding = if let Some(expected) = &req.project_lock_sha256 {
        let bytes = files
            .get("project.lock.json")
            .ok_or_else(|| incomplete("Missing project lock"))?;
        if &digest(bytes) != expected
            || wire::parse(bytes)?["schema"] != "wc/lock/1"
            || lock != expected
        {
            return Err(invalid("Capture and project locks differ"));
        }
        "lock-digest"
    } else if lock.is_null() {
        "unbound"
    } else {
        "recorded-only"
    };
    let payments = match (&req.payments_sha256, files.get("payments.json")) {
        (None, None) => None,
        (Some(sha), Some(bytes))
            if bytes.len() as u64 <= payments::LIMIT && digest(bytes) == *sha =>
        {
            Some(payments::parse(bytes, &captures[0].facts)?)
        }
        _ => return Err(incomplete("Payment expectations differ")),
    };
    if remaining
        != 2 + usize::from(req.project_lock_sha256.is_some()) + usize::from(payments.is_some())
        || files.get("request.json") != Some(&json_bytes(&json!(req)))
    {
        return Err(incomplete("Unexpected history inputs"));
    }

    let mode = if req.schema == ROUTES {
        stage::Mode::Routes
    } else {
        stage::Mode::History
    };
    let mut staged = stage::stage(&captures, &bases, minters, mode)?;
    if !events.is_empty() {
        stage::include_events(&mut staged, &events, minters)?;
    }
    let history = parser.check(&staged)?;
    validate::validate(&staged, &history)?;
    if let Some(sel) = &req.inspection {
        return inspect::report(sel, &captures, history, &req.parser);
    }
    build_report(req, &captures[0].facts, binding, history, payments.as_ref())
}

fn build_report(
    req: &Request,
    primary: &Value,
    binding: &str,
    history: Value,
    payments: Option<&Value>,
) -> Result<(Value, Vec<u8>)> {
    let export = req.schema == ROUTES;
    let window = primary["anchor"] == "block-window";
    let links = links::analyze(&history)?;
    let ledger = ledger::analyze(&history)?;
    let blocks = history["blockAssertions"]
        .as_array()
        .ok_or_else(|| incomplete("Missing blocks"))?;
    let missing = history["missingMessageLinks"]
        .as_u64()
        .ok_or_else(|| incomplete("Missing event coverage"))?;
    let mut gaps = vec![];
    let indexed: BTreeSet<_> = array(&history, "checked")?
        .iter()
        .map(|r| text(r, "block"))
        .collect::<Result<_>>()?;
    let receivers = array(&history["source"], "receivers")?;
    for block in blocks {
        if !window
            && !indexed.contains(text(block, "blockId")?)
            && !has_participant(block, receivers)?
        {
            gaps.push(json!({"code":"BLOCK_WITHOUT_PARTICIPANT","block":block["blockId"]}));
        }
    }
    if !window && indexed.is_empty() {
        gaps.push(json!({"code":"NO_INDEXED_EVENT"}));
    }
    if missing > 0 {
        gaps.push(json!({"code":"EVENT_MESSAGE_NOT_FOUND","count":missing}));
    }
    let (mut difference, prefix) = callbacks(
        &links,
        &req.require_callback,
        &req.expect_callback,
        &mut gaps,
    )?;
    // The block part supplies a routing view identifier and aggregate economics.
    // Neither contains a trusted active partition map or per-call meter.
    if req.require_settlement {
        if !array(&links, "calls")?
            .iter()
            .any(|call| call["deploy"] == false)
        {
            gaps.push(json!({"code":"ORDINARY_CALL_UNOBSERVED"}));
        }
        if links["counts"]["gaps"] != 0 {
            gaps.push(json!({"code":"INCOMPLETE_MESSAGE_PATHS","count":links["counts"]["gaps"]}));
        }
        if ledger["counts"]["gaps"] != 0 {
            gaps.push(
                json!({"code":"INCOMPLETE_ACCOUNT_EVIDENCE","count":ledger["counts"]["gaps"]}),
            );
        }
        for code in [
            "ACTIVE_ROUTING_UNVERIFIED",
            "PER_CALL_METER_UNAVAILABLE",
            "TERMINAL_STATE_UNVERIFIED",
            "FINALITY_UNVERIFIED",
        ] {
            gaps.push(json!({"code":code}));
        }
    }
    let mut findings = json!({"links":links, "ledger":ledger});
    if let Some(expected) = payments {
        let (result, mismatch) = payments::compare(expected, &findings, blocks, &mut gaps)?;
        if difference.is_null() && !mismatch.is_null() {
            difference = mismatch;
        }
        findings["payments"] = result;
        findings["payments"]["expectationsSha256"] = json!(req.payments_sha256);
    }
    if export {
        let mut routes = routes::export(blocks, &links)?;
        routes["selection"] = json!(if !req.event_sources.is_empty() {
            "block-window-with-events"
        } else if window {
            "block-window"
        } else {
            "account-events"
        });
        if array(&routes, "cases")?.is_empty() {
            gaps.push(json!({"code":"NO_REPLAYABLE_ROUTE"}));
        }
        if !req.event_sources.is_empty() {
            findings["eventLinks"] = event_links::analyze(
                &history,
                &findings,
                &routes,
                &req.require_event_link,
                &mut gaps,
            )?;
        }
        findings["routes"] = routes;
    }
    let history_bytes = json_bytes(&history);
    let exit = if !difference.is_null() {
        4
    } else if gaps.is_empty() {
        0
    } else {
        5
    };
    let report = json!({
        "schema":if export {"wc/avm-routes/1"} else {"wc/avm-history/1"},
        "operation":"history","target":"acki-avm-v2",
        "projectLockSha256":primary["projectLockSha256"],"projectBinding":binding,
        "historySha256":digest(&history_bytes),"parser":req.parser,
        "network":primary["network"],"genesis":primary["genesis"],
        "genesisTrust":"configured","anchor":"unverified","attestation":"unverified",
        "inclusion":"relative-to-supplied-block-id","finality":"unverified","settlement":"unknown",
        "historicalEligible":false,"runtimeAdmission":"not-run","implementationEquivalence":"not-proved",
        "coverage":{"captures":req.captures.len()+req.event_sources.len(),"bases":req.bases.len(),"blocks":blocks.len(),
            "events":history["source"]["indexed"], "missingMessageLinks":missing,
            "additionalBlocks":blocks.len()-indexed.len(),
            "sdkConfigMatches":blocks.iter().filter(|b|b["matchesSdkConfig"]==true).count()},
        "findings":findings, "gaps":gaps,
        "requireCallback":req.require_callback, "expectCallback":req.expect_callback,
        "matchedCallbackPrefix":prefix,"firstMismatch":difference,
        "requireSettlement":req.require_settlement, "exit":exit
    });
    // The bundle must be readable by the same bounded checker after serialization.
    wire::parse(&history_bytes)?;
    wire::parse(&json_bytes(&report))?;
    Ok((report, history_bytes))
}

pub fn audit(root: &Path, expected: &str, journal: Option<&Path>) -> Result<Value> {
    let mut files = evidence::verify_bundle(root, expected)?;
    let saved = files
        .remove("report.json")
        .ok_or_else(|| incomplete("Missing history report"))?;
    let history = files
        .remove("history.json")
        .ok_or_else(|| incomplete("Missing SDK report"))?;
    let input = files
        .get("request.json")
        .ok_or_else(|| incomplete("Missing history request"))?;
    let req: Request = serde_json::from_value(wire::parse(input)?)
        .map_err(|_| incomplete("Invalid history request"))?;
    if files.values().map(Vec::len).sum::<usize>() - input.len() > MAX_INPUT {
        return Err(incomplete("History inputs exceed the bundle budget"));
    }
    let (mut report, replayed) = check(&files, &req, &worker::Parser::load()?)?;
    if history != replayed || saved != json_bytes(&report) {
        return Err(Problem(
            5,
            "HISTORY_REPLAY_MISMATCH",
            "Recomputed evidence differs from the stored result".into(),
        ));
    }
    report["operation"] = json!("audit");
    report["indexSha256"] = json!(expected);
    if let Some(path) = journal {
        if req.inspection.is_some() {
            return Err(invalid("Route journals require a routes report"));
        }
        return journal::audit(&report, &input::read(path, input::BYTE_LIMIT)?);
    }
    Ok(report)
}
