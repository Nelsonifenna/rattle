use super::*;

fn expectation() -> Value {
    json!({"schema":"wc/avm-payments/1","network":"demo","genesis":"local",
        "calls":[{"messageId":hash(5),"source":who(2),"destination":who(3),"method":"7",
            "bodySha256":digest(b"call"),"reserveShells":"8","value":[],
            "callback":{"method":"42","remoteStatus":56,"bodySha256":digest(b""),
                "value":[{"currencyId":2,"amount":"5"}],"reserveShells":"1"}}]})
}

fn parse(v: &Value) -> Result<Value> {
    crate::avm_history::payments::parse(
        &json_bytes(v),
        &json!({"network":"demo","genesis":"local"}),
    )
}

fn compare(v: &Value, h: Value) -> (Value, Value, Vec<Value>) {
    let findings =
        json!({"links":links::analyze(&h).unwrap(), "ledger":ledger::analyze(&h).unwrap()});
    let mut gaps = vec![];
    let (result, mismatch) = crate::avm_history::payments::compare(
        &parse(v).unwrap(),
        &findings,
        array(&h, "blockAssertions").unwrap(),
        &mut gaps,
    )
    .unwrap();
    (result, mismatch, gaps)
}

fn coin(amount: u64) -> Value {
    json!([{"currencyId":2,"amount":amount.to_string()}])
}

fn change(old: u8, new: u8, before: u64, after: u64) -> Value {
    json!({"oldHash":hash(old),"newHash":hash(new),
        "previousBalances":coin(before),"nextBalances":coin(after)})
}

fn changes() -> Value {
    json!({"originId":hash(30),"sender":change(31,32,100,90),
        "receiver":change(33,34,50,55),"callback":change(32,35,90,89)})
}

fn expectation_with_changes() -> Value {
    let mut v = expectation();
    v["calls"][0]["changes"] = changes();
    v
}

fn update(account: u8, image: Value) -> Value {
    json!({"dappId":hash(1),"accountId":hash(account),"operation":"Set","body":image})
}

fn external(id: u8, destination: &str) -> Value {
    json!({"kind":"external","messageId":hash(id),"destination":destination,
        "location":"consumed","position":{"queueSeq":"0"}})
}

fn change_history(same_block: bool) -> Value {
    let mut h = if same_block {
        history(vec![call(), callback()])
    } else {
        window(across_blocks(&[(call(), 8, 9), (callback(), 9, 10)]))
    };
    for b in h["blockAssertions"].as_array_mut().unwrap() {
        b["incoming"] = json!([]);
        b["accountUpdates"] = json!([]);
        b["economicsRecords"] = json!([]);
    }
    if same_block {
        let b = &mut h["blockAssertions"][0];
        b["incoming"] = json!([external(30, &who(2)),
            {"kind":"internal","messageId":hash(5),"destination":who(3),
                "location":"same-block","position":{"producer":1,"output":0,"consumer":2}},
            {"kind":"internal","messageId":hash(6),"destination":who(2),
                "location":"same-block","position":{"producer":2,"output":0,"consumer":3}}]);
        b["accountUpdates"] = json!([
            update(2, change(31, 32, 100, 90)),
            update(3, change(33, 34, 50, 55))
        ]);
    } else {
        let blocks = h["blockAssertions"].as_array_mut().unwrap();
        blocks[0]["incoming"] = json!([external(30, &who(2))]);
        blocks[0]["accountUpdates"] = json!([update(2, change(31, 32, 100, 90))]);
        blocks[1]["incoming"] = json!([{
            "kind":"internal","messageId":hash(5),"destination":who(3),
            "location":"consumed","position":{"queueSeq":"0"}
        }]);
        blocks[1]["accountUpdates"] = json!([update(3, change(33, 34, 50, 55))]);
        blocks[2]["incoming"] = json!([{
            "kind":"internal","messageId":hash(6),"destination":who(2),
            "location":"consumed","position":{"queueSeq":"0"}
        }]);
        blocks[2]["accountUpdates"] = json!([update(2, change(32, 35, 90, 89))]);
    }
    h
}

