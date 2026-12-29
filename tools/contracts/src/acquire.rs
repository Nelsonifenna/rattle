//! Capture and binding share the same allowlisted request builder. Binding is offline.
use crate::{
    Problem, Result, Target, adapters, digest, evidence, incomplete, input, invalid, project::*,
    wire,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    path::PathBuf,
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};

mod blocks;
mod events;

#[derive(clap::Args)]
pub struct Capture {
    /// Select a reader without a project
    #[arg(long, required_unless_present = "project", conflicts_with = "project")]
    target: Option<Target>,
    /// Use the target and input lock of this project
    #[arg(long)]
    project: Option<PathBuf>,
    #[arg(long)]
    network: String,
    #[arg(
        long,
        required_unless_present = "block_count",
        conflicts_with = "block_count"
    )]
    account: Option<String>,
    #[arg(long)]
    endpoint: String,
    #[arg(long)]
    block: Option<String>,
    /// Network discriminator for the AVM reader
    #[arg(long)]
    genesis: Option<String>,
    #[arg(long, default_value = "")]
    prefix_base64: String,
    /// Read indexed AVM events for this address, optionally within a time window
    #[arg(long)]
    events: bool,
    /// Preserve GraphQL block data and all 16 leaves for each indexed block
    #[arg(long, requires = "events")]
    event_blocks: bool,
    /// Also capture this AVM block ID when the participant has no indexed event there
    #[arg(long, requires = "event_blocks", value_name = "BLOCK_ID")]
    include_block: Vec<String>,
    /// First included AVM event time in Unix seconds
    #[arg(long, requires_all = ["events", "event_to"])]
    event_from: Option<u32>,
    /// Last included AVM event time in Unix seconds
    #[arg(long, requires_all = ["events", "event_from"])]
    event_to: Option<u32>,
    /// Read 1–256 AVM blocks across all threads without an account lookup
    #[arg(long, requires_all = ["before", "genesis"],
        conflicts_with_all = ["block", "events", "prefix_base64"])]
    block_count: Option<u32>,
    /// Exclusive upper time bound for the AVM block window, in Unix seconds
    #[arg(long, requires = "block_count")]
    before: Option<u32>,
    #[arg(long)]
    out: PathBuf,
}
#[derive(clap::Args)]
pub struct Bind {
    #[arg(long, default_value = ".")]
    project: PathBuf,
    #[arg(long)]
    snapshot: PathBuf,
    #[arg(long)]
    index_sha256: String,
    #[arg(long)]
    wasm: Option<PathBuf>,
}
fn text<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v.get(k)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| incomplete(format!("Missing {k}")))
}
fn decode(s: &str) -> Result<Vec<u8>> {
    STANDARD.decode(s).map_err(|_| incomplete("Invalid base64"))
}
fn height_hash(s: &str) -> Result<()> {
    if s.len() > 44
        || bs58::decode(s)
            .into_vec()
            .ok()
            .is_none_or(|b| b.len() != 32)
    {
        return Err(incomplete("Invalid block hash"));
    }
    Ok(())
}
fn shard(config: &Value, account: &str) -> Result<u64> {
    let layout = &config["shard_layout"];
    let v = layout
        .get("V2")
        .or_else(|| layout.get("V3"))
        .ok_or_else(|| incomplete("Unsupported shard layout"))?;
    let ids = v["shard_ids"]
        .as_array()
        .ok_or_else(|| incomplete("Missing shard IDs"))?;
    let bounds = v["boundary_accounts"]
        .as_array()
        .ok_or_else(|| incomplete("Missing boundaries"))?
        .iter()
        .map(Value::as_str)
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| incomplete("Invalid boundary"))?;
    if ids.len() != bounds.len() + 1
        || bounds.windows(2).any(|p| p[0] >= p[1])
        || ids
            .iter()
            .filter_map(Value::as_u64)
            .collect::<BTreeSet<_>>()
            .len()
            != ids.len()
    {
        return Err(incomplete("Ambiguous shard layout"));
    }
    ids[bounds.partition_point(|b| *b <= account)]
        .as_u64()
        .ok_or_else(|| incomplete("Invalid shard"))
}
fn endpoint(s: &str) -> Result<()> {
    let rest = s
        .strip_prefix("https://")
        .or_else(|| {
            s.strip_prefix("http://")
                .filter(|p| matches!(p.split([':', '/']).next(), Some("localhost" | "127.0.0.1")))
        })
        .ok_or_else(|| invalid("Use a public HTTPS read endpoint or local test server"))?;
    let authority = rest.strip_suffix('/').unwrap_or(rest);
    let (host, port) = authority
        .split_once(':')
        .map_or((authority, None), |(host, port)| (host, Some(port)));
    if host.is_empty()
        || host.split('.').any(|label| {
            label.is_empty()
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
        || port.is_some_and(|p| {
            p.parse::<u16>()
                .ok()
                .is_none_or(|n| n == 0 || n.to_string() != p)
        })
        || rest.is_empty()
        || rest.starts_with('/')
        || rest.contains(['@', '?', '#', '\\', '%'])
        || !rest.bytes().all(|c| c.is_ascii_graphic())
        || rest.len() > 512
    {
        return Err(invalid("Expected a credential-free endpoint"));
    }
    Ok(())
}
fn fetch(url: &str, request: &Value) -> Result<(u16, Vec<u8>)> {
    let mut cmd = Command::new("/usr/bin/curl");
    cmd.env_clear()
        .args([
            "-q",
            "--globoff",
            "--proto",
            "=https,http",
            "--silent",
            "--show-error",
            "--write-out",
            "%{http_code}",
            "--max-filesize",
            "16777216",
            "--max-time",
            "12",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    if !request.is_null() {
        cmd.args([
            "--header",
            "content-type: application/json",
            "--data-binary",
        ])
        .arg(request.to_string());
    }
    let result = cmd.arg("--url").arg(url).output().map_err(io)?;
    if !result.status.success() {
        return Err(Problem(
            5,
            "READ_UNAVAILABLE",
            format!("Provider request failed ({})", result.status),
        ));
    }
    let mut raw = result.stdout;
    let end = raw.len().saturating_sub(3);
    let status = std::str::from_utf8(&raw[end..])
        .ok()
        .and_then(|code| code.parse().ok())
        .ok_or_else(|| incomplete("Missing HTTP response code"))?;
    raw.truncate(end);
    Ok((status, raw))
}
struct Reader<'a> {
    files: Files,
    saved: Option<&'a Files>,
    calls: usize,
    total: usize,
    endpoint: String,
}
impl Reader<'_> {
    fn exchange(&mut self, url: &str, request: Value) -> Result<Value> {
        if self.calls >= 64 {
            return Err(incomplete("Provider call limit"));
        }
        let seq = self.calls;
        self.calls += 1;
        let req = format!("rpc/{seq:03}.request.json");
        let res = format!("rpc/{seq:03}.response.json");
        let envelope = json!({"url":url,"body":request});
        let bytes = json_bytes(&envelope);
        let status_file = format!("rpc/{seq:03}.status");
        let (status, raw) = if let Some(files) = self.saved {
            if files.get(&req) != Some(&bytes) {
                return Err(incomplete(format!("Request {seq} differs")));
            }
            let status = match files.get(&status_file).map(Vec::as_slice) {
                None => 200,
                Some(b"404") => 404,
                Some(_) => return Err(incomplete("Unexpected saved HTTP response code")),
            };
            (
                status,
                files
                    .get(&res)
                    .ok_or_else(|| incomplete(format!("Missing response {seq}")))?
                    .clone(),
            )
        } else {
            fetch(url, &request)?
        };
        self.total += raw.len() + bytes.len();
        if self.total > 40 * 1024 * 1024 {
            return Err(incomplete("Capture storage limit"));
        }
        if status != 200 && !(status == 404 && request.is_null()) {
            return Err(Problem(
                5,
                "READ_UNAVAILABLE",
                format!("Provider returned HTTP {status}"),
            ));
        }
        let doc = wire::provider(&raw)?;
        if status == 404 {
            if doc["code"] != "account_not_found" || doc.get("boc").is_some() {
                return Err(incomplete("Unexpected account reader 404"));
            }
            self.files.insert(status_file, b"404".to_vec());
        }
        if crate::capture::forbidden(&doc) {
            return Err(incomplete("Sensitive provider field"));
        }
        self.files.insert(req, bytes);
        self.files.insert(res, raw);
        Ok(doc)
    }
    fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.calls;
        let response = self.exchange(
            &self.endpoint.clone(),
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )?;
        if response["id"] != id || response["jsonrpc"] != "2.0" {
            return Err(incomplete("RPC response identity mismatch"));
        }
        let cause = &response["error"]["cause"];
        if method == "query"
            && params["request_type"] == "view_code"
            && response.get("result").is_none()
            && cause["name"] == "NO_CONTRACT_CODE"
            && cause["info"]["contract_account_id"] == params["account_id"]
            && cause["info"]["block_hash"] == params["block_id"]
        {
            return Ok(json!({"block_hash":params["block_id"],"no_code":true}));
        }
        if response.get("error").is_some()
            || response["result"].is_null()
            || response["result"].get("no_code").is_some()
        {
            return Err(incomplete(format!("RPC {method} returned no result")));
        }
        Ok(response["result"].clone())
    }
    fn query(&mut self, block: &str, mut params: Value) -> Result<Value> {
        params["block_id"] = json!(block);
        let v = self.rpc("query", params)?;
        if text(&v, "block_hash")? != block {
            return Err(incomplete("Cross-block query response"));
        }
        Ok(v)
    }
    fn acki(&mut self, meta: &Value) -> Result<Value> {
        let (dapp, account) = text(meta, "account")?
            .split_once(':')
            .ok_or_else(|| invalid("Expected DAPP:ACCOUNT"))?;
        if [dapp, account].iter().any(|s| {
            s.len() != 64
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        }) {
            return Err(invalid("Expected two lowercase 32-byte IDs"));
        }
        let genesis = avm_genesis(meta)?;
        let window = events::window(meta)?;
        let included = events::requested(meta)?;
        let url = format!(
            "{}/v2/account?account_id={account}&dapp_id={dapp}",
            self.endpoint.trim_end_matches('/')
        );
        let result = self.exchange(&url, Value::Null)?;
        let mut snapshot = if self.files.contains_key("rpc/000.status") {
            json!({"anchor":"latest-only","genesis":genesis,"genesisTrust":"configured","block":null,
                "account":null,"codeHash":null,"algorithm":"BLAKE3","route":null,"shard":null,
                "state":"no-observation","readerStatus":404})
        } else {
            let payload = decode(text(&result, "boc")?)?;
            let mut readback = adapters::acki::readback(&payload, account)?;
            if readback["route"] == "acki-tvm" {
                readback["gap"] = json!("TVM execution unavailable")
            }
            json!({"anchor":"latest-only","genesis":genesis,"genesisTrust":"configured","block":null,"account":readback,
            "codeHash":readback["codeHash"],"algorithm":"BLAKE3","route":readback["route"],"shard":null,"state":"account-readback"})
        };
        if meta["events"] == true {
            snapshot["events"] = self.events(
                dapp,
                account,
                meta["eventBlocks"] == true,
                window,
                &included,
            )?;
        }
        Ok(snapshot)
    }
    fn near(&mut self, meta: &Value) -> Result<Value> {
        let account = text(meta, "account")?;
        if !(2..=64).contains(&account.len())
            || account.split(['.', '-', '_']).any(str::is_empty)
            || !account
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
        {
            return Err(invalid("Invalid NEAR account ID"));
        }
        let block = text(meta, "block")?;
        let selector = if block == "final" {
            json!({"finality":"final"})
        } else {
            height_hash(block)?;
            json!({"block_id":block})
        };
        let prefix = meta["prefix"]
            .as_str()
            .ok_or_else(|| invalid("Missing prefix"))?;
        let key_space = decode(prefix)?;
        let config = self.rpc("EXPERIMENTAL_genesis_config", json!([]))?;
        if text(&config, "chain_id")? != text(meta, "network")? {
            return Err(incomplete("Chain ID differs"));
        }
        let height = config["genesis_height"]
            .as_u64()
            .ok_or_else(|| incomplete("Genesis height missing"))?;
        let genesis = self.rpc("block", json!({"block_id":height}))?;
        let genesis_id = text(&genesis["header"], "hash")?;
        height_hash(genesis_id)?;
        if genesis["header"]["height"] != height
            || meta["genesis"].as_str().is_some_and(|s| s != genesis_id)
        {
            return Err(incomplete("Genesis reference differs"));
        }
        let target = self.rpc("block", selector)?;
        let b = text(&target["header"], "hash")?;
        height_hash(b)?;
        if block != "final" && b != block {
            return Err(incomplete("Block hash differs"));
        }
        let protocol = self.rpc("EXPERIMENTAL_protocol_config", json!({"block_id":b}))?;
        if protocol.get("block_hash").is_some_and(|x| x != b) {
            return Err(incomplete("Protocol config refers to another block"));
        }
        let version = protocol["protocol_version"]
            .as_u64()
            .ok_or_else(|| incomplete("Missing protocol version"))?;
        let reference = self.query(
            b,
            json!({"request_type":"view_account","account_id":account}),
        )?;
        let shard_id = shard(&protocol, account)?;
        if reference.get("shard_id").is_some_and(|s| s != shard_id)
            || reference["block_height"] != target["header"]["height"]
            || protocol["chain_id"] != config["chain_id"]
            || protocol["genesis_height"] != height
        {
            return Err(incomplete("Shard, height or network differs"));
        }
        let global_hash = reference["global_contract_hash"].as_str();
        let global_account = reference["global_contract_account_id"].as_str();
        if global_hash.is_some() && global_account.is_some() {
            return Err(incomplete("Conflicting global code references"));
        }
        let local = reference["code_hash"].as_str();
        let zero = "11111111111111111111111111111111";
        if (global_hash.is_some() || global_account.is_some()) && local != Some(zero) {
            return Err(incomplete("Conflicting local and global references"));
        }
        let mut code = Value::Null;
        let kind;
        if global_hash.is_some() || global_account.is_some() || local.is_some_and(|h| h != zero) {
            let view = self.query(b, json!({"request_type":"view_code","account_id":account}))?;
            let bytes = decode(text(&view, "code_base64")?)?;
            let hash = bs58::encode(Sha256::digest(&bytes)).into_string();
            if text(&view, "hash")? != hash {
                return Err(incomplete("Executing code hash differs"));
            }
            let extra = if let Some(h) = global_hash {
                kind = "global-hash";
                if h != hash {
                    return Err(incomplete("Global hash differs"));
                }
                Some(json!({"request_type":"view_global_contract_code","code_hash":h}))
            } else if let Some(publisher) = global_account {
                kind = "global-account";
                Some(
                    json!({"request_type":"view_global_contract_code_by_account_id","account_id":publisher}),
                )
            } else {
                kind = "local";
                if local != Some(&hash) {
                    return Err(incomplete("Local hash differs"));
                }
                None
            };
            if let Some(request) = extra {
                let global = self.query(b, request)?;
                if text(&global, "hash")? != hash || decode(text(&global, "code_base64")?)? != bytes
                {
                    return Err(incomplete("Executing and global bytes disagree"));
                }
            }
            self.files.insert("code.wasm".into(), bytes);
            code = json!(hash);
        } else {
            let view = self.query(b, json!({"request_type":"view_code","account_id":account}))?;
            if local != Some(zero) || view["no_code"] != true {
                return Err(incomplete(
                    "No code requires a pinned NO_CONTRACT_CODE response",
                ));
            }
            kind = "none";
        }
        let mut cursor: Option<String> = None;
        let mut keys = BTreeSet::new();
        let mut pages = 0;
        loop {
            let mut query = json!({"request_type":"view_state","account_id":account,"prefix_base64":prefix,"limit":512});
            if let Some(key) = &cursor {
                query["after_key_base64"] = json!(key)
            }
            let page = self.query(b, query)?;
            pages += 1;
            let rows = page["values"]
                .as_array()
                .ok_or_else(|| incomplete("Missing state page"))?;
            if rows.len() > 512 {
                return Err(incomplete("State page exceeds limit"));
            }
            let mut tail = None;
            for row in rows {
                let k = row["key"]
                    .as_str()
                    .ok_or_else(|| incomplete("Missing state key"))?;
                let key = decode(k)?;
                if !key.starts_with(&key_space) || !keys.insert(key) {
                    return Err(incomplete("Out-of-prefix or duplicate key"));
                }
                decode(
                    row["value"]
                        .as_str()
                        .ok_or_else(|| incomplete("Missing state value"))?,
                )?;
                tail = Some(k);
            }
            if page["last_key"].is_null() {
                break;
            }
            let last = text(&page, "last_key")?;
            if tail != Some(last) || cursor.as_deref() == Some(last) {
                return Err(incomplete("Non-progressing state cursor"));
            }
            cursor = Some(last.to_owned());
        }
        Ok(
            json!({"anchor":"block-pinned","genesis":genesis_id,"block":b,"shard":shard_id,
            "protocol":version,"reference":kind,"codeHash":code,"algorithm":"base58-sha256",
            "state":{"prefix":prefix,"pages":pages,"keys":keys.len(),"completeForPrefix":true},"exactHistoricalRuntime":false}),
        )
    }
}

fn avm_genesis(meta: &Value) -> Result<&str> {
    let genesis = text(meta, "genesis")?;
    if genesis.len() > 128
        || !genesis
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-:".contains(&b))
    {
        return Err(invalid("Expected an AVM network discriminator"));
    }
    Ok(genesis)
}

fn collect(meta: &Value, saved: Option<&Files>) -> Result<(Value, Files)> {
    if meta["schema"] != "wc/snapshot-request/1"
        || text(meta, "observedAt")?.parse::<u64>().is_err()
    {
        return Err(incomplete("Invalid capture metadata"));
    }
    if ["events", "eventBlocks"]
        .iter()
        .any(|key| meta.get(key).is_some_and(|v| !v.is_boolean()))
        || meta["eventBlocks"] == true && meta["events"] != true
        || meta["events"] == true && meta["target"] != "acki-avm-v2"
        || meta.get("includeBlocks").is_some() && meta["eventBlocks"] != true
        || meta.get("eventWindow").is_some() && meta["events"] != true
    {
        return Err(invalid("Event reads require an AVM account and --events"));
    }
    let base = text(meta, "endpoint")?;
    if let Some(lock) = meta.get("projectLockSha256")
        && !lock.as_str().is_some_and(events::hash)
    {
        return Err(invalid("Invalid project lock digest"));
    }
    endpoint(base)?;
    let network = text(meta, "network")?;
    if network.len() > 128
        || !network
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err(invalid("Expected a network name"));
    }
    let mut r = Reader {
        files: Files::new(),
        saved,
        calls: 0,
        total: 0,
        endpoint: base.to_owned(),
    };
    if meta.get("blockWindow").is_some() {
        let result = r.window(meta)?;
        r.files.insert("request.json".into(), json_bytes(meta));
        r.files.insert("snapshot.json".into(), json_bytes(&result));
        return Ok((result, r.files));
    }
    let mut result = match text(meta, "target")? {
        "near-wasm-v1" => r.near(meta)?,
        "acki-avm-v2" => {
            if meta["block"] != "latest" || meta["prefix"] != "" {
                return Err(invalid("AVM account reads are latest-only"));
            }
            r.acki(meta)?
        }
        _ => return Err(invalid("Unknown target")),
    };
    result["schema"] = json!("wc/snapshot/1");
    for key in ["target", "network", "endpoint", "observedAt"] {
        result[key] = meta[key].clone()
    }
    if let Some(lock) = meta.get("projectLockSha256") {
        result["projectLockSha256"] = lock.clone();
    }
    result["receiver"] = meta["account"].clone();
    result["trust"] = json!({"source":"provider","inclusion":"unchecked","finality":"unchecked","queries":r.calls,
        "facts":{"account":"provider","state":"provider","codeHash":"provider","block":"provider","protocol":"provider"},
        "trustRoot":base});
    result["adapter"] = json!(if meta["target"] == "near-wasm-v1" {
        "near-jsonrpc/2.0"
    } else {
        "block-manager/v2"
    });
    result["historicalEligible"] = json!(false);
    r.files.insert("request.json".into(), json_bytes(meta));
    r.files.insert("snapshot.json".into(), json_bytes(&result));
    Ok((result, r.files))
}
pub fn capture(a: Capture) -> Result<Value> {
    capture_with(a, false)
}

