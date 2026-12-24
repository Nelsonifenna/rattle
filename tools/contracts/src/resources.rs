//! Arithmetic audit of supplied AVM fee observations; does not execute AVM.
use crate::{Problem, Result};
use serde_json::{Value, json};
fn bad(m: &str) -> Problem {
    Problem(4, "RESOURCE_CONTRADICTION", m.into())
}
fn need(k: &str) -> Problem {
    Problem(
        5,
        "INCOMPLETE_RESOURCE_INPUT",
        format!("missing or invalid {k}"),
    )
}
fn n(v: &Value, k: &str) -> Result<u128> {
    v.get(k)
        .and_then(Value::as_u64)
        .map(u128::from)
        .ok_or_else(|| need(k))
}
fn b(v: &Value, k: &str) -> Result<bool> {
    v.get(k).and_then(Value::as_bool).ok_or_else(|| need(k))
}
fn ceil(a: u128, b: u128) -> Option<u128> {
    if b == 0 {
        return None;
    }
    Some(a / b + u128::from(!a.is_multiple_of(b)))
}
/// Verify one paid/local-free execution settlement record.
pub fn audit(input: &Value) -> Result<Value> {
    let reserve = n(input, "prepaid")?;
    let f = n(input, "fuel_per_unit")?;
    let used = n(input, "used")?;
    let pages = n(input, "pages")?;
    let price = n(input, "page_price")?;
    let local = b(input, "local_free")?;
    let success = b(input, "ordinary_success")?;
    let callback = b(input, "callback_requested")?;
    let charged = n(input, "charged")?;
    let receiver = n(input, "receiver")?;
    let via = n(input, "via_callback")?;
    let burned = n(input, "burned")?;
    if f == 0 {
        return Err(need("fuel_per_unit nonzero"));
    }
    if local {
        let (er, ev, eb) = if success {
            (reserve, 0, 0)
        } else if callback {
            (0, reserve, 0)
        } else {
            (0, 0, reserve)
        };
        if charged != 0 || (receiver, via, burned) != (er, ev, eb) {
            return Err(bad(
                "local-free execution charged or routed reserve incorrectly",
            ));
        }
    } else {
        let mem = pages
            .checked_mul(price)
            .ok_or_else(|| bad("page fee overflow"))?;
        let total = used
            .checked_add(mem)
            .ok_or_else(|| bad("compute plus memory overflow"))?;
        let required = ceil(total, f).ok_or_else(|| need("fuel_per_unit"))?;
        let expected = reserve.min(required);
        if used
            > f.checked_mul(reserve)
                .ok_or_else(|| bad("fuel budget overflow"))?
        {
            return Err(bad("compute exceeds paid budget"));
        }
        if success && required > reserve {
            return Err(bad("payment shortfall cannot commit guest success"));
        }
        if charged != expected {
            return Err(bad("charged reserve differs from ceiling formula"));
        }
        if success {
            let rem = reserve - charged;
            let (er, ev, eb) = (rem, 0, 0);
            if (receiver, via, burned) != (er, ev, eb) {
                return Err(bad("success reserve destination mismatch"));
            }
        } else {
            let rem = reserve - charged;
            let (er, ev, eb) = if callback { (0, rem, 0) } else { (0, 0, rem) };
            if (receiver, via, burned) != (er, ev, eb) {
                return Err(bad("failed reserve destination mismatch"));
            }
        }
    }
    Ok(
        json!({"audit":"consistent-observation","scope":"supplied-fee-fields","required_shells":ceil(used.checked_add(pages.checked_mul(price).ok_or_else(||bad("page fee overflow"))?).ok_or_else(||bad("fee overflow"))?,f).unwrap_or(0),"charged":charged,"resource_execution":"not-established"}),
    )
}
#[cfg(test)]
mod tests {
    use super::audit;
    use serde_json::json;
    #[test]
    fn eight_scenario_vectors() {
        let rows = [
            [8, 100, 201, 2, 10, 0, 1, 0, 3, 5, 0, 0],
            [8, 100, 201, 2, 10, 0, 0, 1, 3, 0, 5, 0],
            [8, 100, 201, 2, 10, 0, 0, 0, 3, 0, 0, 5],
            [8, 100, 201, 2, 10, 1, 1, 1, 0, 8, 0, 0],
            [8, 100, 201, 2, 10, 1, 0, 1, 0, 0, 8, 0],
            [8, 100, 180, 2, 10, 0, 1, 1, 2, 6, 0, 0],
            [8, 100, 181, 2, 10, 0, 1, 1, 3, 5, 0, 0],
            [8, 100, 780, 2, 10, 0, 1, 1, 8, 0, 0, 0],
        ];
        for r in rows {
            let v = json!({"prepaid":r[0],"fuel_per_unit":r[1],"used":r[2],"pages":r[3],"page_price":r[4],"local_free":r[5]!=0,"ordinary_success":r[6]!=0,"callback_requested":r[7]!=0,"charged":r[8],"receiver":r[9],"via_callback":r[10],"burned":r[11]});
            assert!(audit(&v).is_ok(), "{v}");
        }
    }
    #[test]
    fn missing_and_overflow_are_not_guessed() {
        assert!(audit(&json!({})).is_err());
        let v = json!({"prepaid":8,"fuel_per_unit":1,"used":1,"pages":u64::MAX,"page_price":u64::MAX,"local_free":false,"ordinary_success":true,"callback_requested":false,"charged":1,"receiver":7,"via_callback":0,"burned":0});
        assert!(audit(&v).is_err());
    }
    #[test]
    fn callback_failure_and_batch_commit_field_checked() {
        let mut v = json!({"prepaid":8,"fuel_per_unit":100,"used":201,"pages":2,"page_price":10,"local_free":false,"ordinary_success":false,"callback_requested":true,"charged":3,"receiver":0,"via_callback":5,"burned":0});
        assert!(audit(&v).is_ok());
        let mut shortfall = v.clone();
        shortfall["ordinary_success"] = json!(true);
        shortfall["used"] = json!(781);
        shortfall["via_callback"] = json!(0);
        shortfall["charged"] = json!(8);
        assert!(audit(&shortfall).is_err());
        v["via_callback"] = json!(4);
        assert!(audit(&v).is_err());
    }
}
