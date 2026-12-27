//! Link indexed events to message inputs. A batch can execute more than one input.
use super::{array, has_participant, text};
use crate::{Result, incomplete};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

type Input<'a> = (&'a str, &'a str, &'a str); // block, account, message
type Ordinal<'a> = (&'a str, u64);

fn execution(v: &Value, name: &str) -> Result<u64> {
    v["position"][name]
        .as_u64()
        .ok_or_else(|| incomplete("Missing local execution ordinal"))
}

fn consumer_inputs(history: &Value) -> Result<BTreeMap<Ordinal<'_>, Option<Input<'_>>>> {
    let mut ordinals = BTreeMap::<Ordinal<'_>, Option<Input<'_>>>::new();
    for block in array(history, "blockAssertions")? {
        let id = text(block, "blockId")?;
        for input in array(block, "incoming")? {
            // Consumed ranges expose a queue sequence, not an execution ordinal.
            // A batch can have several inputs. Never choose one by array order.
            if input["location"] == "same-block" {
                let key = (id, execution(input, "consumer")?);
                let row = (id, text(input, "destination")?, text(input, "messageId")?);
                ordinals
                    .entry(key)
                    .and_modify(|v| *v = None)
                    .or_insert(Some(row));
            }
        }
    }

    Ok(ordinals)
}

fn event_sources<'a>(history: &'a Value, gaps: &mut Vec<Value>) -> Result<Vec<&'a str>> {
    let blocks = array(history, "blockAssertions")?
        .iter()
        .map(|block| Ok((text(block, "blockId")?, block)))
        .collect::<Result<BTreeMap<_, _>>>()?;
    let mut sources = Vec::new();
    for source in array(&history["source"], "eventSources")? {
        sources.push(text(source, "indexSha256")?);
        if let Some(extra) = source["includeBlocks"].as_array() {
            for id in extra {
                let block = id
                    .as_str()
                    .and_then(|k| blocks.get(k))
                    .ok_or_else(|| incomplete("Missing included event block"))?;
                if !has_participant(block, std::slice::from_ref(&source["receiver"]))? {
                    gaps.push(json!({"code":"BLOCK_WITHOUT_PARTICIPANT","block":id,
                                     "account":source["receiver"]}));
                }
            }
        }
    }

    Ok(sources)
}

type Groups<'a> = BTreeMap<(&'a str, String, &'a str), Vec<usize>>;
fn checked_events(history: &Value) -> Result<Groups<'_>> {
    // The SDK validates the event payload. The driver also matches its hash and
    // both address halves to one incoming message in that particular block.
    let mut groups = BTreeMap::new();
    for (index, row) in array(history, "checked")?.iter().enumerate() {
        if row["messageMatched"] == true {
            let [Value::String(dapp), Value::String(account)] = array(row, "source")? else {
                return Err(incomplete("Missing event address"));
            };
            let who = format!("{dapp}:{account}");
            let key = (text(row, "block")?, who, text(row, "eventTxHash")?);
            groups.entry(key).or_insert_with(Vec::new).push(index);
        }
    }
    Ok(groups)
}

pub(super) fn analyze(
    history: &Value,
    findings: &Value,
    routes: &Value,
    required: &[String],
    gaps: &mut Vec<Value>,
) -> Result<Value> {
    let ordinals = consumer_inputs(history)?;
    let sources = event_sources(history, gaps)?;
    let groups = checked_events(history)?;
    let mut inputs = Vec::new();
    let mut by_input = BTreeMap::new();
    for ((block, account, input), events) in &groups {
        by_input.insert((*block, account.as_str(), *input), inputs.len());
        inputs
            .push(json!({"block":block,"account":account,"inputId":input,"checkedEvents":events}));
    }
    let mut balances = BTreeMap::new();
    for (index, row) in array(&findings["ledger"], "balances")?.iter().enumerate() {
        balances.insert((text(row, "block")?, text(row, "account")?), index);
    }
    let calls = array(&findings["links"], "calls")?
        .iter()
        .map(|c| Ok((text(c, "messageId")?, c)))
        .collect::<Result<BTreeMap<_, _>>>()?;
    let mut observed = BTreeSet::new();
    let mut used = BTreeSet::new();
    let mut linked = Vec::new();
    for case in array(routes, "cases")? {
        let id = text(case, "messageId")?;
        let call = calls
            .get(id)
            .ok_or_else(|| incomplete("Missing route call"))?;
        let src = text(call, "source")?;
        let dst = text(call, "destination")?;
        let origin = text(case, "originBlock")?;
        let delivery = text(case, "deliveryBlock")?;
        let producer = if call["delivery"] == "same-block" {
            let n = execution(&call["evidence"][0], "producer")?;
            ordinals
                .get(&(origin, n))
                .copied()
                .flatten()
                .filter(|&(_, account, _)| account == src)
                .and_then(|key| by_input.get(&key))
        } else {
            // An outbound bundle has a slot and index but no producer ordinal.
            None
        };
        let receiver = by_input.get(&(delivery, dst, id));
        let reply = &call["callback"];
        let callback = if reply["bothDelivered"] == true {
            let at = array(reply, "evidence")?
                .iter()
                .find(|at| at["location"] != "produced")
                .ok_or_else(|| incomplete("Missing callback delivery"))?;
            by_input.get(&(text(at, "block")?, src, text(reply, "messageId")?))
        } else {
            None
        };
        if producer.is_some() || receiver.is_some() || callback.is_some() {
            observed.insert(id);
            used.extend(
                [producer, receiver, callback]
                    .into_iter()
                    .flatten()
                    .copied(),
            );
            linked.push(json!({
                "messageId":id, "producer":producer,"receiver":receiver,"callback":callback,
                "senderBalance":balances.get(&(origin, src)),
                "receiverBalance":balances.get(&(delivery, dst))
            }));
        }
    }
    if linked.is_empty() {
        gaps.push(json!({"code":"NO_EVENT_LINK"}));
    }
    for id in required {
        if !observed.contains(id.as_str()) {
            gaps.push(json!({"code":"REQUIRED_EVENT_LINK_UNOBSERVED","messageId":id}));
        }
    }
    // One execution can receive a request and produce several more. Count
    // its events once even if they occur in several roles or source captures.
    let linked_events: usize = groups
        .values()
        .enumerate()
        .filter(|(index, _)| used.contains(index))
        .map(|(_, rows)| rows.len())
        .sum();
    Ok(json!({
        "sources":sources,"required":required,"inputs":inputs,"calls":linked,
        "counts":{"linkedCalls":linked.len(),"linkedInputs":used.len(),"linkedEvents":linked_events},
        "scope":"incoming-messages","balanceScope":"whole-block","settlement":"unknown"
    }))
}
