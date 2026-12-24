//! Read the action and refund receipts of the protocol 86 reservation fixture.
use crate::{Problem, Result, incomplete, wire};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| incomplete(format!("Missing {k}")))
}
fn list<'a>(v: &'a Value, k: &str) -> Result<&'a [Value]> {
    v[k].as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| incomplete(format!("Missing {k}")))
}
fn contradiction(s: &str) -> Problem {
    Problem(4, "RECEIPT_CONTRADICTION", s.into())
}
fn keyed<'a>(v: &'a Value, k: &str, id: &str) -> Result<BTreeMap<&'a str, &'a Value>> {
    let mut result = BTreeMap::new();
    for row in list(v, k)? {
        let name = field(row, id)?;
        if result.insert(name, row).is_some() {
            return Err(incomplete(format!("Duplicate {k} {name}")));
        }
    }
    Ok(result)
}
fn amount(v: &Value) -> Result<u128> {
    wire::decimal(v).ok_or_else(|| incomplete("Expected decimal yoctoNEAR"))
}

pub fn audit(doc: &Value) -> Result<Value> {
    audit_with_resume(doc, None)
}
/// The fixture's external yield ID must come from the peer's saved Borsh state.
/// Keep the standalone audit closed when the resume record is unavailable.
pub fn audit_with_resume(doc: &Value, resume: Option<(&str, &str)>) -> Result<Value> {
    let mut resumed = false;
    let d = &doc["result"];
    if d["final_execution_status"] != "FINAL" || !doc["error"].is_null() {
        return Err(incomplete("Missing final transaction results"));
    }
    let tx = &d["transaction"];
    let signer = field(tx, "signer_id")?;
    let key = field(tx, "public_key")?;
    if field(tx, "hash")? != field(&d["transaction_outcome"], "id")? {
        return Err(incomplete("Transaction identity differs"));
    }
    let refs = keyed(d, "receipts", "receipt_id")?;
    let outcomes = keyed(d, "receipts_outcome", "id")?;
    let mut inputs = BTreeSet::new();
    let mut outputs = BTreeSet::new();
    let origin = &d["transaction_outcome"]["outcome"];
    let root = field(&origin["status"], "SuccessReceiptId")?;
    if list(origin, "receipt_ids")? != [json!(root)] {
        return Err(incomplete("Expected one transaction root"));
    }
    let mut work = VecDeque::from([(root, None)]);
    let mut visited = BTreeSet::new();
    let mut transfers = Vec::new();
    let mut failed = Vec::new();
    let mut graph = Vec::new();
    let mut owed = BTreeMap::new();
    let mut paid = BTreeMap::new();
    let mut gas_parents = BTreeSet::new();
    let mut app = BTreeSet::new();
    while let Some((id, parent)) = work.pop_front() {
        if !visited.insert(id) {
            return Err(incomplete(format!("Repeated receipt {id}")));
        }
        let receipt = *refs
            .get(id)
            .ok_or_else(|| incomplete(format!("Missing receipt {id}")))?;
        let result = *outcomes
            .get(id)
            .ok_or_else(|| incomplete(format!("Missing outcome {id}")))?;
        let out = &result["outcome"];
        let receiver = field(receipt, "receiver_id")?;
        if field(out, "executor_id")? != receiver {
            return Err(incomplete(format!("Wrong receiver {id}")));
        }
        let body = &receipt["receipt"]["Action"];
        let actions = list(body, "actions")?;
        if actions.is_empty() {
            return Err(incomplete("Empty action list"));
        }
        if parent.is_none()
            && (tx["actions"] != body["actions"]
                || tx["receiver_id"] != receiver
                || receipt["predecessor_id"] != signer)
        {
            return Err(incomplete("Transaction root differs"));
        }
        let status = &out["status"];
        let failure = status["Failure"].is_object();
        let gas = out["gas_burnt"]
            .as_u64()
            .ok_or_else(|| incomplete(format!("Missing gas for {id}")))?;
        amount(&out["tokens_burnt"])?;
        if !status.is_object()
            || status.as_object().unwrap().len() != 1
            || !(failure
                || status["SuccessValue"].is_string()
                || status["SuccessReceiptId"].is_string())
        {
            return Err(incomplete("Unknown action status"));
        }
        let children = list(out, "receipt_ids")?;
        for child in children {
            work.push_back((
                child
                    .as_str()
                    .ok_or_else(|| incomplete("Invalid child ID"))?,
                Some(id),
            ));
        }
        if let Some(forward) = status["SuccessReceiptId"].as_str()
            && !children.contains(&json!(forward))
        {
            return Err(incomplete(format!("Missing forwarded result {forward}")));
        }
        let deps = list(body, "input_data_ids")?;
        if body["is_promise_yield"] == true {
            let (token, peer) = resume.ok_or_else(|| incomplete("Unbound yield input"))?;
            if resumed || deps != [json!(token)] || receiver != peer {
                return Err(incomplete("Unexpected yield dependency or receiver"));
            }
            resumed = true;
        } else {
            for item in deps {
                if !inputs.insert((
                    item.as_str().ok_or_else(|| incomplete("Invalid data ID"))?,
                    receiver,
                )) {
                    return Err(incomplete("Repeated dependency"));
                }
            }
        }
        let targets = list(body, "output_data_receivers")?;
        if let Some(forward) = status["SuccessReceiptId"].as_str() {
            let child = refs
                .get(forward)
                .ok_or_else(|| incomplete("Missing forwarded child"))?;
            if list(&child["receipt"]["Action"], "output_data_receivers")? != targets {
                return Err(incomplete("Forwarded output recipients differ"));
            }
        } else {
            for item in targets {
                if !outputs.insert((field(item, "data_id")?, field(item, "receiver_id")?)) {
                    return Err(incomplete("Duplicate output"));
                }
            }
        }
        if failure {
            failed.push(id)
        }
        if field(receipt, "predecessor_id")? == "system" {
            let parent = parent.ok_or_else(|| incomplete("Unexpected system root"))?;
            if actions.len() != 1 || !children.is_empty() || failure {
                return Err(incomplete(format!("Unsettled refund {id}")));
            }
            let value = amount(&actions[0]["Transfer"]["deposit"])?;
            if value == 0 {
                return Err(incomplete("Empty system refund"));
            }
            let kind = if field(body, "signer_id")? == "system" {
                if paid.insert(parent, (receiver, value)).is_some() {
                    return Err(incomplete("Duplicate balance refund"));
                }
                "deposit"
            } else {
                if receiver != signer
                    || body["signer_id"] != signer
                    || body["signer_public_key"] != key
                {
                    return Err(contradiction("Gas refund signer or key differs"));
                }
                if !gas_parents.insert(parent) {
                    return Err(incomplete("Duplicate gas refund"));
                }
                "gas"
            };
            transfers.push(json!({"id":id,"parent":parent,"receiver":receiver,"kind":kind,"yocto":value.to_string()}));
        } else {
            app.insert(id);
            if let Some(cause) = parent
                && receipt["predecessor_id"] != refs[cause]["receiver_id"]
            {
                return Err(incomplete("Child predecessor differs"));
            }
            if body["signer_id"] != signer || body["signer_public_key"] != key {
                return Err(incomplete(format!("Wrong signer for {id}")));
            }
            if !body["refund_to"].is_null() {
                field(body, "refund_to")?;
            }
            let mut attached = 0_u128;
            for action in actions {
                attached = attached
                    .checked_add(amount(&action["FunctionCall"]["deposit"])?)
                    .ok_or_else(|| incomplete("Deposit sum overflow"))?;
            }
            if failure && attached > 0 {
                let target = body["refund_to"]
                    .as_str()
                    .unwrap_or(field(receipt, "predecessor_id")?);
                owed.insert(id, (target, attached));
            }
        }
        graph.push(json!({"id":id,"parent":parent,"block":field(result,"block_hash")?,"receiver":receiver,
            "status":status,"inputs":body["input_data_ids"],"outputs":body["output_data_receivers"],
            "actions":actions,"gasBurnt":gas.to_string(),"tokensBurnt":out["tokens_burnt"],"logs":list(out,"logs")?}));
    }
    if resumed != resume.is_some()
        || refs.len() != visited.len()
        || outcomes.len() != visited.len()
        || inputs != outputs
    {
        return Err(incomplete("Disconnected receipts or missing dependency"));
    }
    // This fixture prepays enough for every function call to yield a gas refund.
    if let Some(missing) = app.difference(&gas_parents).next() {
        return Err(incomplete(format!("No gas refund for {missing}")));
    }
    if let Some(missing) = owed.keys().find(|k| !paid.contains_key(*k)) {
        return Err(incomplete(format!("No balance refund for {missing}")));
    }
    if owed != paid {
        return Err(contradiction(
            "Balance refund amount or destination differs",
        ));
    }
    let mut final_id = root;
    while let Some(forward) = outcomes[final_id]["outcome"]["status"]["SuccessReceiptId"].as_str() {
        final_id = forward
    }
    if d["status"] != outcomes[final_id]["outcome"]["status"] {
        return Err(incomplete("Forwarded result differs from final status"));
    }
    Ok(
        json!({"scope":"protocol-86-reservation-fixture","root":root,"graph":graph,"failures":failed,
        "refunds":transfers,"final":d["status"],"inclusion":"unchecked","historicalEligible":false}),
    )
}
