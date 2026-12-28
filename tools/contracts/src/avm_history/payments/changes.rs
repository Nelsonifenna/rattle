//! Attribute whole-account images only for an isolated request and its reply.
//! A busy block, a missing preimage or an unconnected chain stays incomplete.
use super::{BTreeMap, Result, Value, array, coins, exact, hex_id, invalid, json, text};
use crate::avm_history::address;

const FIELDS: [&str; 4] = ["oldHash", "newHash", "previousBalances", "nextBalances"];
type Blocks<'a> = BTreeMap<&'a str, &'a Value>;

pub(super) fn validate(call: &Value, changes: &Value) -> Result<()> {
    exact(changes, &["originId", "sender", "receiver", "callback"])?;
    if call["callback"].is_null()
        || call["source"] == call["destination"]
        || !hex_id(text(changes, "originId")?)
    {
        return Err(invalid(
            "Expected an external origin, distinct actors and a requested callback",
        ));
    }
    for role in ["sender", "receiver", "callback"] {
        let row = &changes[role];
        if role == "callback" && row.is_null() {
            continue;
        }
        exact(row, &FIELDS)?;
        for k in ["oldHash", "newHash"] {
            if !hex_id(text(row, k)?) {
                return Err(invalid("Expected an account image hash"));
            }
        }
        coins(row, "previousBalances")?;
        coins(row, "nextBalances")?;
    }
    Ok(())
}

fn at<'a>(blocks: &Blocks<'a>, message: &Value, phase: &str) -> Option<&'a Value> {
    let location = message["evidence"]
        .as_array()?
        .iter()
        .find(|r| r["location"] == "same-block" || r["location"] == phase)?;
    blocks.get(location["block"].as_str()?).copied()
}

fn connected<'a>(blocks: &Blocks<'a>, start: &Value, mut end: &'a Value) -> bool {
    for _ in 0..blocks.len() {
        if end["blockId"] == start["blockId"] {
            return true;
        }
        let Some(parent) = end["parentId"].as_str().and_then(|id| blocks.get(id)) else {
            return false;
        };
        if parent["nextStateRoots"].is_null()
            || parent["nextStateRoots"] != end["previousStateRoots"]
        {
            return false;
        }
        end = parent;
    }
    false
}

fn cut(
    block: &Value,
    who: &str,
    inputs: &[&Value],
    messages: [&Value; 2],
) -> Result<Option<Value>> {
    let observed: Vec<_> = array(block, "incoming")?
        .iter()
        .filter(|m| m["destination"] == who)
        .map(|m| &m["messageId"])
        .collect();
    if observed.len() != inputs.len()
        || !inputs.iter().all(|id| observed.contains(id))
        || array(block, "queueInternal")?.iter().any(|m| {
            (m["source"] == who || m["destination"] == who) && !messages.contains(&&m["messageId"])
        })
    {
        return Ok(None);
    }
    let mut found = None;
    for update in array(block, "accountUpdates")? {
        if address(update)? != who {
            continue;
        }
        let body = &update["body"];
        if found.is_some()
            || update["operation"] != "Set"
            || body["oldHash"].is_null()
            || body["newHash"].is_null()
        {
            return Ok(None);
        }
        found = Some(json!({"oldHash":body["oldHash"],"newHash":body["newHash"],
            "previousBalances":body["previousBalances"],"nextBalances":body["nextBalances"]}));
    }
    Ok(found)
}

pub(super) fn observe(blocks: &Blocks<'_>, call: &Value) -> Result<Option<Value>> {
    let reply = &call["callback"];
    let (Some(send), Some(deliver), Some(back)) = (
        at(blocks, call, "produced"),
        at(blocks, call, "consumed"),
        at(blocks, reply, "consumed"),
    ) else {
        return Ok(None);
    };
    if !connected(blocks, send, deliver) || !connected(blocks, deliver, back) {
        return Ok(None);
    }
    let src = text(call, "source")?;
    let dst = text(call, "destination")?;
    let origins: Vec<_> = array(send, "incoming")?
        .iter()
        .filter(|m| m["destination"] == src && m["kind"] == "external")
        .map(|m| &m["messageId"])
        .collect();
    let [origin] = origins.as_slice() else {
        return Ok(None);
    };
    let pair = [&call["messageId"], &reply["messageId"]];
    let same = send["blockId"] == back["blockId"];
    let mut inputs = vec![*origin];
    if same {
        inputs.push(pair[1]);
    }
    let Some(sender) = cut(send, src, &inputs, pair)? else {
        return Ok(None);
    };
    let Some(receiver) = cut(deliver, dst, &[pair[0]], pair)? else {
        return Ok(None);
    };
    let callback = if same {
        Value::Null
    } else {
        let Some(change) = cut(back, src, &[pair[1]], pair)? else {
            return Ok(None);
        };
        if change["oldHash"] != sender["newHash"]
            || (!change["previousBalances"].is_null()
                && !sender["nextBalances"].is_null()
                && change["previousBalances"] != sender["nextBalances"])
        {
            return Ok(None);
        }
        change
    };
    Ok(Some(
        json!({"originId":origin,"sender":sender,"receiver":receiver,"callback":callback}),
    ))
}

// A patch can commit a hash even if the opening bytes were pruned. Keep
// comparing these hashes while the unavailable coin lists remain unknown.
pub(super) fn complete(observed: &Value) -> bool {
    ["sender", "receiver", "callback"].iter().all(|role| {
        let row = &observed[role];
        row.is_null() || FIELDS.iter().all(|k| !row[*k].is_null())
    })
}

pub(super) fn difference(i: usize, call: &Value, want: &Value, actual: &Value) -> Option<Value> {
    let mismatch = |path: &str, e: &Value, o: &Value| {
        json!({"kind":"payment","expectation":i,"messageId":call["messageId"],
        "path":format!("/findings/payments/checked/{i}/changes/{path}"),"expected":e,"observed":o,
        "evidence":if path.starts_with("callback"){&call["callback"]["evidence"]}else{&call["evidence"]}})
    };
    if want["originId"] != actual["originId"] {
        return Some(mismatch("originId", &want["originId"], &actual["originId"]));
    }
    for role in ["sender", "receiver", "callback"] {
        let (e, o) = (&want[role], &actual[role]);
        if e.is_null() != o.is_null() {
            return Some(mismatch(role, e, o));
        }
        for key in FIELDS {
            if !o[key].is_null() && e[key] != o[key] {
                return Some(mismatch(&format!("{role}/{key}"), &e[key], &o[key]));
            }
        }
    }
    None
}
