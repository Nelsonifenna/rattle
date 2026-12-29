use super::{Result, array, text};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

fn belongs(row: &Value, kind: &str, id: &str) -> bool {
    let src = row["source"].as_str().unwrap_or_default();
    let dst = row["destination"].as_str().unwrap_or_default();
    match kind {
        "message" => row["messageId"] == id,
        "account" => src == id || dst == id || row["callback"]["account"] == id,
        "dapp" => [src, dst]
            .iter()
            .any(|a| a.split_once(':').is_some_and(|(d, _)| d == id)),
        _ => false,
    }
}

pub(super) fn project(blocks: &[Value], links: &Value, kind: &str, id: &str) -> Result<Value> {
    let mut selected = BTreeSet::new();
    let mut edges = BTreeSet::new();
    let mut ambiguous = BTreeSet::new();
    let mut observations = vec![];
    let mut rejected = BTreeSet::new();
    let mut replies = BTreeMap::new();
    for call in array(links, "calls")? {
        if let Some(reply) = call["callback"]["messageId"].as_str() {
            replies.insert(reply, text(call, "messageId")?);
        }
    }
    for block in blocks {
        let inputs = array(block, "incoming")?;
        let queue = array(block, "queueInternal")?;
        for row in inputs
            .iter()
            .filter(|r| r["kind"] == "external")
            .chain(queue)
        {
            let mid = text(row, "messageId")?;
            if belongs(row, kind, id) {
                selected.insert(mid);
            }
            observations.push((mid, block, row));
        }
        // Ordinals are block-local. A queue sequence is not an execution ordinal.
        for row in queue {
            let child = text(row, "messageId")?;
            if let Some(parent) = row["callback"]["cause"].as_str() {
                if replies.get(child) == Some(&parent) {
                    edges.insert((parent, child, "callback"));
                } else {
                    rejected.insert(child);
                }
                continue;
            }
            if row["location"] == "consumed" {
                continue;
            }
            let candidates = inputs
                .iter()
                .filter(|r| r["destination"] == row["source"] && r["messageId"] != child);
            let producer = row["position"]["producer"].as_u64();
            // A batch can share one execution ordinal. Never use input order
            // to choose a parent, even for an exact ordinal match.
            let exact =
                |r: &&Value| producer.is_some() && r["position"]["consumer"].as_u64() == producer;
            let positioned = candidates.clone().any(|r| exact(&r));
            let mut possible = candidates.filter(|r| {
                if positioned {
                    exact(r)
                } else {
                    producer.is_none() || r["position"]["consumer"].is_null()
                }
            });
            if let Some(parent) = possible.next() {
                if let Some(other) = possible.next() {
                    ambiguous.insert(child);
                    for r in [parent, other].into_iter().chain(possible) {
                        ambiguous.insert(text(r, "messageId")?);
                    }
                } else {
                    let kind = if positioned {
                        "execution-position"
                    } else {
                        "isolated-input"
                    };
                    edges.insert((text(parent, "messageId")?, child, kind));
                }
            }
        }
    }
    let observed: BTreeSet<_> = observations.iter().map(|(id, _, _)| *id).collect();
    edges.retain(|(from, _, _)| observed.contains(from));
    let mut adjacent = BTreeMap::<_, Vec<_>>::new();
    for &(a, b, _) in &edges {
        adjacent.entry(a).or_default().push(b);
        adjacent.entry(b).or_default().push(a);
    }
    let mut pending: Vec<_> = selected.iter().copied().collect();
    while let Some(mid) = pending.pop() {
        if let Some(peers) = adjacent.get(mid) {
            for &peer in peers {
                if selected.insert(peer) {
                    pending.push(peer);
                }
            }
        }
    }
    let mut gaps = vec![];
    if selected.is_empty() {
        gaps.push(json!({"code":"NO_MATCH"}));
    }
    for mid in rejected.intersection(&selected) {
        gaps.push(json!({"code":"UNLINKED_CALLBACK","messageId":mid}));
    }
    for mid in ambiguous.intersection(&selected) {
        gaps.push(json!({"code":"AMBIGUOUS_ORIGIN","messageId":mid}));
    }
    gaps.extend(
        array(links, "gaps")?
            .iter()
            .filter(|g| {
                g["messageId"]
                    .as_str()
                    .is_some_and(|m| selected.contains(m))
            })
            .cloned(),
    );
    let calls: Vec<_> = array(links, "calls")?
        .iter()
        .filter(|c| {
            c["messageId"]
                .as_str()
                .is_some_and(|id| selected.contains(id))
        })
        .collect();
    let edges: Vec<_> = edges
        .iter()
        .filter(|(a, _, _)| selected.contains(a))
        .map(|(a, b, k)| json!({"from":a,"to":b,"kind":k}))
        .collect();
    observations.sort_by_key(|(_, b, _)| b["observedTime"].as_u64());
    let rows: Vec<_> = observations
        .into_iter()
        .filter(|(m, _, _)| selected.contains(m))
        .map(|(_, b, r)| {
            let mut row = r.clone();
            row.as_object_mut().unwrap().remove("wireHex");
            json!({"block":b["blockId"],"time":b["observedTime"],"message":row})
        })
        .collect();
    Ok(json!({"messageIds":selected,"observations":rows,"calls":calls,"edges":edges,"gaps":gaps}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_batch_has_no_unique_parent_in_either_order() {
        let input = |id: &str| json!({"messageId":id,"source":"a:x","destination":"b:y","location":"same-block","position":{"consumer":3}});
        let child = json!({"messageId":"child","source":"b:y","destination":"c:z","location":"same-block","position":{"producer":3}});
        let links = json!({"calls":[],"gaps":[]});
        for ids in [["first", "second"], ["second", "first"]] {
            let parents = ids.map(input);
            let block = json!({"incoming":parents,"queueInternal":[parents[0],parents[1],child]});
            let report = project(std::slice::from_ref(&block), &links, "account", "b:y").unwrap();
            assert_eq!(report["edges"], json!([]));
            for id in ["first", "second", "child"] {
                let single = project(std::slice::from_ref(&block), &links, "message", id).unwrap();
                assert_eq!(single["messageIds"], json!([id]));
                assert_eq!(
                    single["gaps"],
                    json!([{"code":"AMBIGUOUS_ORIGIN","messageId":id}])
                );
            }
        }
    }

    #[test]
    fn only_connect_branches_to_their_own_execution() {
        let input = json!({"kind":"external","messageId":"root","destination":"a:x"});
        let first = json!({"messageId":"first","source":"a:x","destination":"b:y","position":{"producer":0,"consumer":1}});
        let next = |id: &str| json!({"messageId":id,"source":"b:y","destination":"c:z","position":{"producer":1,"consumer":2}});
        let mut block =
            json!({"incoming":[input,first],"queueInternal":[first,next("child"),next("sibling")]});
        let other = json!({"incoming":[],"queueInternal":[next("other")]});
        let links = json!({"calls":[],"gaps":[]});
        for (kind, id) in [
            ("message", "child"),
            ("message", "root"),
            ("account", "a:x"),
            ("dapp", "a"),
        ] {
            let r = project(&[block.clone(), other.clone()], &links, kind, id).unwrap();
            assert_eq!(
                r["messageIds"],
                json!(["child", "first", "root", "sibling"])
            );
            assert_eq!(r["edges"].as_array().unwrap().len(), 3);
        }
        block["incoming"]
            .as_array_mut()
            .unwrap()
            .push(json!({"kind":"external","messageId":"other-root","destination":"a:x"}));
        let r = project(&[block], &links, "message", "root").unwrap();
        assert_eq!(r["gaps"][0]["code"], "AMBIGUOUS_ORIGIN");
        assert_eq!(r["messageIds"], json!(["root"]));
        assert_eq!(
            project(&[], &links, "message", "missing").unwrap()["gaps"][0]["code"],
            "NO_MATCH"
        );
    }
}
