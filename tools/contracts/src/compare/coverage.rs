//! Exhaust both causal chains independently of the single recorded host order.
use super::*;

fn orders() -> Vec<[u8; 6]> {
    // B reserve and result occupy two ordered positions. Fill the rest with A.
    let mut result = vec![];
    for reserve in 0..5 {
        for commit in reserve + 1..6 {
            let mut a = [1, 4, 5, 6].into_iter();
            result.push(std::array::from_fn(|i| {
                if i == reserve {
                    2
                } else if i == commit {
                    3
                } else {
                    a.next().unwrap()
                }
            }));
        }
    }
    result
}
fn oracle(profile: &Value, state: &Value, c: &Value) -> Result<(Value, Value)> {
    let reply =
        predict(&json!({"schema":"wc/step/1","profile":profile,"modelState":state,"command":c}))?;
    let mut row = reply["projectedAfter"].clone();
    row["decision"] = reply["decision"].clone();
    row["effects"] = reply["orderedEffects"].clone();
    Ok((reply["nextState"].clone(), row))
}

fn controls_run(
    program: &Path,
    scenario: &Value,
    profile: &Value,
    steps: &[Value],
) -> Result<Value> {
    let mut results = json!({});
    for (name, i, k, change) in [
        ("first-write", 0, "free", json!("10")),
        ("missing-request", 0, "effects", json!([])),
        ("wrong-beneficiary", 2, "done", json!({"P":"3"})),
        ("second-credit", 5, "free", json!("11")),
    ] {
        let original = &steps[i][k];
        let failed = mismatch(&format!("/steps/{i}/{k}"), original, &change)
            .ok_or_else(|| incomplete(format!("Undetected control {name}")))?;
        results[name] = json!({"origin":"synthetic","difference":failed});
    }
    for (name, field, value, id) in [
        ("wrong-peer", "peer", "Q", 9),
        ("wrong-sender", "sender", "stranger", 8),
    ] {
        let mut c = scenario["commands"][0].clone();
        c[field] = json!(value);
        let initial = &scenario["initial"];
        let (after, row) = oracle(profile, initial, &c)?;
        let checked = crate::proof::reference(program, &[id])?;
        if after != *initial
            || row["effects"] != json!([])
            || row["decision"] != "refused"
            || checked[0] != row
        {
            return Err(incomplete(format!("Undetected control {name}")));
        }
        results[name] = json!({"origin":"synthetic","input":c,"refusal":row});
    }
    // A genuine failed handler and a stale resolution both preserve the ledger.
    // Their decisions differ. Compare the whole prefix in both implementations.
    let mut stale = scenario["commands"][4].clone();
    stale["version"] = json!("0");
    let mut state = scenario["initial"].clone();
    let mut prefix = vec![];
    let checked = crate::proof::reference(program, &[4, 1, 4, 11, 5, 4])?;
    for (i, (cmd, decision)) in [
        (&scenario["commands"][3], "refused"),
        (&scenario["commands"][0], "accepted"),
        (&scenario["commands"][3], "uncommitted"),
        (&stale, "refused"),
        (&scenario["commands"][4], "accepted"),
        (&scenario["commands"][3], "refused"),
    ]
    .into_iter()
    .enumerate()
    {
        let (after, row) = oracle(profile, &state, cmd)?;
        if row["decision"] != decision
            || checked[i] != row
            || (decision != "accepted" && (after != state || row["effects"] != json!([])))
        {
            return Err(incomplete(format!(
                "Handler or version control differs at {i}"
            )));
        }
        prefix.push(json!({"input":cmd,"decision":decision}));
        state = after;
    }
    results["stale-resolution"] =
        json!({"origin":"synthetic","prefix":prefix,"refusal":checked[3]});
    results["handler-without-ticket"] =
        json!({"origin":"synthetic","before":checked[0],"after":checked[5]});
    let refusal = crate::proof::reference(program, &[10, 2, 7, 3])?;
    if refusal[0]["decision"] != "refused"
        || refusal[2]["decision"] != "refused"
        || refusal[2]["pending"] != json!({"B":"3"})
        || refusal[3]["done"] != json!({"Q":"3"})
    {
        return Err(incomplete(
            "Changed ticket or unauthorized settlement accepted",
        ));
    }
    if controls()
        .as_array()
        .unwrap()
        .iter()
        .any(|id| results[id.as_str().unwrap()].is_null())
    {
        return Err(incomplete("Missing required control"));
    }
    Ok(results)
}
pub(super) fn exercise(
    program: &Path,
    scenario: &Value,
    profile: &Value,
) -> Result<(Vec<Value>, Value)> {
    let mut schedules = vec![];
    let mut primary = None;
    for order in orders() {
        let checked = crate::proof::reference(program, &order)?;
        let mut state = scenario["initial"].clone();
        for (i, id) in order.iter().enumerate() {
            let (after, want) =
                oracle(profile, &state, &scenario["commands"][usize::from(*id) - 1])?;
            if want != checked[i] {
                return Err(Problem(
                    5,
                    "ORACLE_DISAGREEMENT",
                    format!("Order {order:?}, step {i}"),
                ));
            }
            state = after;
        }
        if state != json!({"free":"7","done":{"Q":"3"},"pending":{},"consumed":["A","B"]}) {
            return Err(incomplete(format!("Wrong terminal ledger for {order:?}")));
        }
        if order == [1, 2, 3, 4, 5, 6] {
            primary = Some(checked.clone());
        }
        schedules.push(json!({"order":order,"rows":checked}));
    }
    let steps = primary.ok_or_else(|| incomplete("Missing primary order"))?;
    let controls = controls_run(program, scenario, profile, &steps)?;
    Ok((
        steps,
        json!({"origin":"synthetic","seed":"0","controls":controls,"schedules":schedules,"omitted":[]}),
    ))
}
#[cfg(test)]
mod tests {
    #[test]
    fn causal_orders_are_unique() {
        let orders: std::collections::BTreeSet<_> = super::orders().into_iter().collect();
        assert_eq!(orders.len(), 15);
        for order in orders {
            for (a, b) in [(1, 4), (4, 5), (5, 6), (2, 3)] {
                assert!(
                    order.iter().position(|v| *v == a).unwrap()
                        < order.iter().position(|v| *v == b).unwrap()
                );
            }
        }
    }
}
