//! Prepare SDK data from reconstructed snapshots. Never stage paths named by a provider.
use super::{Snapshot, array, hex_id, text};
use crate::{Result, digest, incomplete, invalid, project::Files, wire};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

fn registry(raw: &[u8]) -> Result<()> {
    let bad = || invalid("Expected ordered DAPP:ACCOUNT CODE CURRENCY system minters");
    let mut previous = None;
    for line in std::str::from_utf8(raw).map_err(|_| bad())?.lines() {
        let mut parts = line.split(' ');
        let address = parts.next().ok_or_else(bad)?;
        let (dapp, account) = address.split_once(':').ok_or_else(bad)?;
        let code = parts.next().ok_or_else(bad)?;
        let currency = parts.next().ok_or_else(bad)?;
        let id = currency.parse::<u32>().map_err(|_| bad())?;
        let key = (address, code, id);
        if ![dapp, account, code].into_iter().all(hex_id)
            || currency != id.to_string()
            || parts.next().is_some()
            || previous.is_some_and(|p| p >= key)
        {
            return Err(bad());
        }
        previous = Some(key);
    }
    Ok(())
}

fn read(s: &Snapshot, path: &str) -> Result<Value> {
    wire::provider(
        s.files
            .get(path)
            .ok_or_else(|| incomplete(format!("Missing {path}")))?,
    )
}

