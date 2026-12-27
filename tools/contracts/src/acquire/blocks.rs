//! Block Manager pages across all threads. The cursor is provider metadata.
use super::{
    BTreeSet, Reader, Result, Value, avm_genesis, decode, events, incomplete, invalid, json, text,
};

const PAGE: usize = 50;
const LIMIT: usize = 256;

// Chain order encodes the length minus one before each lowercase hex field.
// A zero thread and height at the next second exclude that entire second.
fn cursor(time: u32, thread: &str, height: u64) -> String {
    fn field(s: &str) -> String {
        format!("{}{s}", s.len() - 1)
    }
    format!(
        "{}00{}{}",
        field(&format!("{time:x}")),
        field(thread),
        field(&format!("{height:x}"))
    )
}

fn query(n: usize, before: &str) -> Value {
    let q = format!(
        r#"query {{ blockchain {{ blocks(last: {n}, before:"{before}") {{
        pageInfo {{ hasPreviousPage startCursor }}
        edges {{ cursor node {{ block_id height seq_no gen_utime thread_id chain_order
            proof_block_refs block_merkle_tree_leaves data }} }}
    }} }} }}"#
    );
    json!({"query":q})
}

fn bound(v: &Value, k: &str) -> Result<u32> {
    v[k].as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|&n| n > 0)
        .ok_or_else(|| invalid(format!("Expected positive {k}")))
}

fn check(edge: &Value, before: &str, end: u32) -> Result<String> {
    let b = &edge["node"];
    let time = bound(b, "gen_utime")?;
    let thread = text(b, "thread_id")?;
    let height = b["height"]
        .as_u64()
        .ok_or_else(|| incomplete("Missing block height"))?;
    if time >= end
        || !events::hex_bytes(thread, 34)
        || !events::hash(text(b, "block_id")?)
        || b["seq_no"].as_u64().is_none()
        || b["proof_block_refs"].as_array().is_none_or(|a| {
            a.is_empty() || a.iter().any(|id| !id.as_str().is_some_and(events::hash))
        })
        || b["block_merkle_tree_leaves"].as_array().is_none_or(|a| {
            a.len() != 16 || a.iter().any(|id| !id.as_str().is_some_and(events::hash))
        })
    {
        return Err(incomplete("Incomplete or out-of-window AVM block"));
    }
    let key = cursor(time, thread, height);
    if b["chain_order"] != key || edge["cursor"] != key || key.as_str() >= before {
        return Err(incomplete("Unordered or inconsistent AVM block cursor"));
    }
    decode(text(b, "data")?)?;
    Ok(key)
}

