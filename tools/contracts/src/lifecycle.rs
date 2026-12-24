//! Independent, fixture-specific audit of the stand's batch and fallback journal.
use crate::{Problem, Result, incomplete, wire};
use serde_json::{Value, json};

fn bad(s: &str) -> Problem {
    Problem(4, "BATCH_CONTRADICTION", s.into())
}
fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| incomplete(format!("Missing {k}")))
}
fn bytes(v: &Value, k: &str, size: usize) -> Result<Vec<u8>> {
    hex::decode(field(v, k)?)
        .ok()
        .filter(|b| b.len() == size)
        .ok_or_else(|| incomplete(format!("Invalid {k}")))
}
fn rows<'a>(v: &'a Value, k: &str, len: usize) -> Result<&'a [Value]> {
    v[k].as_array()
        .filter(|a| a.len() == len)
        .map(Vec::as_slice)
        .ok_or_else(|| incomplete(format!("Expected {len} {k}")))
}
pub fn audit(v: &Value) -> Result<Value> {
    let owner = bytes(v, "owner", 32)?;
    let calls = rows(v, "calls", 3)?;
    let states = rows(v, "states", 3)?;
    let final_state = &v["final"];
    let receipts = rows(final_state, "receipts", 8)?;
    let replay = &v["replay"];
    if replay["status"] != "ok"
        || replay["receipt_count"] != 8
        || replay["accepted_input_count"] != 8
        || final_state["accepted_input_count"] != 8
        || final_state["queue"]["message_count"] != 0
    {
        return Err(incomplete("Incomplete or unsettled stand journal"));
    }
    for k in [
        "account_state_root",
        "registry_root",
        "cumulative_fee_shells",
    ] {
        if field(replay, k)? != field(final_state, k)?
            || field(replay, k)? != field(&receipts[7], k)?
        {
            return Err(bad("Replay roots or fees differ"));
        }
    }
    let mut total = 0_u128;
    let mut ids = std::collections::BTreeSet::new();
    for (i, r) in receipts.iter().enumerate() {
        if !ids.insert(bytes(r, "message_id", 32)?) || r["height"] != i + 1 {
            return Err(incomplete("Duplicate or unordered journal"));
        }
        total = total
            .checked_add(
                wire::decimal(&r["charged_shells"]).ok_or_else(|| incomplete("Missing charge"))?,
            )
            .ok_or_else(|| incomplete("Charge sum overflow"))?;
        if wire::decimal(&r["cumulative_fee_shells"]) != Some(total) {
            return Err(bad("Cumulative charge differs"));
        }
    }
    let mut expected = vec![0; 16];
    expected.extend_from_slice(&owner);
    let mut invocations = Vec::new();
    let code = field(&states[0], "selected_code_id")?;
    let hash = field(&calls[0]["memory_check"]["runs"][0], "code_hash")?;
    for (i, (call, after)) in calls.iter().zip(states).enumerate() {
        let m = "process_message";
        let b = "process_batch";
        let sequence = match i {
            0 => vec![m],
            1 => vec![m, b],
            _ => vec![m, b, m, m],
        };
        let trace = &call["memory_check"];
        if trace["passed"] != true
            || call["status"] != "ok"
            || after["status"] != "ok"
            || call["method"] != "counter.add"
            || field(call, "selected_code_id")? != code
            || field(after, "selected_code_id")? != code
            || field(after, "address")? != field(&states[0], "address")?
        {
            return Err(incomplete(format!(
                "Call {i} has no consistent execution identity"
            )));
        }
        let runs = rows(trace, "runs", sequence.len())?;
        for (run, entry) in runs.iter().zip(&sequence) {
            if field(run, "entrypoint")? != *entry
                || field(run, "code_hash")? != hash
                || run["rejected_growths"] != 0
            {
                return Err(bad("Unexpected executor path or code hash"));
            }
        }
        invocations.push(sequence);
        match i {
            0 => {
                expected[1] = 1;
                expected[2] = 1;
                expected[12] = 1;
            }
            1 => {
                expected[0] = 1;
                expected[2] += 1 + 2;
                expected[3..6].copy_from_slice(&[2, 1, 2]);
            }
            _ => {
                expected[1] += 2;
                expected[2] += 4 + 5;
                expected[13..15].copy_from_slice(&[4, 5]);
            }
        }
        if bytes(call, "raw_state", 48)? != expected || bytes(after, "raw_state", 48)? != expected {
            return Err(bad("Ordered effects, counters or protected key differ"));
        }
    }
    if final_state["counters"]["message_executor_calls"] != 7 {
        return Err(bad("Expected seven executor invocations"));
    }
    Ok(
        json!({"scope":"wc-batch-fixture","invocations":invocations,"codeHash":hash,"logicalInputs":[[1],[1,2],[4,5]],
        "committed":{"batch":1,"isolated":3,"sum":expected[2]},"chargedShells":total.to_string(),"pagePricing":"not-observed"}),
    )
}
