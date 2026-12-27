//! Block Manager observations. An indexed row cannot authenticate an account.
use super::{BTreeSet, Reader, Result, Value, incomplete, json, text};

const PAGE: &str = "query($dapp: String, $account: String, $after: String) {
  blockchain { avm_events(src_dapp_id: $dapp, src_account: $account, first: 50, after: $after) {
    pageInfo { hasNextPage endCursor }
    edges { node { chain_order block_id tx_hash lt time seq kind event_class event_name
                   src_dapp_id src_account topics fields { name type value } } }
  } }
}";

pub(super) fn hash(s: &str) -> bool {
    hex_bytes(s, 32)
}

pub(super) fn requested(meta: &Value) -> Result<BTreeSet<String>> {
    let Some(value) = meta.get("includeBlocks") else {
        return Ok(BTreeSet::new());
    };
    let bad = || crate::invalid("Expected 1 to 62 distinct AVM block IDs");
    // At least the account read and one event page use two of the 64 requests.
    let ids = value
        .as_array()
        .filter(|v| (1..=62).contains(&v.len()))
        .ok_or_else(bad)?;
    let mut result = BTreeSet::new();
    for id in ids {
        let id = id.as_str().filter(|s| hash(s)).ok_or_else(bad)?;
        if !result.insert(id.to_owned()) {
            return Err(bad());
        }
    }
    Ok(result)
}

pub(super) fn window(meta: &Value) -> Result<Option<(u32, u32)>> {
    let Some(value) = meta.get("eventWindow") else {
        return Ok(None);
    };
    let seconds = |key: &str| {
        value[key]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or_else(|| crate::invalid("Expected Unix seconds for both event bounds"))
    };
    let (from, to) = (seconds("from")?, seconds("to")?);
    if from > to || value.as_object().is_none_or(|o| o.len() != 2) {
        return Err(crate::invalid("Invalid AVM event window"));
    }
    Ok(Some((from, to)))
}

fn query(window: Option<(u32, u32)>) -> String {
    match window {
        None => PAGE.to_owned(),
        Some((from, to)) => PAGE.replace(
            "first: 50",
            &format!("time_from: {from}, time_to: {to}, first: 50"),
        ),
    }
}

