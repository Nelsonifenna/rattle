//! Cross-check the two payment phases against an SDK 0.7.7 journal.
use crate::{Problem, Result, incomplete};
use serde_json::{Value, json};

fn bad(msg: &str) -> Problem {
    Problem(4, "MEMORY_CONTRADICTION", msg.into())
}
fn amount(v: &Value) -> Result<u128> {
    v.as_str()
        .and_then(|s| s.parse::<u128>().ok().filter(|n| n.to_string() == s))
        .ok_or_else(|| incomplete("Expected decimal amount"))
}
fn preview(v: &Value, reserve: u64) -> Result<&Value> {
    let p = &v["memory_payment_preview"];
    let rows = p["receipts"]
        .as_array()
        .filter(|a| a.len() == 1)
        .ok_or_else(|| incomplete("Expected a single payment receipt"))?;
    let r = &rows[0];
    let m = &r["memory_payment"];
    if v["failed"] != 0
        || v["test_calls"] != 1
        || v["passed"] != false
        || p["payment_failed"] != 1
        || p["canonical_effects_committed"] != false
        || p["initial_pages"] != 1
        || p["memory_page_price"] != 1753
        || p["declared_maximum_bytes"] != 33554432
        || r["entrypoint"] != "process_message"
        || r["compute_fuel_budget"] != reserve * 1_000_000
        || m["initial_pages"] != 1
        || m["memory_page_price"] != 1753
        || m["fuel_per_shell"] != 1_000_000
        || m["minimum_memory_units"] != "1753"
        || m["route"] != "paid"
        || m["page_bytes"] != 65536
        || m["guest_effects_allowed"] != false
        || m["payment_sufficient"] != false
        || m["vm_status"] != 56
        || amount(&m["reserve_shells"])? != u128::from(reserve)
        || amount(&m["total_charged_shells"])? != u128::from(reserve)
        || m["remaining_reserve_shells"] != "0"
        || m["remaining_reserve_to"] != "burn"
    {
        return Err(bad("Payment terms, charge or status differ"));
    }
    Ok(m)
}

pub fn audit(v: &Value) -> Result<Value> {
    let first = preview(&v["preflight"], 0)?;
    let end = preview(&v["end"], 1)?;
    if first["preflight_passed"] != false
        || first["compute_fuel_used"] != 0
        || first["total_required_shells"] != "0"
        || ["guest_vm_status", "memory_fee_units", "pages_at_end"]
            .iter()
            .any(|k| first.get(k) != Some(&Value::Null))
    {
        return Err(bad("Preflight cannot include guest work"));
    }
    let call = &v["call"];
    let guest = &v["guest"];
    let run = &call["memory_check"]["runs"][0];
    let used = amount(&guest["fuel_used"])?;
    let pages = end["pages_at_end"]
        .as_u64()
        .filter(|n| (1..=512).contains(n))
        .ok_or_else(|| incomplete("Ending pages"))?;
    let fee = u128::from(pages) * 1753;
    if used == 0
        || used > 1_000_000
        || end["compute_fuel_used"] != used as u64
        || end["preflight_passed"] != true
        || end["guest_vm_status"] != 0
        || end["memory_fee_units"] != fee.to_string()
        || (used + fee).div_ceil(1_000_000) != 2
        || end["total_required_shells"] != "2"
        || guest["result"] != "ok"
        || guest["vm_status"] != 0
        || guest["fuel_budget"] != 1_000_000
        || guest["entrypoint"] != "process_message"
        || run["entrypoint"] != "process_message"
        || run["initial_bytes"] != 65536
        || run["peak_bytes"] != pages * 65536
        || run["rejected_growths"] != 0
        || run["code_hash"] != guest["code_hash"]
        || guest["code_hash"].as_str().is_none_or(|h| h.len() != 64)
    {
        return Err(bad("Guest result, meter or page payment differs"));
    }
    let before = &v["before"];
    let after = &v["after"];
    let state = before["raw_state"]
        .as_str()
        .filter(|s| {
            s.len() == 96 && s.starts_with("01") && s.bytes().all(|c| c.is_ascii_hexdigit())
        })
        .ok_or_else(|| incomplete("Control state"))?;
    let receipt = &call["receipt"];
    let replay = &v["replay"];
    let charged = amount(&receipt["charged_shells"])?;
    if v["control"]["status"] != "ok"
        || v["control"]["raw_state"] != state
        || after["raw_state"] != state
        || before["address"].as_str().is_none()
        || before["address"] != after["address"]
        || guest["output"]
            != format!(
                "41434d4f0000000001000000003000000002{}00000000000000000000000000000000",
                &state[2..]
            )
        || call["state_committed"] != true
        || call["status_code"] != 56
        || call["error"] != "execution_failed"
        || charged < 1
        || amount(&before["balances"]["2"])?.checked_sub(amount(&after["balances"]["2"])?)
            != Some(charged)
        || amount(&v["control"]["receipt"]["cumulative_fee_shells"])?.checked_add(charged)
            != Some(amount(&receipt["cumulative_fee_shells"])?)
        || replay["status"] != "ok"
        || replay["receipt_count"] != 3
        || replay["accepted_input_count"] != 3
        || [
            "account_state_root",
            "registry_root",
            "cumulative_fee_shells",
        ]
        .iter()
        .any(|k| receipt[k].as_str().is_none() || replay[k] != receipt[k])
    {
        return Err(bad(
            "Expected accepted charge, discarded guest output and identical replay",
        ));
    }
    Ok(
        json!({"preflight":"sdk-payment-preview","end":"stand-execution","computeFuel":used.to_string(),"endingPages":pages,"paymentShells":"1","totalShells":charged.to_string(),"codeHash":guest["code_hash"]}),
    )
}