#[test]
fn bind_identities_and_keep_ecc_zero_distinct_from_absence() {
    let h = history(vec![call(), callback()]);
    let (result, diff, gaps) = compare(&expectation(), h.clone());
    assert_eq!(result["matchedPrefix"], 1);
    assert_eq!(result["checked"][0]["balances"], json!([0, 1]));
    assert!(diff.is_null() && gaps.is_empty());
    for (field, wrong) in [
        ("source", json!(who(3))),
        ("destination", json!(who(2))),
        ("method", json!("8")),
        ("reserveShells", json!("7")),
        ("bodySha256", json!(hash(1))),
        ("value", json!([{"currencyId":0,"amount":"0"}])),
        ("callback/value", json!([{"currencyId":2,"amount":"4"}])),
        ("callback/remoteStatus", json!(0)),
        ("callback/reserveShells", json!("8")),
        ("callback/bodySha256", json!(hash(3))),
        ("callback/method", json!("43")),
        ("callback", Value::Null),
    ] {
        let mut v = expectation();
        *v.pointer_mut(&format!("/calls/0/{field}")).unwrap() = wrong;
        let (result, diff, gaps) = compare(&v, h.clone());
        assert_eq!(result["matchedPrefix"], 0);
        let path = if matches!(field, "callback" | "callback/method") {
            "handler"
        } else {
            field
        };
        assert_eq!(diff["path"], format!("/findings/links/calls/0/{path}"));
        assert_ne!(diff["observed"], diff["expected"]);
        assert!(gaps.is_empty());
    }
}

#[test]
fn missing_ambiguous_and_partial_deliveries_cannot_match_or_hide_a_later_difference() {
    for h in [
        history(vec![]),
        history(vec![call()]),
        history(vec![call(), call(), callback()]),
        history(vec![call(), callback(), callback()]),
    ] {
        let (r, d, g) = compare(&expectation(), h);
        assert!(d.is_null() && !g.is_empty());
        assert_eq!(r["checked"][0]["result"], "incomplete");
    }
    let mut v = expectation();
    let mut missing = v["calls"][0].clone();
    missing["messageId"] = json!(hash(99));
    v["calls"].as_array_mut().unwrap().insert(0, missing);
    v["calls"][1]["reserveShells"] = json!("2");
    let (r, d, g) = compare(&v, history(vec![call()]));
    assert_eq!(g.len(), 2);
    assert_eq!(d["expectation"], 1);
    assert_eq!(r["matchedPrefix"], 0);
    assert_eq!(d["observed"], "8");
    let mut one_way = call();
    one_way["handler"] = Value::Null;
    let mut v = expectation();
    v["calls"][0]["callback"] = Value::Null;
    assert_eq!(
        compare(&v, history(vec![one_way.clone()])).0["matchedPrefix"],
        1
    );
    let (result, _, gaps) = compare(&v, history(vec![one_way.clone(), callback()]));
    assert_eq!(result["matchedPrefix"], 0);
    assert_eq!(gaps[0]["code"], "PAYMENT_PATH_INCOMPLETE");
    one_way["location"] = json!("consumed");
    assert_eq!(
        compare(&v, history(vec![one_way])).2[0]["code"],
        "PAYMENT_PATH_INCOMPLETE"
    );
}

#[test]
fn reject_duplicate_ids_foreign_network_unknown_fields_and_unsorted_coins() {
    let mut v = expectation();
    let c = v["calls"][0].clone();
    v["calls"].as_array_mut().unwrap().push(c);
    assert!(parse(&v).is_err());
    for (field, wrong) in [
        ("/network", json!("other")),
        ("/genesis", json!("elsewhere")),
        ("/calls", json!([])),
        ("/calls/0/messageId", json!("abc")),
        ("/calls/0/source", json!(hash(3))),
        ("/calls/0/reserveShells", json!("08")),
        ("/calls/0/method", json!("18446744073709551616")),
        ("/calls/0/callback/remoteStatus", json!(4294967296u64)),
        (
            "/calls/0/value",
            json!([{"currencyId":7,"amount":"1"},{"currencyId":0,"amount":"1"}]),
        ),
        (
            "/calls/0/value",
            json!([{"currencyId":0,"amount":"1"},{"currencyId":0,"amount":"2"}]),
        ),
    ] {
        let mut v = expectation();
        *v.pointer_mut(field).unwrap() = wrong;
        assert!(parse(&v).is_err(), "{field}");
    }
    let mut v = expectation();
    v["calls"][0]["verified"] = json!(true);
    assert!(parse(&v).is_err());
}

