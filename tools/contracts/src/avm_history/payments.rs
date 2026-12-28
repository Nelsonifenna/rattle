//! Ordered assertions on observed queues. Account references describe whole blocks.
use super::{amount, array, currency, hex_id, text};
use crate::{Result, invalid, wire};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

mod changes;

pub(super) const LIMIT: u64 = 1024 * 1024;

fn exact(row: &Value, fields: &[&str]) -> Result<()> {
    if row
        .as_object()
        .is_none_or(|m| m.len() != fields.len() || fields.iter().any(|k| !m.contains_key(*k)))
    {
        return Err(invalid(format!(
            "Expected payment fields {}",
            fields.join(", ")
        )));
    }
    Ok(())
}

fn payload(row: &Value) -> Result<()> {
    if wire::decimal(&row["method"])
        .and_then(|n| u64::try_from(n).ok())
        .is_none()
        || !hex_id(text(row, "bodySha256")?)
    {
        return Err(invalid(
            "Expected a decimal method ID and lowercase body SHA-256",
        ));
    }
    amount(row, "reserveShells")?;
    coins(row, "value")
}

fn coins(row: &Value, key: &str) -> Result<()> {
    let mut previous = None;
    for coin in array(row, key)? {
        exact(coin, &["currencyId", "amount"])?;
        let id = currency(coin)?;
        if previous.is_some_and(|p| p >= id) {
            return Err(invalid("Expected strictly increasing ECC IDs"));
        }
        amount(coin, "amount")?;
        previous = Some(id);
    }
    Ok(())
}

pub(super) fn parse(bytes: &[u8], primary: &Value) -> Result<Value> {
    parse_inner(bytes, primary).map_err(|error| invalid(error.2))
}

fn parse_inner(bytes: &[u8], primary: &Value) -> Result<Value> {
    let v = wire::parse(bytes)?;
    exact(&v, &["schema", "network", "genesis", "calls"])?;
    if v["schema"] != "wc/avm-payments/1"
        || text(&v, "network")? != primary["network"]
        || text(&v, "genesis")? != primary["genesis"]
    {
        return Err(invalid(
            "Payment expectations must name the captured network and genesis",
        ));
    }
    let calls = array(&v, "calls")?;
    if !(1..=256).contains(&calls.len()) {
        return Err(invalid("Expected 1 to 256 payments"));
    }
    let mut ids = BTreeSet::new();
    for call in calls {
        let mut fields = vec![
            "messageId",
            "source",
            "destination",
            "method",
            "bodySha256",
            "value",
            "reserveShells",
            "callback",
        ];
        if let Some(changes) = call.get("changes") {
            fields.push("changes");
            changes::validate(call, changes)?;
        }
        exact(call, &fields)?;
        let id = text(call, "messageId")?;
        if !hex_id(id) || !ids.insert(id) {
            return Err(invalid("Expected unique payment message IDs"));
        }
        for k in ["source", "destination"] {
            if !text(call, k)?
                .split_once(':')
                .is_some_and(|(d, a)| hex_id(d) && hex_id(a))
            {
                return Err(invalid("Expected DApp and account IDs separated by ':'"));
            }
        }
        payload(call)?;
        let reply = &call["callback"];
        if !reply.is_null() {
            exact(
                reply,
                &[
                    "method",
                    "remoteStatus",
                    "bodySha256",
                    "reserveShells",
                    "value",
                ],
            )?;
            payload(reply)?;
            if reply["remoteStatus"]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .is_none()
            {
                return Err(invalid("Expected a u32 remote status"));
            }
        }
    }
    Ok(v)
}

// A missing delivery never suppresses a contradiction in bytes we do have.
// Check in request order, with send fields before the callback.
fn difference(index: usize, position: usize, want: &Value, call: &Value) -> Option<Value> {
    let mismatch = |path: &str, expected: &Value, observed: &Value, evidence: &Value| {
        json!({"kind":"payment","expectation":index,"messageId":want["messageId"],
            "path":format!("/findings/links/calls/{position}/{path}"),
            "expected":expected,"observed":observed,"evidence":evidence})
    };
    for key in [
        "source",
        "destination",
        "method",
        "bodySha256",
        "value",
        "reserveShells",
    ] {
        if want[key] != call[key] {
            return Some(mismatch(key, &want[key], &call[key], &call["evidence"]));
        }
    }
    let cb = &want["callback"];
    if cb["method"] != call["handler"] {
        return Some(mismatch(
            "handler",
            &cb["method"],
            &call["handler"],
            &call["evidence"],
        ));
    }
    let reply = &call["callback"];
    if !cb.is_null() && !reply.is_null() {
        for key in [
            "method",
            "remoteStatus",
            "bodySha256",
            "value",
            "reserveShells",
        ] {
            if cb[key] != reply[key] {
                return Some(mismatch(
                    &format!("callback/{key}"),
                    &cb[key],
                    &reply[key],
                    &reply["evidence"],
                ));
            }
        }
    }
    None
}

