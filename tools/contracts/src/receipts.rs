//! Deterministic checks over captured NEAR receipt facts. Does not execute a contract.
use crate::{Result, incomplete, invalid};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// Audit explicit receipt/action facts; unknown or omitted facts remain incomplete.
pub fn audit(input: &Value) -> Result<Value> {
    let receipts = input
        .get("receipts")
        .and_then(Value::as_array)
        .ok_or_else(|| incomplete("receipts must be supplied"))?;
    if receipts.is_empty() {
        return Err(incomplete("empty receipt list"));
    }
    let mut by_id = BTreeMap::new();
    for r in receipts {
        let id = req_str(r, "id")?;
        if by_id.insert(id, r).is_some() {
            return Err(invalid(format!("duplicate receipt {id}")));
        }
    }
    let mut edges = BTreeSet::new();
    for (id, r) in &by_id {
        for child in array_str(r, "children")? {
            if !by_id.contains_key(child) {
                return Err(incomplete(format!("receipt {id} child {child} missing")));
            }
            if *id == child || !edges.insert((id.to_string(), child.to_string())) {
                return Err(invalid("Duplicate or self edge"));
            }
        }
        let actions = r
            .get("actions")
            .and_then(Value::as_array)
            .ok_or_else(|| incomplete(format!("receipt {id} actions absent")))?;
        if actions.is_empty()
            || r["committed"].as_bool().is_none()
            || actions.iter().any(|a| {
                !matches!(
                    a["outcome"].as_str(),
                    Some("success" | "failure" | "skipped")
                )
            })
        {
            return Err(incomplete(format!(
                "receipt {id} lacks action or commit status"
            )));
        }
        if let Some((idx, _)) = actions
            .iter()
            .enumerate()
            .find(|(_, a)| a.get("outcome").and_then(Value::as_str) == Some("failure"))
        {
            if r.get("committed").and_then(Value::as_bool) == Some(true) {
                return Err(invalid(format!(
                    "receipt {id} committed despite action {idx} failure"
                )));
            }
            if r.get("committed").and_then(Value::as_bool).is_none() {
                return Err(incomplete(format!(
                    "receipt {id} action rollback status absent"
                )));
            }
        }
    }
    let mut callback_orders = Vec::new();
    for (id, r) in &by_id {
        if r.get("kind").and_then(Value::as_str) == Some("callback") {
            let results = r
                .get("promiseResults")
                .and_then(Value::as_array)
                .ok_or_else(|| incomplete(format!("callback {id} promise results absent")))?;
            let expected = r
                .get("expectedResultCount")
                .and_then(Value::as_u64)
                .ok_or_else(|| incomplete("expectedResultCount absent"))?
                as usize;
            if results.len() != expected {
                return Err(incomplete(format!(
                    "callback {id} has {} of {expected} results",
                    results.len()
                )));
            }
            let indexes: Vec<_> = results
                .iter()
                .map(|x| x.get("index").and_then(Value::as_u64))
                .collect();
            if indexes
                .iter()
                .enumerate()
                .any(|(i, x)| *x != Some(i as u64))
            {
                return Err(invalid(format!(
                    "callback {id} results are not dependency-index ordered"
                )));
            }
            callback_orders
                .push(json!({"receipt":id,"resultCount":results.len(),"order":"dependency-index"}));
        }
    }
    let yield_report = audit_yields(input)?;
    let ft_report = audit_ft(input)?;
    Ok(
        json!({"schema":"wc/near-receipts/1","claim":"captured-facts","receipts":by_id.len(),"edges":edges.len(),"callbacks":callback_orders,"yield":yield_report,"ftResolver":ft_report,"runtimeExecution":"not-performed","finality":"not-verified"}),
    )
}

fn audit_yields(input: &Value) -> Result<Value> {
    let Some(ys) = input.get("yields") else {
        return Ok(json!({"status":"not-supplied"}));
    };
    let ys = ys
        .as_array()
        .ok_or_else(|| incomplete("yields must be array"))?;
    for y in ys {
        let id = req_str(y, "id")?;
        let terms = y
            .get("terminals")
            .and_then(Value::as_array)
            .ok_or_else(|| incomplete(format!("yield {id} terminal list absent")))?;
        if terms.len() != 1 {
            return Err(invalid(format!(
                "yield {id} has {} terminal transitions",
                terms.len()
            )));
        }
        if !matches!(terms[0].as_str(), Some("success" | "timeout" | "resume")) {
            return Err(invalid(format!("yield {id} has unknown terminal")));
        }
    }
    Ok(json!({"status":"single-terminal-per-yield","count":ys.len()}))
}