#[test]
fn changes_bind_three_actor_images_across_a_connected_block_chain() {
    let (result, diff, gaps) = compare(&expectation_with_changes(), change_history(false));
    assert_eq!(result["matchedPrefix"], 1);
    assert_eq!(result["checked"][0]["changes"]["originId"], hash(30));
    assert_eq!(
        result["checked"][0]["changes"]["sender"]["newHash"],
        hash(32)
    );
    assert_eq!(
        result["checked"][0]["changes"]["receiver"]["oldHash"],
        hash(33)
    );
    assert_eq!(
        result["checked"][0]["changes"]["callback"]["newHash"],
        hash(35)
    );
    assert!(diff.is_null() && gaps.is_empty());

    for (path, value, expected_path) in [
        ("/calls/0/changes/originId", json!(hash(99)), "originId"),
        (
            "/calls/0/changes/sender/oldHash",
            json!(hash(99)),
            "sender/oldHash",
        ),
        (
            "/calls/0/changes/sender/nextBalances/0/amount",
            json!("91"),
            "sender/nextBalances",
        ),
        (
            "/calls/0/changes/receiver/oldHash",
            json!(hash(99)),
            "receiver/oldHash",
        ),
        (
            "/calls/0/changes/callback/newHash",
            json!(hash(99)),
            "callback/newHash",
        ),
    ] {
        let mut v = expectation_with_changes();
        *v.pointer_mut(path).unwrap() = value;
        let (r, mismatch, g) = compare(&v, change_history(false));
        assert_eq!(r["matchedPrefix"], 0, "{path}");
        assert_eq!(
            mismatch["path"],
            format!("/findings/payments/checked/0/changes/{expected_path}")
        );
        assert!(g.is_empty(), "{path}");
    }
}

#[test]
fn same_block_changes_are_isolated_and_incomplete_chains_stay_unobserved() {
    let mut v = expectation_with_changes();
    v["calls"][0]["changes"]["callback"] = Value::Null;
    let (result, diff, gaps) = compare(&v, change_history(true));
    assert_eq!(result["matchedPrefix"], 1);
    assert!(result["checked"][0]["changes"]["callback"].is_null());
    assert!(diff.is_null() && gaps.is_empty());

    for mutation in ["missing-previous", "extra-message", "disconnected-parent"] {
        let mut h = change_history(false);
        match mutation {
            "missing-previous" => {
                h["blockAssertions"][0]["accountUpdates"][0]["body"]["previousBalances"] =
                    Value::Null
            }
            "extra-message" => {
                let mut extra = call();
                extra["messageId"] = json!(hash(77));
                h["blockAssertions"][1]["queueInternal"]
                    .as_array_mut()
                    .unwrap()
                    .push(extra);
            }
            _ => h["blockAssertions"][2]["parentId"] = json!(hash(77)),
        }
        let (result, diff, gaps) = compare(&expectation_with_changes(), h);
        assert_eq!(result["checked"][0]["result"], "incomplete", "{mutation}");
        assert!(diff.is_null(), "{mutation}");
        assert!(
            gaps.iter()
                .any(|g| g["code"] == "PAYMENT_CHANGES_UNAVAILABLE"),
            "{mutation}: {gaps:?}"
        );
    }
}

#[test]
fn missing_images_preserve_a_contradiction_in_the_committed_hash() {
    let mut h = change_history(false);
    let actor = &mut h["blockAssertions"][0]["accountUpdates"][0]["body"];
    actor["previousBalances"] = Value::Null;
    actor["nextBalances"] = Value::Null;
    let mut v = expectation_with_changes();
    v["calls"][0]["changes"]["receiver"]["newHash"] = json!(hash(99));
    let (result, diff, gaps) = compare(&v, h);
    assert_eq!(result["checked"][0]["result"], "different");
    assert_eq!(
        diff["path"],
        "/findings/payments/checked/0/changes/receiver/newHash"
    );
    assert_eq!(diff["observed"], hash(34));
    assert_eq!(gaps[0]["code"], "PAYMENT_CHANGES_UNAVAILABLE");
    v["calls"][0]["changes"]["receiver"]["previousBalances"] = Value::Null;
    assert_eq!(parse(&v).unwrap_err().0, 2);
}