impl Reader<'_> {
    pub(super) fn window(&mut self, meta: &Value) -> Result<Value> {
        let w = &meta["blockWindow"];
        let count = bound(w, "count")? as usize;
        let end = bound(w, "before")?;
        if count > LIMIT
            || meta["target"] != "acki-avm-v2"
            || meta["block"] != "window"
            || meta["prefix"] != ""
            || !meta["account"].is_null()
            || meta.get("events").is_some()
            || meta.get("eventBlocks").is_some()
            || *w != json!({"count":count,"before":end})
        {
            return Err(invalid(
                "Expected 1–256 AVM blocks without an account or event query",
            ));
        }
        let genesis = avm_genesis(meta)?;
        let url = format!("{}/graphql", self.endpoint.trim_end_matches('/'));
        let mut before = cursor(end, &"00".repeat(34), 0);
        let mut seen = BTreeSet::new();
        let mut positions = BTreeSet::new();
        let mut ids = Vec::new();
        while ids.len() < count {
            let n = PAGE.min(count - ids.len());
            let response = self.exchange(&url, query(n, &before))?;
            let page = &response["data"]["blockchain"]["blocks"];
            let info = &page["pageInfo"];
            let edges = page["edges"]
                .as_array()
                .ok_or_else(|| incomplete("Missing block page"))?;
            if response.get("errors").is_some()
                || edges.is_empty()
                || edges.len() > n
                || !info["hasPreviousPage"].is_boolean()
                || info["startCursor"] != edges[0]["cursor"]
                || (ids.len() + edges.len() < count && info["hasPreviousPage"] != true)
            {
                return Err(incomplete("Truncated or inconsistent AVM block page"));
            }
            for edge in edges.iter().rev() {
                before = check(edge, &before, end)?;
                let b = &edge["node"];
                let id = text(b, "block_id")?;
                if !seen.insert(id.to_owned())
                    || !positions.insert((text(b, "thread_id")?.to_owned(), b["seq_no"].as_u64()))
                {
                    return Err(incomplete("Repeated block or thread position"));
                }
                ids.push(id.to_owned());
            }
        }
        ids.reverse();
        Ok(json!({
            "schema":"wc/avm-window/1","anchor":"block-window","target":meta["target"],
            "network":meta["network"],"genesis":genesis,"genesisTrust":"configured",
            "endpoint":meta["endpoint"],"observedAt":meta["observedAt"],
            "projectLockSha256":meta["projectLockSha256"], "window":w, "blocks":ids,
            "pages":self.calls,"adapter":"block-manager/graphql","historicalEligible":false,
            "trust":{"source":"provider","inclusion":"unchecked","finality":"unchecked",
                "chainOrder":"provider","completeHistory":false}
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        acquire::{collect, reconstruct},
        project::{Files, json_bytes},
    };

    // Transport controls only. Real blocks still have to pass the isolated SDK.
    fn edge(time: u32, height: u64) -> Value {
        let thread = "00".repeat(34);
        let key = cursor(time, &thread, height);
        json!({"cursor":key,"node":{"block_id":format!("{height:064x}"),
            "height":height,"seq_no":height,"gen_utime":time,"thread_id":thread,"chain_order":key,
            "proof_block_refs":["11".repeat(32)],"block_merkle_tree_leaves":vec!["22".repeat(32);16],
            "data":"AA=="}})
    }

    fn captured() -> (Value, Files) {
        let meta = json!({"schema":"wc/snapshot-request/1","endpoint":"https://reader.example",
            "network":"test","observedAt":"20","target":"acki-avm-v2","block":"window",
            "genesis":"configured","account":null,"prefix":"","blockWindow":{"count":3,"before":20}});
        let mut files = Files::new();
        let latest = cursor(20, &"00".repeat(34), 0);
        let previous = cursor(19, &"00".repeat(34), 16);
        let page1 = vec![edge(19, 16), edge(19, 17)];
        let page2 = vec![edge(18, 15)];
        for (i, (before, rows, n)) in [(latest, page1, 3), (previous, page2, 1)]
            .into_iter()
            .enumerate()
        {
            let req = json!({"url":"https://reader.example/graphql","body":query(n,&before)});
            let res = json!({"data":{"blockchain":{"blocks":{
                "pageInfo":{"hasPreviousPage":i==0,"startCursor":rows[0]["cursor"]},"edges":rows
            }}}});
            files.insert(format!("rpc/{i:03}.request.json"), json_bytes(&req));
            files.insert(format!("rpc/{i:03}.response.json"), json_bytes(&res));
        }
        (meta, files)
    }

    #[test]
    fn replay_pages_across_seconds_and_height_widths() {
        let (meta, files) = captured();
        let (facts, raw) = collect(&meta, Some(&files)).unwrap();
        assert_eq!(facts, reconstruct(&raw).unwrap());
        assert_eq!(facts["pages"], 2);
        assert_eq!(facts["blocks"][0], format!("{:064x}", 15));
        assert_eq!(facts["blocks"][2], format!("{:064x}", 17));
        assert_eq!(facts["trust"]["completeHistory"], false);
        assert_eq!(
            cursor(1798329501, &"00".repeat(34), 2120875),
            format!("76b30549d0067{}5205cab", "00".repeat(34))
        );
    }

    #[test]
    fn a_window_cannot_hide_a_query_or_skip_earlier_pages() {
        let (meta, files) = captured();
        for (key, value) in [
            ("target", json!("near-wasm-v1")),
            ("account", json!("other")),
            ("events", json!(true)),
            ("block", json!("latest")),
            ("prefix", json!("AA==")),
            ("genesis", json!("")),
            ("blockWindow", json!({"count":257,"before":20})),
            ("blockWindow", json!({"count":0,"before":20})),
            ("blockWindow", json!({"count":1,"before":0})),
        ] {
            let mut altered = meta.clone();
            altered[key] = value;
            assert!(collect(&altered, Some(&files)).is_err(), "{key}");
        }
        let (_, mut raw) = collect(&meta, Some(&files)).unwrap();
        raw.insert("rpc/001.request.json".into(), b"{}".to_vec());
        assert!(reconstruct(&raw).is_err());
    }

    #[test]
    fn reject_repeated_unordered_or_truncated_edges() {
        let (meta, files) = captured();
        let name = "rpc/000.response.json";
        for (path, value) in [
            ("/pageInfo/hasPreviousPage", json!(false)),
            ("/pageInfo/startCursor", json!("different")),
            (
                "/edges/1/node/block_id",
                edge(19, 16)["node"]["block_id"].clone(),
            ),
            ("/edges/1/node/seq_no", json!(16)),
            ("/edges/1/node/chain_order", json!("mismatch")),
            ("/edges/1/node/gen_utime", json!(20)),
            ("/edges/1/node/proof_block_refs", json!([])),
            ("/edges/1/node/data", json!("*")),
            ("/edges/1/node/block_merkle_tree_leaves/9", json!("bad")),
            ("/edges/1", edge(20, 19)),
            ("/edges/1", edge(18, 13)),
            ("/edges/1", edge(19, 16)),
        ] {
            let mut raw = files.clone();
            let mut res: Value = serde_json::from_slice(&raw[name]).unwrap();
            *res["data"]["blockchain"]["blocks"]
                .pointer_mut(path)
                .unwrap() = value;
            raw.insert(name.into(), json_bytes(&res));
            assert!(collect(&meta, Some(&raw)).is_err(), "{path}");
        }
    }
}