fn capture_with(a: Capture, allow_short: bool) -> Result<Value> {
    let (reader, lock) = match (&a.project, a.target) {
        (Some(root), None) => {
            let lock = verify(root)?;
            (target(&load(root)?)?, Some(digest(&json_bytes(&lock))))
        }
        (None, Some(reader)) => (reader, None),
        _ => return Err(invalid("Choose --project or --target")),
    };
    let clock = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| incomplete("Clock unavailable"))?;
    let block = a.block.unwrap_or_else(|| {
        if a.block_count.is_some() {
            return "window".into();
        }
        if reader == Target::Near {
            "final".into()
        } else {
            "latest".into()
        }
    });
    let mut meta = json!({"schema":"wc/snapshot-request/1","endpoint":a.endpoint,"network":a.network,
        "account":a.account,"target":id(reader),"block":block,"genesis":a.genesis,
        "prefix":a.prefix_base64,"observedAt":clock.as_secs().to_string()});
    if let Some(lock) = lock {
        meta["projectLockSha256"] = json!(lock);
    }
    if let (Some(count), Some(before)) = (a.block_count, a.before) {
        meta["blockWindow"] = if allow_short {
            json!({"limit":count,"before":before})
        } else {
            json!({"count":count,"before":before})
        };
    }
    if let (Some(from), Some(to)) = (a.event_from, a.event_to) {
        meta["eventWindow"] = json!({"from":from,"to":to});
    }
    if a.events {
        meta["events"] = json!(true);
        meta["eventBlocks"] = json!(a.event_blocks);
    }
    if !a.include_block.is_empty() {
        meta["includeBlocks"] = json!(a.include_block);
    }
    let (result, files) = collect(&meta, None)?;
    let index = evidence::write_bundle(&a.out, &files)?;
    let exit = if result["state"] == "no-observation" {
        5
    } else {
        0
    };
    Ok(json!({"operation":"capture","exit":exit,"snapshot":result,"indexSha256":index}))
}

