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

pub(super) fn stage(captures: &[Snapshot], bases: &[Snapshot], minters: &[u8]) -> Result<Files> {
    registry(minters)?;
    let first = &captures
        .first()
        .ok_or_else(|| invalid("Missing primary capture"))?
        .facts;
    for s in captures.iter().chain(bases) {
        let f = &s.facts;
        if f["target"] != "acki-avm-v2"
            || f["anchor"] != "latest-only"
            || ["network", "genesis", "projectLockSha256"]
                .iter()
                .any(|k| f[k] != first[k])
        {
            return Err(invalid(
                "Expected AVM snapshots with the same network, genesis and project lock",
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
        let ev = &f["events"];
        let receiver = text(f, "receiver")?;
        receivers.insert(receiver);
        let mut ids = BTreeSet::new();
        let mut count = 0;
        for i in 1..=ev["pages"]
            .as_u64()
            .ok_or_else(|| incomplete("Missing event pages"))?
        {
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
                included.insert(id);
                ids.insert(id.to_owned());
            }
        }
        if ids.is_empty() || count != array(ev, "records")?.len() {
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
    let mut source = json!({"source":"capture","indexSha256":captures[0].digest,
        "captures":inputs,"receivers":receivers,"receiver":first["receiver"],"includeBlocks":included,
        "network":first["network"],"genesis":first["genesis"],"genesisTrust":"configured",
        "projectLockSha256":first["projectLockSha256"],"indexed":rows.len(),"withoutBlock":0,
        "systemMinters":{"sha256":digest(minters),"source":if minters.is_empty(){"SDK default (empty)"}else{"supplied"}}});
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
