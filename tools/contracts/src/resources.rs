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
    let value = v.get(k).ok_or_else(|| need(k))?;
    crate::wire::decimal(value)
        .or_else(|| {
            // Original unversioned arithmetic vectors use small JSON integers.
            if v.get("schema").is_none() {
                value.as_u64().map(u128::from)
            } else {
                None
            }
        })
        .ok_or_else(|| need(k))
}
fn fixed<'a>(v: &'a Value, k: &str, width: usize) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| {
            s.len() == 2 * width
                && s.bytes()
                    .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
        })
        .ok_or_else(|| need(k))
}
fn local_route(r: &Value) -> Result<bool> {
    if r.as_object().is_none_or(|o| o.len() != 4)
        || ["sender", "receiver"]
            .iter()
            .any(|key| r[*key].as_object().is_none_or(|o| o.len() != 4))
        || r["mode"] != "MessageIsolated"
        || r["message"] != "ordinary-internal"
    {
        return Err(need("ordinary isolated delivery"));
    }
    let from = &r["sender"];
    let to = &r["receiver"];
    let epoch = |side: &Value| {
        crate::wire::decimal(&side["epoch"])
            .and_then(|n| u64::try_from(n).ok())
            .ok_or_else(|| need("epoch"))
    };
    if fixed(from, "view", 32)? != fixed(to, "view", 32)? || epoch(from)? != epoch(to)? {
        return Err(need("one active routing view"));
    }
    let same_dapp = fixed(from, "address", 64)?[..64] == fixed(to, "address", 64)?[..64];
    let same_thread = fixed(from, "thread", 34)? == fixed(to, "thread", 34)?;
    Ok(same_dapp && same_thread)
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
    let versioned = input.get("schema").is_some();
    if versioned && input["schema"] != "wc/ordinary-fee/1" {
        return Err(need("schema"));
    }
    if versioned
        && input.as_object().is_none_or(|o| {
            o.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "schema"
                        | "routing"
                        | "local_free"
                        | "prepaid"
                        | "fuel_per_unit"
                        | "message_cap"
                        | "used"
                        | "pages"
                        | "page_price"
                        | "ordinary_success"
                        | "callback_requested"
                        | "charged"
                        | "receiver"
                        | "via_callback"
                        | "burned"
                )
            })
        })
    {
        return Err(need("known ordinary fee fields"));
    }
    let reserve = n(input, "prepaid")?;
    let f = n(input, "fuel_per_unit")?;
    let used = n(input, "used")?;
    let pages = n(input, "pages")?;
    let price = n(input, "page_price")?;
    let local = b(input, "local_free")?;
    let routed = versioned || input.get("routing").is_some();
    if routed && local_route(&input["routing"])? != local {
        return Err(bad("local-free decision differs from the active route"));
    }
    let cap = if routed || input.get("message_cap").is_some() {
        Some(n(input, "message_cap")?)
    } else {
        None
    };
    if f == 0 {
        return Err(need("fuel_per_unit nonzero"));
    }
    let budget = if local {
        cap
    } else if let Some(cap) = cap {
        // min(R * F, cap) is exact even when R * F exceeds u128::MAX.
        Some(reserve.saturating_mul(f).min(cap))
    } else {
        Some(reserve.checked_mul(f).ok_or_else(|| need("message_cap"))?)
    };
    if budget.is_some_and(|max| used > max) {
        return Err(bad("compute exceeds message budget"));
    }
    let success = b(input, "ordinary_success")?;
    let callback = b(input, "callback_requested")?;
    let required = if local {
        0
    } else {
        let units = pages
            .checked_mul(price)
            .and_then(|fee| used.checked_add(fee))
            .ok_or_else(|| need("fee within arithmetic range"))?;
        ceil(units, f).ok_or_else(|| need("fuel_per_unit"))?
    };
    if success && required > reserve {
        return Err(bad("payment shortfall cannot commit guest success"));
    }
    let charged = n(input, "charged")?;
    if charged != reserve.min(required) {
        return Err(bad("charged reserve differs from route and meter"));
    }
    let unused = reserve - charged;
    let expected = if success {
        (unused, 0, 0)
    } else if callback {
        (0, unused, 0)
    } else {
        (0, 0, unused)
    };
    let destinations = (
        n(input, "receiver")?,
        n(input, "via_callback")?,
        n(input, "burned")?,
    );
    if destinations != expected {
        return Err(bad("wrong reserve destination"));
    }
    Ok(
        json!({"audit":"consistent-observation","scope":"supplied-fee-fields",
        "route":if routed{"supplied-view"}else{"assumed"},"localFree":local,
        "budgetFuel":budget.map(|n|n.to_string()),"required_shells":required.to_string(),
        "charged":charged.to_string(),"unusedShells":unused.to_string(),
        "recipient":if success{"receiver"}else if callback{"callback"}else{"burn"},
        "resource_execution":"not-established"}),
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
    #[test]
    fn charge_depends_on_route_and_success_not_callback_request() {
        let sender = json!({"address":"13".repeat(64),"thread":"ab".repeat(34),"view":"12".repeat(32),"epoch":"5"});
        let mut receiver = sender.clone();
        receiver["address"] = json!("13".repeat(32) + &"14".repeat(32));
        receiver["thread"] = json!("cd".repeat(34));
        let mut v = json!({"schema":"wc/ordinary-fee/1","prepaid":"8","fuel_per_unit":"100","used":"201","pages":"2",
            "message_cap":"500","page_price":"10","local_free":false,"ordinary_success":true,"callback_requested":true,
            "charged":"3","receiver":"5","via_callback":"0","burned":"0",
            "routing":{"mode":"MessageIsolated","message":"ordinary-internal","sender":sender,"receiver":receiver}});
        assert_eq!(audit(&v).unwrap()["budgetFuel"], "500");
        let mut wrong = v.clone();
        wrong["receiver"] = json!("0");
        wrong["via_callback"] = json!("5");
        assert_eq!(audit(&wrong).unwrap_err().0, 4);
        for (key, value, exit) in [
            ("message_cap", json!("200"), 4),
            ("used", json!("0201"), 5),
            (
                "prepaid",
                json!("340282366920938463463374607431768211456"),
                5,
            ),
            ("local_free", json!(true), 4),
            ("receiver", json!(5), 5),
        ] {
            let mut item = v.clone();
            item[key] = value;
            assert_eq!(audit(&item).unwrap_err().0, exit);
        }
        let mut wide = v.clone();
        wide["prepaid"] = json!(u128::MAX.to_string());
        wide["receiver"] = json!((u128::MAX - 3).to_string());
        assert_eq!(audit(&wide).unwrap()["unusedShells"], wide["receiver"]);
        for (key, value) in [
            ("epoch", json!("4")),
            ("thread", json!("ab".repeat(32))),
            ("view", json!("ff".repeat(32))),
        ] {
            let mut stale = v.clone();
            stale["routing"]["receiver"][key] = value;
            assert_eq!(audit(&stale).unwrap_err().0, 5);
        }
        v["routing"]["receiver"]["thread"] = sender["thread"].clone();
        assert_eq!(audit(&v).unwrap_err().0, 4);
        v["routing"]["receiver"]["address"] = json!("ff".repeat(64));
        assert_eq!(audit(&v).unwrap()["recipient"], "receiver");
        v["routing"]["receiver"]["address"] = receiver["address"].clone();
        v["local_free"] = json!(true);
        v["charged"] = json!("0");
        v["receiver"] = json!("8");
        assert_eq!(audit(&v).unwrap()["required_shells"], "0");
        v["routing"]["message"] = json!("callback");
        assert_eq!(audit(&v).unwrap_err().0, 5);
    }
}