pub(super) fn hex_bytes(s: &str, n: usize) -> bool {
    s.len() == n * 2
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn row(node: &Value, dapp: &str, account: &str) -> Result<Value> {
    let order = text(node, "chain_order")?;
    if node["src_dapp_id"] != dapp
        || node["src_account"] != account
        || !hash(text(node, "block_id")?)
        || !hash(text(node, "tx_hash")?)
        || order.len() > 256
        || !order.bytes().all(|b| b.is_ascii_graphic())
        || !matches!(text(node, "kind")?, "EXTERNAL" | "INTERNAL")
        || ["seq", "time"]
            .iter()
            .any(|k| node[k].as_u64().is_none_or(|n| n > u32::MAX.into()))
        || !node["topics"].is_array()
    {
        return Err(incomplete("Unexpected event identity or envelope"));
    }
    for k in ["lt", "event_class"] {
        let v = text(node, k)?;
        if v.parse::<u64>().map(|n| n.to_string()).as_deref() != Ok(v) {
            return Err(incomplete(format!("Invalid event {k}")));
        }
    }
    let name = text(node, "event_name")?;
    let fields = node["fields"]
        .as_array()
        .ok_or_else(|| incomplete("Missing event fields"))?;
    let mut keys = BTreeSet::new();
    for field in fields {
        if !keys.insert(text(field, "name")?) || !field["value"].is_string() {
            return Err(incomplete("Bad or repeated event field"));
        }
        text(field, "type")?;
    }
    let mut result = json!({"order":order,"block":node["block_id"],"transaction":node["tx_hash"],
        "lt":node["lt"],"time":node["time"],"sequence":node["seq"],"kind":node["kind"],
        "name":name,"class":node["event_class"]});
    if name == "avm.account.init" {
        let value = |key: &str, ty: &str| {
            let f = fields
                .iter()
                .find(|f| f["name"] == key && f["type"] == ty)
                .ok_or_else(|| incomplete(format!("Missing init {key}")))?;
            text(f, "value")
        };
        let package = value("package", "data")?;
        let code = value("selected_code", "data")?;
        if value("account", "address")? != format!("{dapp}:{account}")
            || !hash(code)
            || !hash(package)
        {
            return Err(incomplete("Invalid init event identity"));
        }
        result["initialSelection"] = json!({"package":package,"selectedCode":code});
    }
    Ok(result)
}

impl Reader<'_> {
    pub(super) fn events(
        &mut self,
        dapp: &str,
        account: &str,
        blocks: bool,
        window: Option<(u32, u32)>,
        included: &BTreeSet<String>,
    ) -> Result<Value> {
        let url = format!("{}/graphql", self.endpoint.trim_end_matches('/'));
        let query = query(window);
        let mut after: Option<String> = None;
        let mut records = Vec::new();
        let mut seen = BTreeSet::new();
        let mut ids = BTreeSet::new();
        let mut pages = 0;
        loop {
            let request =
                json!({"query":query,"variables":{"dapp":dapp,"account":account,"after":after}});
            let response = self.exchange(&url, request)?;
            if response.get("errors").is_some() {
                return Err(incomplete("GraphQL event query failed"));
            }
            let page = &response["data"]["blockchain"]["avm_events"];
            let edges = page["edges"]
                .as_array()
                .filter(|v| v.len() <= 50)
                .ok_or_else(|| incomplete("Missing or oversized event page"))?;
            let info = &page["pageInfo"];
            let more = info["hasNextPage"]
                .as_bool()
                .ok_or_else(|| incomplete("Missing AVM page status"))?;
            pages += 1;
            for edge in edges {
                let node = &edge["node"];
                let record = row(node, dapp, account)?;
                if let Some((from, to)) = window
                    && !node["time"]
                        .as_u64()
                        .is_some_and(|t| (u64::from(from)..=u64::from(to)).contains(&t))
                {
                    return Err(incomplete("AVM event outside the requested time window"));
                }
                let order = text(node, "chain_order")?;
                let block = text(node, "block_id")?.to_owned();
                if after.as_deref().is_some_and(|s| s >= order)
                    || !seen.insert((
                        block.clone(),
                        text(node, "tx_hash")?.to_owned(),
                        node["seq"].as_u64(),
                    ))
                {
                    return Err(incomplete("Repeated or unordered AVM event"));
                }
                after = Some(order.to_owned());
                ids.insert(block);
                records.push(record);
            }
            if edges.is_empty() && (more || pages > 1)
                || !edges.is_empty() && info["endCursor"].as_str() != after.as_deref()
                || edges.is_empty() && !info["endCursor"].is_null()
            {
                return Err(incomplete("Missing or inconsistent AVM event cursor"));
            }
            if !more {
                break;
            }
        }
        let mut captured = Vec::new();
        if blocks {
            ids.extend(included.iter().cloned());
            if self.calls + ids.len() > 64 {
                return Err(incomplete("Provider call limit"));
            }
            for id in ids {
                let query = format!(
                    r#"{{ blockchain {{ block(hash: "{id}") {{ block_id seq_no thread_id data block_merkle_tree_leaves }} }} }}"#
                );
                let seq = self.calls;
                let response = self.exchange(&url, json!({"query":query}))?;
                let block = &response["data"]["blockchain"]["block"];
                if response.get("errors").is_some()
                    || block["block_id"] != id
                    || !hex_bytes(text(block, "thread_id")?, 34)
                    || block["seq_no"].as_u64().is_none()
                    || block["block_merkle_tree_leaves"]
                        .as_array()
                        .is_none_or(|v| {
                            v.len() != 16 || v.iter().any(|h| !h.as_str().is_some_and(hash))
                        })
                {
                    return Err(incomplete("Wrong or incomplete AVM event block"));
                }
                super::decode(text(block, "data")?)?;
                captured.push(json!({"id":id,"response":format!("rpc/{seq:03}.response.json")}));
            }
        }
        let mut history = json!({"source":"provider","pages":pages,"records":records,"blocks":captured,
            "inclusion":"unchecked","finality":"unchecked","completeHistory":false,"currentSelection":"unknown",
            "settlement":"unknown","accountStateBinding":"unknown"});
        if let Some((from, to)) = window {
            history["window"] = json!({"from":from,"to":to});
        }
        if !included.is_empty() {
            history["includeBlocks"] = json!(included);
        }
        Ok(history)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{Files, json_bytes};
    const ORIGIN: &str = "https://provider.invalid";

    fn read(saved: &Files) -> crate::Result<Value> {
        read_window(saved, None)
    }

    fn read_window(saved: &Files, bounds: Option<(u32, u32)>) -> crate::Result<Value> {
        let mut reader = Reader {
            files: Files::new(),
            saved: Some(saved),
            calls: 0,
            total: 0,
            endpoint: ORIGIN.into(),
        };
        reader.events(
            &"ab".repeat(32),
            &"cd".repeat(32),
            true,
            bounds,
            &BTreeSet::new(),
        )
    }

    #[test]
    fn select_only_distinct_block_ids_within_the_read_budget() {
        let valid = "ab".repeat(32);
        for value in [
            json!([]),
            json!(false),
            json!([valid, valid]),
            json!([valid.to_uppercase()]),
            json!(["../block"]),
            json!((0..63).map(|id| format!("{id:064x}")).collect::<Vec<_>>()),
        ] {
            assert!(requested(&json!({"includeBlocks":value})).is_err());
        }
        assert!(requested(&json!({})).unwrap().is_empty());
        assert_eq!(
            requested(&json!({"includeBlocks":[valid]})).unwrap(),
            BTreeSet::from([valid])
        );
    }

    #[test]
    fn window_needs_ordered_unix_seconds() {
        for bounds in [
            json!({"from":18,"to":17}),
            json!({"from":1}),
            json!({"from":0,"to":4294967296u64}),
            json!({"from":0,"to":1,"extra":2}),
        ] {
            assert!(window(&json!({"eventWindow":bounds})).is_err());
        }
        assert_eq!(
            window(&json!({"eventWindow":{"from":17,"to":17}})).unwrap(),
            Some((17, 17))
        );
        assert_eq!(window(&json!({})).unwrap(), None);
    }

    #[test]
    fn replay_follows_both_ids_across_pages_and_rejects_bad_joins() {
        let dapp = "ab".repeat(32);
        let account = "cd".repeat(32);
        let block = "12".repeat(32);
        let mut saved = Files::new();
        for i in 0..2 {
            let after = if i == 0 { Value::Null } else { json!("aa") };
            let order = if i == 0 { "aa" } else { "bb" };
            let mut fields = json!([]);
            if i == 0 {
                fields = json!([{"name":"package","type":"data","value":"34".repeat(32)},
                    {"name":"selected_code","type":"data","value":"56".repeat(32)},
                    {"name":"account","type":"address","value":format!("{dapp}:{account}")}]);
            }
            let node = json!({"src_dapp_id":dapp,"src_account":account,"chain_order":order,"block_id":block,
                "time":17,"lt":"41","seq":i,"kind":"EXTERNAL","event_class":"1300",
                "event_name":if i==0 {"avm.account.init"} else {"wallet.callback"},
                "tx_hash":"78".repeat(32),"topics":[],"fields":fields});
            let page =
                json!({"pageInfo":{"hasNextPage":i==0,"endCursor":order},"edges":[{"node":node}]});
            saved.insert(
                format!("rpc/{i:03}.request.json"),
                json_bytes(&json!({"url":format!("{ORIGIN}/graphql"),
                "body":{"query":PAGE,"variables":{"dapp":dapp,"account":account,"after":after}}})),
            );
            saved.insert(
                format!("rpc/{i:03}.response.json"),
                json_bytes(&json!({"data":{"blockchain":{"avm_events":page}}})),
            );
        }
        let query = format!(
            r#"{{ blockchain {{ block(hash: "{block}") {{ block_id seq_no thread_id data block_merkle_tree_leaves }} }} }}"#
        );
        saved.insert(
            "rpc/002.request.json".into(),
            json_bytes(&json!({"url":format!("{ORIGIN}/graphql"),"body":{"query":query}})),
        );
        let response = json!({"block_id":block,"seq_no":1,"thread_id":"00".repeat(34),"data":"AA==",
            "block_merkle_tree_leaves":vec!["00".repeat(32);16]});
        saved.insert(
            "rpc/002.response.json".into(),
            json_bytes(&json!({"data":{"blockchain":{"block":response}}})),
        );
        let history = read(&saved).unwrap();
        let mut bounded = saved.clone();
        for i in 0..2 {
            let path = format!("rpc/{i:03}.request.json");
            let mut request: Value = serde_json::from_slice(&saved[&path]).unwrap();
            request["body"]["query"] =
                json!(PAGE.replace("first: 50", "time_from: 17, time_to: 17, first: 50"));
            bounded.insert(path, json_bytes(&request));
        }
        assert_eq!(
            read_window(&bounded, Some((17, 17))).unwrap()["window"],
            json!({"from":17,"to":17})
        );
        assert!(read_window(&bounded, Some((17, 18))).is_err());
        assert!(read(&bounded).is_err());
        let mut other: Value = serde_json::from_slice(&bounded["rpc/001.response.json"]).unwrap();
        other["data"]["blockchain"]["avm_events"]["edges"][0]["node"]["time"] = json!(18);
        bounded.insert("rpc/001.response.json".into(), json_bytes(&other));
        assert_eq!(
            read_window(&bounded, Some((17, 17))).unwrap_err().2,
            "AVM event outside the requested time window"
        );
        assert_eq!(history["pages"], 2);
        assert_eq!(
            history["records"][0]["initialSelection"]["selectedCode"],
            "56".repeat(32)
        );
        assert_eq!(history["records"][1]["sequence"], 1);
        assert_eq!(history["blocks"].as_array().unwrap().len(), 1);
        assert_eq!(history["currentSelection"], "unknown");
        assert_eq!(history["completeHistory"], false);
        assert_eq!(history["inclusion"], "unchecked");
        assert_eq!(history["settlement"], "unknown");
        for (i, key, wrong) in [
            (0, "avm_events/pageInfo/endCursor", json!("bb")),
            (0, "avm_events/edges/0/node/fields/2/value", json!("wrong")),
            (1, "avm_events/edges/0/node/src_account", json!(dapp)),
            (1, "avm_events/edges/0/node/src_dapp_id", json!(account)),
            (1, "avm_events/edges/0/node/chain_order", json!("aa")),
            (1, "avm_events/edges/0/node/lt", json!("01")),
            (1, "avm_events/edges/0/node/seq", json!(0)),
            (1, "avm_events/pageInfo/hasNextPage", json!(true)),
            (2, "block/block_id", json!("77".repeat(32))),
            (2, "block/block_merkle_tree_leaves", json!([])),
            (2, "block/thread_id", json!("00".repeat(32))),
            (2, "block/data", json!("!")),
        ] {
            let mut changed = saved.clone();
            let path = format!("rpc/{i:03}.response.json");
            let mut response: Value = serde_json::from_slice(&saved[&path]).unwrap();
            *response
                .pointer_mut(&format!("/data/blockchain/{key}"))
                .unwrap() = wrong;
            changed.insert(path, json_bytes(&response));
            assert_eq!(read(&changed).unwrap_err().0, 5, "{key}");
        }
        saved.remove("rpc/001.response.json");
        assert_eq!(read(&saved).unwrap_err().0, 5);
    }
}