pub(super) fn compare(
    expected: &Value,
    findings: &Value,
    blocks: &[Value],
    gaps: &mut Vec<Value>,
) -> Result<(Value, Value)> {
    let calls = array(&findings["links"], "calls")?;
    let projected = array(expected, "calls")?
        .iter()
        .any(|c| c.get("changes").is_some());
    let blocks = blocks
        .iter()
        .map(|b| Ok((text(b, "blockId")?, b)))
        .collect::<Result<BTreeMap<_, _>>>()?;
    let unexpected_replies = array(&findings["links"], "gaps")?
        .iter()
        .filter(|gap| gap["code"] == "CALLBACK_LINK_AMBIGUOUS")
        .map(|gap| text(gap, "messageId"))
        .collect::<Result<BTreeSet<_>>>()?;
    let balances = array(&findings["ledger"], "balances")?
        .iter()
        .enumerate()
        .map(|(i, b)| Ok(((text(b, "block")?, text(b, "account")?), i)))
        .collect::<Result<BTreeMap<_, _>>>()?;
    let mut first = Value::Null;
    let mut prefix = 0;
    let mut checks = vec![];
    for (i, want) in array(expected, "calls")?.iter().enumerate() {
        let id = &want["messageId"];
        let mut row = json!({"messageId":id,"result":"incomplete","call":null,"balances":[]});
        let Some((pos, call)) = calls.iter().enumerate().find(|(_, c)| {
            c["messageId"] == *id && c["deploy"] == false && c["delivery"] != "ambiguous"
        }) else {
            gaps.push(json!({"code":"PAYMENT_UNOBSERVED_OR_AMBIGUOUS","messageId":id}));
            checks.push(row);
            continue;
        };
        let mut refs = BTreeSet::new();
        for message in [call, &call["callback"]]
            .into_iter()
            .filter(|v| !v.is_null())
        {
            for at in array(message, "evidence")? {
                for key in ["source", "destination"] {
                    if let Some(&j) = balances.get(&(text(at, "block")?, text(call, key)?)) {
                        refs.insert(j);
                    }
                }
            }
        }
        row["call"] = json!(pos);
        row["balances"] = json!(refs);
        let delivered = matches!(text(call, "delivery")?, "same-block" | "produced-consumed")
            && ((want["callback"].is_null()
                && !unexpected_replies.contains(text(call, "messageId")?))
                || (call["callback"]["bothDelivered"] == true
                    && matches!(
                        call["callback"]["delivery"].as_str(),
                        Some("same-block" | "produced-consumed")
                    )));
        if !delivered {
            gaps.push(json!({"code":"PAYMENT_PATH_INCOMPLETE","messageId":id}));
        }
        let mut diff = difference(i, pos, want, call);
        let mut complete = delivered;
        if delivered
            && let Some(changes) = want.get("changes")
            && diff.is_none()
        {
            if let Some(observed) = changes::observe(&blocks, call)? {
                diff = changes::difference(i, call, changes, &observed);
                complete = changes::complete(&observed);
                row["changes"] = observed;
            } else {
                complete = false;
            }
            if !complete {
                gaps.push(json!({"code":"PAYMENT_CHANGES_UNAVAILABLE","messageId":id}));
            }
        }
        if let Some(diff) = diff {
            if first.is_null() {
                first = diff;
            }
            row["result"] = json!("different");
        } else if complete {
            row["result"] = json!("matched");
            if prefix == i {
                prefix += 1;
            }
        }
        checks.push(row);
    }
    Ok((
        json!({"scope":if projected {"queue-and-account-observations"}else{"queue-observations"},
            "checked":checks,"matchedPrefix":prefix}),
        first,
    ))
}