pub fn bind(args: Bind) -> Result<Value> {
    binding(&args).map(|(report, _)| report)
}
fn restore(path: &std::path::Path, index: &str) -> Result<(Value, Files)> {
    let raw = evidence::verify_bundle(path, index)?;
    Ok((reconstruct(&raw)?, raw))
}

/// Reissue every read against saved bytes only, including the original query and status.
pub(crate) fn reconstruct(raw: &Files) -> Result<Value> {
    let meta = wire::parse(
        raw.get("request.json")
            .ok_or_else(|| incomplete("Capture request missing"))?,
    )?;
    let (result, files) = collect(&meta, Some(raw))?;
    if &files != raw {
        return Err(incomplete("Saved files differ from reconstructed capture"));
    }
    Ok(result)
}

pub fn events_report(path: &std::path::Path, index: &str) -> Result<Value> {
    let (result, _) = restore(path, index)?;
    if result["target"] != "acki-avm-v2" || result["events"].is_null() {
        return Err(incomplete("Expected an AVM snapshot with --events"));
    }
    Ok(
        json!({"operation":"audit","findings":result,"indexSha256":index,"runtimeAdmission":"not-run"}),
    )
}

fn binding(args: &Bind) -> Result<(Value, Files)> {
    let (result, raw) = restore(&args.snapshot, &args.index_sha256)?;
    if result["anchor"] == "block-window" {
        return Err(invalid("Binding requires an account snapshot"));
    }
    let project = load(&args.project)?;
    let lock = verify(&args.project)?;
    if result
        .get("projectLockSha256")
        .is_some_and(|id| id != &digest(&json_bytes(&lock)))
    {
        return Err(invalid("Snapshot belongs to a different project lock"));
    }
    if project["target"] != result["target"] {
        return Err(invalid("Project and provider targets differ"));
    }
    let path = args
        .wasm
        .clone()
        .unwrap_or_else(|| args.project.join("artifacts/contract.wasm"));
    let bytes = input::read(&path, input::BYTE_LIMIT)?;
    let sha = digest(&bytes);
    if project["wasmSha256"].as_str().is_some_and(|s| s != sha) {
        return Err(invalid("Wasm differs from attached artifact"));
    }
    crate::wasm::inventory(&bytes)?;
    let binding = match target(&project)? {
        Target::Near if raw.get("code.wasm") == Some(&bytes) => "exact-bytes",
        Target::Acki if result["codeHash"] == blake3::hash(&bytes).to_hex().as_str() => {
            "hash-match"
        }
        _ if result["codeHash"].is_null() => "unknown",
        _ => "different",
    };
    let exit = if matches!(binding, "different" | "unknown") {
        5
    } else {
        0
    };
    Ok((
        json!({"operation":"bind","exit":exit,"snapshot":result,"indexSha256":args.index_sha256,
        "artifactSha256":sha,"codeBinding":binding,"interfaceBinding":"unknown","sourceBinding":"missing",
        "runtimeAdmission":"not-run","deployedEligible":false,"historicalEligible":false}),
        raw,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_transport_and_avoid_secret_inputs() {
        for value in [
            "http://node.invalid",
            "http://localhost:80@other.invalid",
            "https://name:word@node.invalid",
            "https://node.invalid/key",
            "https://node.invalid?t=1",
            "https://node.invalid#x",
            "file:///tmp/x",
        ] {
            assert!(endpoint(value).is_err(), "{value}")
        }
        assert!(endpoint("http://127.0.0.1:3030").is_ok());
        assert!(endpoint("https://rpc.example.org").is_ok());
        let provider =
            wire::provider(br#"{"ratio":0.8,"nanoseconds":1700000000000000000}"#).unwrap();
        assert_eq!(provider["nanoseconds"], "1700000000000000000");
        assert!(wire::provider(br#"{"hash":1,"hash":2}"#).is_err());
    }
    #[test]
    fn reject_ambiguous_shard_layout() {
        let mut p =
            json!({"shard_layout":{"V2":{"boundary_accounts":["bb","dd"],"shard_ids":[7,3,9]}}});
        assert_eq!(shard(&p, "aa").unwrap(), 7);
        assert_eq!(shard(&p, "bb").unwrap(), 3);
        assert_eq!(shard(&p, "cc").unwrap(), 3);
        assert_eq!(shard(&p, "dd").unwrap(), 9);
        p["shard_layout"]["V2"]["shard_ids"] = json!([7, 3, 7]);
        assert!(shard(&p, "aa").is_err())
    }
    #[test]
    fn avm_readback_is_latest_only_and_uses_both_ids() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/avm/account-readback-vectors.json"
        ))
        .unwrap();
        let dapp = "ab".repeat(32);
        let id = vectors["account_id"].as_str().unwrap();
        let mut request = json!({"schema":"wc/snapshot-request/1","endpoint":"https://provider.invalid","network":"fixture","target":"acki-avm-v2",
            "observedAt":"1","account":format!("{dapp}:{id}"),"genesis":"fixture-genesis","block":"latest","prefix":""});
        let url = format!("https://provider.invalid/v2/account?account_id={id}&dapp_id={dapp}");
        let bytes = hex::decode(vectors["vectors"][0]["payload"].as_str().unwrap()).unwrap();
        let mut saved = Files::from([
            (
                "rpc/000.request.json".into(),
                json_bytes(&json!({"url":url,"body":null})),
            ),
            (
                "rpc/000.response.json".into(),
                json_bytes(&json!({"boc":STANDARD.encode(bytes)})),
            ),
        ]);
        let (snapshot, files) = collect(&request, Some(&saved)).unwrap();
        assert_eq!(snapshot["codeHash"], vectors["vectors"][0]["code_hash"]);
        assert_eq!(snapshot["anchor"], "latest-only");
        assert_eq!(snapshot["historicalEligible"], false);
        assert_eq!(collect(&request, Some(&files)).unwrap().1, files);
        let mut scoped = request.clone();
        scoped["projectLockSha256"] = json!("01".repeat(32));
        let (pinned, archive) = collect(&scoped, Some(&saved)).unwrap();
        assert_eq!(pinned["projectLockSha256"], scoped["projectLockSha256"]);
        assert_eq!(collect(&scoped, Some(&archive)).unwrap().1, archive);
        scoped["projectLockSha256"] = json!("not a digest");
        assert!(collect(&scoped, Some(&saved)).is_err());
        scoped = request.clone();
        scoped["eventWindow"] = json!({"from":1,"to":1});
        assert!(collect(&scoped, Some(&saved)).is_err());
        let mut missing = saved.clone();
        missing.insert("rpc/000.status".into(), b"404".to_vec());
        assert!(collect(&request, Some(&missing)).is_err());
        missing.insert(
            "rpc/000.response.json".into(),
            json_bytes(&json!({"code":"account_not_found"})),
        );
        let (absent, archive) = collect(&request, Some(&missing)).unwrap();
        assert_eq!(absent["state"], "no-observation");
        assert_eq!(absent["readerStatus"], 404);
        assert!(absent["account"].is_null() && absent["codeHash"].is_null());
        assert_eq!(collect(&request, Some(&archive)).unwrap().1, archive);
        missing.remove("rpc/000.status");
        assert!(collect(&request, Some(&missing)).is_err());
        request["account"] = json!(format!("{id}:{id}"));
        assert!(collect(&request, Some(&saved)).is_err());
        request["account"] = json!(format!("{dapp}:{id}"));
        saved.insert(
            "rpc/000.response.json".into(),
            json_bytes(&json!({"private_key":"forbidden"})),
        );
        assert_eq!(
            collect(&request, Some(&saved)).unwrap_err().2,
            "Sensitive provider field"
        );
        request["block"] = json!("final");
        assert_eq!(collect(&request, Some(&saved)).unwrap_err().0, 2);
    }
}

#[derive(clap::Args)]
pub struct Fork {
    #[command(flatten)]
    bind: Bind,
    #[arg(long)]
    method: String,
    #[arg(long, default_value = "e30=")]
    args_base64: String,
    #[arg(long)]
    out: PathBuf,
}

pub fn fork(args: Fork) -> Result<Value> {
    let method = &args.method;
    if method.is_empty()
        || method.len() > 128
        || !method
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
        || decode(&args.args_base64)?.len() > 65536
    {
        return Err(invalid("Expected a bounded view name and base64 arguments"));
    }
    let lock = verify(&args.bind.project)?;
    let (bound, raw) = binding(&args.bind)?;
    let cut = &bound["snapshot"];
    if bound["codeBinding"] != "exact-bytes"
        || cut["target"] != "near-wasm-v1"
        || cut["anchor"] != "block-pinned"
        || cut["protocol"] != 86
        || cut["state"]["completeForPrefix"] != true
        || cut["state"]["prefix"] != ""
    {
        return Err(incomplete(
            "Fork needs verified NEAR bytes and the complete unfiltered protocol 86 receiver",
        ));
    }
    let mut account = None;
    let mut rows = vec![];
    for (name, data) in &raw {
        let Some(seq) = name.strip_suffix(".request.json") else {
            continue;
        };
        let call = wire::parse(data)?;
        let params = &call["body"]["params"];
        let Some(kind) = params.get("request_type").and_then(Value::as_str) else {
            continue;
        };
        if !matches!(kind, "view_account" | "view_state") {
            continue;
        }
        let reply = wire::provider(
            raw.get(&format!("{seq}.response.json"))
                .ok_or_else(|| incomplete("Missing fork response"))?,
        )?;
        let body = &reply["result"];
        if params["account_id"] != cut["receiver"] || body["block_hash"] != cut["block"] {
            return Err(incomplete("Fork block or receiver differs"));
        }
        if kind == "view_account" {
            if account.replace(body.clone()).is_some() {
                return Err(incomplete("Multiple account states"));
            }
        } else {
            for kv in body["values"]
                .as_array()
                .ok_or_else(|| incomplete("Missing fork state"))?
            {
                rows.push(json!({"key":kv["key"],"value":kv["value"]}));
            }
        }
    }
    let a = account.ok_or_else(|| incomplete("Missing receiver account"))?;
    if rows.len() != cut["state"]["keys"]
        || wire::decimal(&a["amount"]).is_none()
        || wire::decimal(&a["locked"]).is_none()
        || !a["storage_usage"].is_u64()
    {
        return Err(incomplete("Invalid receiver bounds"));
    }
    let input = json!({"receiver":cut["receiver"],"method":method,"args":args.args_base64,
        "amount":a["amount"],"locked":a["locked"],"storageUsage":a["storage_usage"],"rows":rows});
    let wasm = raw
        .get("code.wasm")
        .ok_or_else(|| incomplete("Missing selected bytes"))?;
    let execution = crate::host::fork_view(&input, wasm)?;
    if verify(&args.bind.project)? != lock {
        return Err(invalid("Fork project changed"));
    }
    let mut report = json!({"operation":"fork","claim":"fork","codeBinding":"exact-bytes","sourceBinding":"missing",
        "modelProof":"not-run","traceCheck":"not-run","coverage":"partial","runtimeAdmission":"executed",
        "anchor":"block-pinned","snapshotIndexSha256":args.bind.index_sha256,"snapshot":cut,"execution":execution,
        "trust":cut["trust"],"deployedEligible":false,"historicalEligible":false,"implementationEquivalence":"not-proved",
        "assumptions":["single receiver","resolved code installed locally","fresh sandbox block context","no access keys or remote dependencies imported"]});
    let mut payloads = Files::new();
    for (name, data) in raw {
        payloads.insert(format!("snapshot/{name}"), data);
    }
    payloads.insert("input.json".into(), json_bytes(&input));
    payloads.insert("report.json".into(), json_bytes(&report));
    payloads.insert("lock.json".into(), json_bytes(&lock));
    report["indexSha256"] = json!(evidence::write_bundle(&args.out, &payloads)?);
    report["bundle"] = json!(args.out);
    Ok(report)
}

pub(crate) fn avm_window(
    endpoint: &str,
    network: &str,
    genesis: &str,
    before: u32,
    out: PathBuf,
) -> Result<Value> {
    capture_with(
        Capture {
            target: Some(Target::Acki),
            project: None,
            network: network.into(),
            account: None,
            endpoint: endpoint.into(),
            block: None,
            genesis: Some(genesis.into()),
            prefix_base64: String::new(),
            events: false,
            event_blocks: false,
            include_block: vec![],
            event_from: None,
            event_to: None,
            block_count: Some(256),
            before: Some(before),
            out,
        },
        true,
    )
}