fn base(out: &mut Files, i: usize, s: &Snapshot) -> Result<Value> {
    let f = &s.facts;
    let account = &f["account"];
    if account["state"] != "active" || !account["storageDue"].is_null() {
        return Err(incomplete("Base needs an active account without rent debt"));
    }
    let mut events = array(&f["events"], "records")?
        .iter()
        .filter(|r| r["name"] == "avm.account.init");
    let init = events
        .next()
        .filter(|_| events.next().is_none())
        .ok_or_else(|| incomplete("Base needs exactly one initialization event"))?;
    let data = STANDARD
        .decode(text(&read(s, "rpc/000.response.json")?, "boc")?)
        .map_err(|_| incomplete("Invalid base account envelope"))?;
    let size = text(account, "dataBytes")?
        .parse::<usize>()
        .ok()
        .filter(|n| *n <= data.len())
        .ok_or_else(|| incomplete("Missing base account data"))?;
    // The complete readback decoder already checked the envelope and exact end.
    out.insert(
        format!("review/base-{i}.bin"),
        data[data.len() - size..].to_vec(),
    );
    let balances = array(account, "balances")?
        .iter()
        .map(|coin| {
            let id = text(coin, "ecc")?
                .parse::<u32>()
                .map_err(|_| incomplete("Invalid ECC ID"))?;
            Ok(json!({"currencyId":id,"amount":coin["amount"]}))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(
        json!({"receiver":f["receiver"],"indexSha256":s.digest,"endpoint":f["endpoint"],
        "observedAt":f["observedAt"],"anchor":f["anchor"],"initBlock":init["block"],
        "selectedCode":init["initialSelection"]["selectedCode"],"accountHash":account["accountHash"],
        "storageBytes":account["storageBytes"],"balances":balances}),
    )
}

// The capture reader has already replayed the exact requests, checked every
// cursor and counted the rows. Keep a single SDK input for overlapping windows.
fn window_blocks(s: &Snapshot, out: &mut Files, included: &mut BTreeSet<String>) -> Result<()> {
    let pages = s.facts["pages"]
        .as_u64()
        .ok_or_else(|| incomplete("Missing window pages"))?;
    for i in 0..pages {
        let response = read(s, &format!("rpc/{i:03}.response.json"))?;
        for edge in array(&response["data"]["blockchain"]["blocks"], "edges")? {
            let block = &edge["node"];
            let id = text(block, "block_id")?;
            if !hex_id(id) {
                return Err(incomplete("Invalid window block ID"));
            }
            let key = format!("review/block-{id}.json");
            let bytes = serde_json::to_vec(&json!({"data":{"blockchain":{"block":block}}}))
                .map_err(|_| incomplete("Invalid block JSON"))?;
            if out.get(&key).is_some_and(|prior| prior != &bytes) {
                return Err(incomplete("Conflicting observations of the same block"));
            }
            included.insert(id.to_owned());
            out.insert(key, bytes);
        }
    }
    Ok(())
}

#[derive(PartialEq)]
pub(super) enum Mode {
    History,
    Routes,
    WindowEvents,
}

pub(super) fn stage(
    captures: &[Snapshot],
    bases: &[Snapshot],
    minters: &[u8],
    mode: Mode,
) -> Result<Files> {
    registry(minters)?;
    let first = &captures
        .first()
        .ok_or_else(|| invalid("Missing primary capture"))?
        .facts;
    let window = first["anchor"] == "block-window";
    if window && mode != Mode::Routes {
        return Err(invalid("Use history --routes for block windows"));
    }
    let anchor = if window {
        "block-window"
    } else {
        "latest-only"
    };
    for (s, expected) in captures
        .iter()
        .map(|s| (s, anchor))
        .chain(bases.iter().map(|s| (s, "latest-only")))
    {
        let f = &s.facts;
        if f["target"] != "acki-avm-v2"
            || f["anchor"] != expected
            || ["network", "genesis", "projectLockSha256"]
                .iter()
                .any(|k| f[k] != first[k])
        {
            return Err(invalid(
                "Expected matching AVM capture kind, network, genesis and project lock",
            ));
        }
    }

    let mut out = Files::new();
    let mut rows = BTreeMap::new();
    let mut receivers = BTreeSet::new();
    let mut inputs = vec![];
    let mut included = BTreeSet::new();
    for s in captures {
        let f = &s.facts;
        if window {
            window_blocks(s, &mut out, &mut included)?;
            inputs.push(json!({"indexSha256":s.digest,"endpoint":f["endpoint"],
                "observedAt":f["observedAt"],"window":f["window"],"blocks":f["blocks"]}));
            continue;
        }
        let ev = &f["events"];
        let receiver = text(f, "receiver")?;
        receivers.insert(receiver);
        let mut ids = BTreeSet::new();
        let mut count = 0;
        let pages = ev["pages"]
            .as_u64()
            .ok_or_else(|| incomplete("Missing event pages"))?;
        for i in 1..=pages {
            let page = read(s, &format!("rpc/{i:03}.response.json"))?;
            for edge in array(&page["data"]["blockchain"]["avm_events"], "edges")? {
                let row = &edge["node"];
                let block = text(row, "block_id")?;
                let key = (
                    block.to_owned(),
                    receiver,
                    text(row, "tx_hash")?.to_owned(),
                    row["seq"].as_u64(),
                );
                if !hex_id(block)
                    || rows
                        .insert(key, row.clone())
                        .is_some_and(|prior| prior != *row)
                {
                    return Err(incomplete("Conflicting AVM event observations"));
                }
                ids.insert(block.to_owned());
                count += 1;
            }
        }
        if ev.get("includeBlocks").is_some() {
            for block in array(ev, "includeBlocks")? {
                let id = block
                    .as_str()
                    .filter(|s| hex_id(s))
                    .ok_or_else(|| incomplete("Invalid requested block"))?;
                included.insert(id.to_owned());
                ids.insert(id.to_owned());
            }
        }
        // Only a window supplies its own blocks when an account's first page is empty.
        let empty_page = mode == Mode::WindowEvents && pages == 1 && count == 0;
        if (ids.is_empty() && !empty_page) || count != array(ev, "records")?.len() {
            return Err(incomplete(
                "Capture indexed events or supply --include-block",
            ));
        }
        for item in array(ev, "blocks")? {
            let id = text(item, "id")?;
            if !ids.remove(id) {
                return Err(incomplete("Unexpected event block"));
            }
            let block = read(s, text(item, "response")?)?;
            let bytes = serde_json::to_vec(&block).map_err(|_| incomplete("Invalid block JSON"))?;
            let key = format!("review/block-{id}.json");
            if out.get(&key).is_some_and(|prior| prior != &bytes) {
                return Err(incomplete("Conflicting observations of the same block"));
            }
            out.insert(key, bytes);
        }
        if !ids.is_empty() {
            return Err(incomplete(
                "Capture each participant with --events --event-blocks",
            ));
        }
        inputs.push(
            json!({"receiver":receiver,"indexSha256":s.digest,"endpoint":f["endpoint"],
            "observedAt":f["observedAt"],"eventWindow":ev["window"],"indexed":count,
            "includeBlocks":ev["includeBlocks"]}),
        );
    }
    let mut source = json!({"source":if window {"block-window"} else {"capture"},"indexSha256":captures[0].digest,
        "captures":inputs,"receivers":receivers,"receiver":first["receiver"],"includeBlocks":included,
        "network":first["network"],"genesis":first["genesis"],"genesisTrust":"configured",
        "projectLockSha256":first["projectLockSha256"],"indexed":rows.len(),"withoutBlock":0,
        "systemMinters":{"sha256":digest(minters),"source":if minters.is_empty(){"SDK default (empty)"}else{"supplied"}}});
    if mode == Mode::Routes {
        source["exportRoutes"] = json!(true);
    }
    if !bases.is_empty() {
        let images = bases
            .iter()
            .enumerate()
            .map(|(i, s)| base(&mut out, i, s))
            .collect::<Result<Vec<_>>>()?;
        source["baseImages"] = json!(images);
    }
    let rows = rows.into_values().collect::<Vec<_>>();
    out.insert(
        "review/events.json".into(),
        serde_json::to_vec(&rows).map_err(|_| incomplete("Invalid events"))?,
    );
    out.insert(
        "review/source.json".into(),
        serde_json::to_vec(&source).map_err(|_| incomplete("Invalid source"))?,
    );
    out.insert("review/system-minters.txt".into(), minters.to_vec());
    Ok(out)
}

// Keep the window authoritative for block membership and parent checks. An event
// read can supply indexed rows, never another block or a latest account image.
pub(super) fn include_events(out: &mut Files, captures: &[Snapshot], minters: &[u8]) -> Result<()> {
    let mut source = wire::parse(&out["review/source.json"])?;
    if source["source"] != "block-window"
        || captures
            .first()
            .is_none_or(|s| s.facts["anchor"] != "latest-only")
    {
        return Err(invalid(
            "Use --event-source with a block window and account event captures",
        ));
    }
    let mut indexed = stage(captures, &[], minters, Mode::WindowEvents)?;
    let context = wire::parse(&indexed["review/source.json"])?;
    if ["network", "genesis", "projectLockSha256"]
        .iter()
        .any(|k| context[k] != source[k])
    {
        return Err(invalid(
            "Event sources must match the window network, genesis and project lock",
        ));
    }
    for (name, bytes) in &indexed {
        if !name.starts_with("review/block-") {
            continue;
        }
        let window = out
            .get(name)
            .ok_or_else(|| incomplete("Event block outside the supplied window"))?;
        let a = wire::parse(window)?;
        let b = wire::parse(bytes)?;
        let observed = &a["data"]["blockchain"]["block"];
        let supplied = &b["data"]["blockchain"]["block"];
        for field in [
            "block_id",
            "seq_no",
            "thread_id",
            "block_merkle_tree_leaves",
            "data",
        ] {
            if supplied[field].is_null() || supplied[field] != observed[field] {
                return Err(incomplete(format!(
                    "Event block differs from the window at {field}"
                )));
            }
        }
    }
    source["eventSources"] = context["captures"].clone();
    source["receivers"] = context["receivers"].clone();
    source["indexed"] = context["indexed"].clone();
    out.insert(
        "review/source.json".into(),
        serde_json::to_vec(&source).map_err(|_| incomplete("Invalid SDK event selection"))?,
    );
    out.insert(
        "review/events.json".into(),
        indexed
            .remove("review/events.json")
            .ok_or_else(|| incomplete("Missing indexed rows"))?,
    );
    Ok(())
}

#[test]
fn minters_are_strict_and_sorted_numerically() {
    let key = "ab".repeat(32);
    let prefix = format!("{key}:{key} {key}");
    assert!(registry(b"").is_ok());
    assert!(registry(format!("{prefix} 2\r\n{prefix} 10\n").as_bytes()).is_ok());
    for tail in [
        "02",
        "4294967296",
        "+1",
        "1\n\n",
        &format!("2\n{prefix} 2"),
        &format!("10\n{prefix} 2"),
    ] {
        assert!(registry(format!("{prefix} {tail}").as_bytes()).is_err());
    }
}
