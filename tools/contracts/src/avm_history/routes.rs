//! Export observed wire inputs. A provider thread is a search hint, never a partition proof.
use super::{amount, array, text};
use crate::{Result, digest, incomplete};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

fn row<'a>(blocks: &BTreeMap<&str, &'a Value>, at: &Value, id: &str) -> Result<&'a Value> {
    let block = blocks
        .get(text(at, "block")?)
        .ok_or_else(|| incomplete("Missing route block"))?;
    let item = at["queueIndex"]
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .and_then(|i| block["queueInternal"].get(i))
        .ok_or_else(|| incomplete("Missing route item"))?;
    if item["messageId"] != id
        || item["position"] != at["position"]
        || item["location"] != at["location"]
    {
        return Err(incomplete("Route differs from the observed queue"));
    }
    Ok(item)
}

pub(super) fn export(blocks: &[Value], links: &Value) -> Result<Value> {
    let mut by_id = BTreeMap::new();
    let mut orders = BTreeSet::new();
    let mut positions = BTreeSet::new();
    let mut threads = BTreeSet::new();
    let mut views = BTreeSet::new();
    let mut configs = BTreeSet::new();
    let mut records = 0;
    for block in blocks {
        let id = text(block, "blockId")?;
        let seq = block["providerSeqNo"]
            .as_u64()
            .ok_or_else(|| incomplete("Missing provider sequence number"))?;
        if by_id.insert(id, block).is_some()
            || !positions.insert((text(block, "providerThread")?, seq))
            || block["chainOrder"]
                .as_str()
                .is_some_and(|s| !orders.insert(s))
        {
            return Err(incomplete("Conflicting block windows"));
        }
        threads.insert(text(block, "providerThread")?);
        views.insert(text(block, "routingViewId")?);
        configs.insert(text(block, "configHash")?);
        records += array(block, "queueInternal")?.len();
    }
    let mut parents = 0;
    let mut continuous = 0;
    for block in blocks {
        if let Some(parent) = by_id.get(text(block, "parentId")?) {
            parents += 1;
            if parent["nextStateRoots"] == block["previousStateRoots"] {
                continuous += 1;
            }
        }
    }

    let mut cases = vec![];
    let mut open = vec![];
    let mut same_block = 0;
    let mut different = 0;
    let mut reserve = 0u128;
    for call in array(links, "calls")? {
        if call["sameDapp"] != true
            || call["deploy"] != false
            || call["source"] == call["destination"]
        {
            continue;
        }
        // The link checker has already excluded credits and replies, verified
        // both positions and rejected cycles. Preserve partial observations.
        let id = text(call, "messageId")?;
        let evidence = array(call, "evidence")?;
        let (sent, received) = match (text(call, "delivery")?, evidence) {
            ("same-block", [at]) => {
                same_block += 1;
                (at, at)
            }
            ("produced-consumed", [a, b]) if a["location"] == "produced" => (a, b),
            ("produced-consumed", [a, b]) => (b, a),
            _ => {
                open.push(json!({"messageId":id,"delivery":call["delivery"]}));
                continue;
            }
        };
        let request = row(&by_id, sent, id)?;
        let delivery = row(&by_id, received, id)?;
        if request["wireHex"] != delivery["wireHex"] {
            return Err(incomplete("Different wire bytes at delivery"));
        }
        let wire = hex::decode(text(request, "wireHex")?)
            .map_err(|_| incomplete("Invalid route bytes"))?;
        let crosses = sent["providerThread"] != received["providerThread"];
        different += usize::from(crosses);
        reserve = reserve
            .checked_add(amount(request, "reserveShells")?)
            .ok_or_else(|| incomplete("Window reserve exceeds u128"))?;
        cases.push(json!({
            "messageId":id,"wireHex":request["wireHex"],"wireSha256":digest(&wire),
            "originBlock":sent["block"],"deliveryBlock":received["block"],
            "differentProviderThreads":crosses
        }));
    }
    Ok(json!({
        "schema":"wc/avm-route-inputs/1","scope":"ordinary-distinct-same-dapp",
        "counts":{"blocks":blocks.len(),"parentLinks":parents,"matchingStateRoots":continuous,
            "queueRecords":records,"replayable":cases.len(),"sameBlock":same_block,
            "paired":cases.len()-same_block,"differentProviderThreads":different,"unpaired":open.len()},
        "providerThreads":threads,"routingViewIds":views,"configHashes":configs,
        "reserveShells":reserve.to_string(),"cases":cases,"unpaired":open,
        "activePartitions":"unverified","perCallMeter":"unavailable","settlement":"unknown",
        "completeHistory":false
    }))
}