fn audit_ft(input: &Value) -> Result<Value> {
    let Some(ft) = input.get("ftResolver") else {
        return Ok(json!({"status":"not-supplied"}));
    };
    match req_str(ft, "resolverStatus")? {
        "failed" => return Ok(json!({"status":"failed","settlement":"unknown"})),
        "success" => {}
        _ => return Err(incomplete("Unknown resolver status")),
    }
    let original = decimal(ft, "amount")?;
    let unused = match req_str(ft, "peerStatus")? {
        "success" => decimal(ft, "unused")?,
        "failed" | "oversized" | "malformed" => original,
        _ => return Err(incomplete("Unknown FT return path")),
    };
    let balance = decimal(ft, "receiverAtResolution")?;
    let amount = original.min(unused).min(balance);
    let registered = ft["senderRegistered"]
        .as_bool()
        .ok_or_else(|| incomplete("senderRegistered missing"))?;
    let (refund, burned) = if registered { (amount, 0) } else { (0, amount) };
    let used = original - refund;
    for (field, expected) in [("used", used), ("refund", refund), ("burned", burned)] {
        if decimal(ft, field)? != expected {
            return Err(crate::Problem(
                4,
                "FT_MISMATCH",
                format!("/ftResolver/{field}: expected {expected}"),
            ));
        }
    }
    Ok(
        json!({"status":"consistent","amount":original.to_string(),"used":used.to_string(),"refund":refund.to_string(),"burned":burned.to_string()}),
    )
}

fn req_str<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v.get(k)
        .and_then(Value::as_str)
        .ok_or_else(|| incomplete(format!("missing {k}")))
}
fn array_str<'a>(v: &'a Value, k: &str) -> Result<Vec<&'a str>> {
    v.get(k)
        .and_then(Value::as_array)
        .ok_or_else(|| incomplete(format!("missing {k}")))?
        .iter()
        .map(|x| {
            x.as_str()
                .ok_or_else(|| incomplete("array item must be string"))
        })
        .collect()
}
fn decimal(v: &Value, k: &str) -> Result<u128> {
    crate::wire::decimal(&v[k])
        .ok_or_else(|| incomplete(format!("{k} must be a decimal u128 string")))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn base() -> Value {
        json!({"receipts":[{"id":"root","children":["child","cb"],"actions":[{"outcome":"success"},{"outcome":"success"}],"committed":true},{"id":"child","children":[],"actions":[{"outcome":"failure"}],"committed":false},{"id":"cb","kind":"callback","children":[],"actions":[{"outcome":"success"}],"committed":true,"expectedResultCount":2,"promiseResults":[{"index":0,"status":"success"},{"index":1,"status":"failed"}]}],"yields":[{"id":"y","terminals":["timeout"]}],"ftResolver":{"resolverStatus":"success","peerStatus":"success","unused":"8","receiverAtResolution":"3","amount":"10","used":"7","refund":"3","burned":"0","senderRegistered":true}})
    }
    #[test]
    fn multi_receipt_commits_survive_child_failure_and_ft_refund() {
        assert_eq!(audit(&base()).ok().unwrap()["ftResolver"]["refund"], "3");
    }
    #[test]
    fn callback_missing_result_is_incomplete() {
        let mut x = base();
        x["receipts"][2]["promiseResults"] = json!([{"index":0,"status":"success"}]);
        assert!(audit(&x).is_err());
    }
    #[test]
    fn callback_order_is_checked() {
        let mut x = base();
        x["receipts"][2]["promiseResults"] = json!([{"index":1},{"index":0}]);
        assert!(audit(&x).is_err());
    }
    #[test]
    fn multiple_yield_terminals_rejected() {
        let mut x = base();
        x["yields"][0]["terminals"] = json!(["success", "timeout"]);
        assert!(audit(&x).is_err());
    }
    #[test]
    fn unregistered_ft_sender_burns_refund() {
        let mut x = base();
        x["ftResolver"]["senderRegistered"] = json!(false);
        x["ftResolver"]["used"] = json!("10");
        x["ftResolver"]["refund"] = json!("0");
        x["ftResolver"]["burned"] = json!("3");
        assert_eq!(audit(&x).ok().unwrap()["ftResolver"]["burned"], "3");
    }
    #[test]
    fn ft_observed_result_cannot_define_expected_refund() {
        let mut x = base();
        x["ftResolver"]["used"] = json!("8");
        x["ftResolver"]["refund"] = json!("2");
        assert_eq!(audit(&x).unwrap_err().0, 4);
        x["ftResolver"]["resolverStatus"] = json!("failed");
        assert_eq!(audit(&x).unwrap()["ftResolver"]["settlement"], "unknown");
    }
    #[test]
    fn action_rollback_and_parent_independent() {
        let mut x = base();
        x["receipts"][0]["actions"][1]["outcome"] = json!("failure");
        assert!(audit(&x).is_err());
    }
}
