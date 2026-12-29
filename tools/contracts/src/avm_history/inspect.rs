//! Bounded, read-only AVM inspection. Audit repeats the selection offline.
use super::*;
use std::collections::BTreeMap;
mod graph;
mod money;
mod reconcile;
mod routing;

#[derive(clap::Args)]
#[command(group(clap::ArgGroup::new("selector").required(true).args(["message","account","dapp"])),
group(clap::ArgGroup::new("source_kind").required(true).args(["endpoint","config","snapshot"])))]
pub(crate) struct Args {
    #[arg(long)]
    message: Option<String>,
    #[arg(long, value_name = "DAPP:ACCOUNT")]
    account: Option<String>,
    #[arg(long)]
    dapp: Option<String>,
    /// Search for same-DApp deliveries across different provider thread labels
    #[arg(long, requires = "dapp")]
    find_splits: bool,
    /// Reconcile balances in every observed currency across each selected account block
    #[arg(long)]
    reconcile: bool,
    /// Inclusive Unix second. Omit for one window
    #[arg(long)]
    from: Option<u32>,
    /// Exclusive Unix second. Defaults to now for live reads
    #[arg(long)]
    to: Option<u32>,
    #[arg(long)]
    endpoint: Option<String>,
    #[arg(long, requires = "endpoint")]
    network: Option<String>,
    #[arg(long, requires = "endpoint")]
    genesis: Option<String>,
    /// JSON with endpoint, network and genesis
    #[arg(long)]
    config: Option<PathBuf>,
    #[arg(long, requires = "index_sha256")]
    snapshot: Option<PathBuf>,
    #[arg(long, requires = "snapshot")]
    index_sha256: Option<String>,
    /// Older overlapping windows in descending order
    #[arg(long,requires="snapshot",num_args=2,action=clap::ArgAction::Append,value_names=["PATH","INDEX_SHA256"])]
    peer: Vec<String>,
    #[arg(long)]
    system_minters: Option<PathBuf>,
    /// Save a fresh offline audit bundle
    #[arg(long)]
    out: Option<PathBuf>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Selection {
    kind: String,
    id: String,
    from: Option<u32>,
    to: u32,
    find_splits: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    reconcile: bool,
}
impl Selection {
    pub(super) fn validate(&self) -> Result<()> {
        let valid = match self.kind.as_str() {
            "account" => self
                .id
                .split_once(':')
                .is_some_and(|(a, b)| hex_id(a) && hex_id(b)),
            "dapp" | "message" => hex_id(&self.id),
            _ => false,
        };
        if !valid
            || self.find_splits && self.kind != "dapp"
            || self.to == 0
            || self.from.is_some_and(|t| t >= self.to)
        {
            return Err(invalid(
                "Expected a lowercase AVM identifier and a nonempty time range",
            ));
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Provider {
    endpoint: String,
    network: String,
    genesis: String,
}

fn times(files: &Files) -> Result<BTreeMap<String, u64>> {
    let mut times = BTreeMap::new();
    for (name, bytes) in files {
        if name.starts_with("rpc/") && name.ends_with(".response.json") {
            let page = wire::parse(bytes)?;
            for edge in array(&page["data"]["blockchain"]["blocks"], "edges")? {
                let b = &edge["node"];
                let t = b["gen_utime"]
                    .as_u64()
                    .ok_or_else(|| incomplete("Missing block time"))?;
                times.insert(text(b, "block_id")?.to_owned(), t);
            }
        }
    }
    Ok(times)
}

fn oldest(times: &BTreeMap<String, u64>) -> Result<u32> {
    times
        .values()
        .min()
        .and_then(|v| u32::try_from(*v).ok())
        .ok_or_else(|| incomplete("Missing window time"))
}

// Repeat the oldest second so a page boundary cannot silently drop a sibling block.
fn fetch(
    provider: Provider,
    dir: &Path,
    sel: &Selection,
    peer: &mut Vec<String>,
) -> Result<(PathBuf, String)> {
    let mut before = sel.to;
    let mut windows = vec![];
    let mut size = 0;
    for i in 0..MAX_SNAPSHOTS {
        let path = dir.join(i.to_string());
        let got = match acquire::avm_window(
            &provider.endpoint,
            &provider.network,
            &provider.genesis,
            before,
            path.clone(),
        ) {
            Ok(value) => value,
            Err(Problem(5, "AVM_HISTORY_EXHAUSTED", _)) if !windows.is_empty() => break,
            Err(error) => return Err(error),
        };
        let hash = text(&got, "indexSha256")?.to_owned();
        let files = evidence::verify_bundle(&path, &hash)?;
        size += files.values().map(Vec::len).sum::<usize>() + evidence::index_bytes(&files)?.len();
        if i > 0 && size > MAX_INPUT {
            break;
        }
        let first = oldest(&times(&files)?)?;
        if i > 0 && first + 1 >= before {
            break;
        }
        windows.push((path, hash));
        if got["snapshot"]["window"]["count"]
            .as_u64()
            .is_some_and(|count| count < 256)
            || sel.from.is_none_or(|t| first < t)
            || first + 1 >= before
        {
            break;
        }
        before = first + 1;
    }
    let first = windows.remove(0);
    for (path, hash) in windows {
        peer.push(
            path.into_os_string()
                .into_string()
                .map_err(|_| invalid("Expected UTF-8 staging path"))?,
        );
        peer.push(hash);
    }
    Ok(first)
}

pub(crate) fn run(args: Args) -> Result<Value> {
    let dir = tempfile::tempdir().map_err(|_| incomplete("Cannot stage AVM captures"))?;
    let (kind, id) = match (args.message, args.account, args.dapp) {
        (Some(id), None, None) => ("message", id),
        (None, Some(id), None) => ("account", id),
        (None, None, Some(id)) => ("dapp", id),
        _ => return Err(invalid("Select one AVM identifier")),
    };
    let to = match (args.to, &args.snapshot, &args.index_sha256) {
        (Some(t), _, _) => t,
        (_, Some(p), Some(hash)) => {
            let files = evidence::verify_bundle(p, hash)?;
            acquire::reconstruct(&files)?["window"]["before"]
                .as_u64()
                .and_then(|v| u32::try_from(v).ok())
                .ok_or_else(|| invalid("Expected a block window"))?
        }
        _ => std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()
            .and_then(|d| u32::try_from(d.as_secs()).ok())
            .ok_or_else(|| invalid("Invalid system time"))?,
    };
    let sel = Selection {
        kind: kind.into(),
        id,
        from: args.from,
        to,
        find_splits: args.find_splits,
        reconcile: args.reconcile,
    };
    sel.validate()?;
    let mut peer = args.peer;
    let (snapshot, index_sha256) = if let (Some(p), Some(hash)) = (args.snapshot, args.index_sha256)
    {
        (p, hash)
    } else {
        let provider = if let Some(path) = args.config {
            serde_json::from_value::<Provider>(wire::parse(&input::read(&path, 16384)?)?)
                .map_err(|_| invalid("Expected endpoint, network and genesis"))?
        } else {
            let endpoint = args.endpoint.ok_or_else(|| invalid("Missing endpoint"))?;
            let (network, genesis) = match (args.network, args.genesis) {
                (Some(n), Some(g)) => (n, g),
                (None, None)
                    if endpoint.trim_end_matches('/') == "https://shellnet.ackinacki.org" =>
                {
                    (
                        "shellnet".into(),
                        format!("shellnet-avm-{}", "22".repeat(32)),
                    )
                }
                _ => return Err(invalid("Supply both --network and --genesis")),
            };
            Provider {
                endpoint,
                network,
                genesis,
            }
        };
        fetch(provider, dir.path(), &sel, &mut peer)?
    };
    let persist = args.out.is_some();
    let mut result = run_with(
        History {
            project: None,
            target: Some(Target::Acki),
            snapshot,
            index_sha256,
            peer,
            routes: true,
            system_minters: args.system_minters,
            out: args.out.unwrap_or_else(|| dir.path().join("bundle")),
            base: vec![],
            event_source: vec![],
            require_event_link: vec![],
            require_callback: vec![],
            expect_callback: vec![],
            expect_payments: None,
            require_settlement: false,
        },
        Some(sel),
    )?;
    if !persist {
        result.as_object_mut().unwrap().remove("indexSha256");
    }
    Ok(result)
}

pub(super) fn report(
    sel: &Selection,
    captures: &[Snapshot],
    mut history: Value,
    parser: &Value,
) -> Result<(Value, Vec<u8>)> {
    let primary = &captures[0].facts;
    let mut stamps = BTreeMap::new();
    let mut gaps = vec![];
    let mut boundary: Option<u32> = None;
    let mut previous = BTreeSet::new();
    for capture in captures {
        let facts = &capture.facts;
        if facts["anchor"] != "block-window" || facts["endpoint"] != primary["endpoint"] {
            return Err(invalid("Use block windows from one provider"));
        }
        let times = times(&capture.files)?;
        let first = oldest(&times)?;
        if let Some(t) = boundary {
            if facts["window"]["before"]
                .as_u64()
                .is_none_or(|before| before <= u64::from(t))
                || first >= t
                || !times.keys().any(|id| previous.contains(id))
            {
                return Err(invalid("Expected overlapping windows in descending order"));
            }
        } else if facts["window"]["before"]
            .as_u64()
            .is_none_or(|t| t < u64::from(sel.to))
        {
            return Err(invalid("Window ends before --to"));
        }
        boundary = Some(first);
        previous = times.keys().cloned().collect();
        stamps.extend(times);
    }
    if sel
        .from
        .is_some_and(|t| boundary.is_none_or(|first| first >= t))
    {
        gaps.push(json!({"code":"WINDOW_START_UNCOVERED","oldest":boundary}));
    }
    let bytes = json_bytes(&history);
    wire::parse(&bytes)?;
    let blocks = history["blockAssertions"]
        .as_array_mut()
        .ok_or_else(|| incomplete("Missing blocks"))?;
    for block in blocks.iter_mut() {
        let t = stamps
            .get(text(block, "blockId")?)
            .ok_or_else(|| incomplete("Missing block timestamp"))?;
        block["observedTime"] = json!(t);
    }
    blocks.retain(|b| {
        b["observedTime"]
            .as_u64()
            .is_some_and(|t| t >= sel.from.unwrap_or(0) as u64 && t < sel.to as u64)
    });
    let blocks = array(&history, "blockAssertions")?;
    let links = links::analyze(&history)?;
    let routes = routes::export(blocks, &links)?;
    let mut graph = graph::project(blocks, &links, &sel.kind, &sel.id)?;
    gaps.extend_from_slice(array(&graph, "gaps")?);
    graph.as_object_mut().unwrap().remove("gaps");
    let mut money = money::project(&history, &graph, sel.reconcile)?;
    if sel.reconcile {
        money["reconciliation"] = reconcile::project(&history, &graph, &mut gaps)?;
    }
    let routing = routing::project(blocks, &routes, &graph, &history["sdkConfigHash"], sel)?;
    let report = json!({"schema":"wc/avm-inspection/1","operation":"inspect","target":"acki-avm-v2",
        "selection":sel,"network":primary["network"],"genesis":primary["genesis"],"endpoint":primary["endpoint"],
        "parser":parser,"historySha256":digest(&bytes),"genesisTrust":"configured","anchor":"unverified",
        "finality":"unverified","settlement":"unknown","historicalEligible":false,"runtimeAdmission":"not-run","implementationEquivalence":"not-proved",
        "coverage":{"captures":captures.len(),"blocks":blocks.len(),"oldestCaptured":boundary,"completeHistory":false},
        "graph":graph,"economics":money,"routing":routing,"gaps":gaps,"exit":if gaps.is_empty(){0}else{5}});
    wire::parse(&json_bytes(&report))?;
    Ok((report, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_invalid_selections_before_capture_or_replay() {
        let id = "ab".repeat(32);
        let mut s = Selection {
            kind: "message".into(),
            id: id.clone(),
            from: Some(1),
            to: 2,
            find_splits: false,
            reconcile: false,
        };
        assert!(s.validate().is_ok());
        s.find_splits = true;
        assert!(s.validate().is_err());
        s.kind = "dapp".into();
        assert!(s.validate().is_ok());
        s.from = Some(2);
        assert!(s.validate().is_err());
        s.from = None;
        s.find_splits = false;
        s.kind = "account".into();
        assert!(s.validate().is_err());
        s.id = format!("{id}:{id}");
        assert!(s.validate().is_ok());
        s.id = s.id.to_uppercase();
        assert!(s.validate().is_err());
    }
}
