//! Synthetic projection controls. They do not execute or qualify a host.
use super::*;
mod indexed_events;
mod payments;

fn hash(n: u8) -> String {
    format!("{n:02x}").repeat(32)
}
fn who(n: u8) -> String {
    format!("{}:{}", hash(1), hash(n))
}
fn call() -> Value {
    json!({"messageId":hash(5),"source":who(2),"destination":who(3),"sameDapp":true,
        "location":"same-block","position":{"producer":1,"output":0,"consumer":2},
        "method":"7","deploy":false,"vmCredit":false,"reserveShells":"8",
        "bodyBytes":4,"bodySha256":digest(b"call"),"handler":"42","callback":null,"value":[]})
}
fn callback() -> Value {
    json!({"messageId":hash(6),"source":who(3),"destination":who(2),"sameDapp":true,
        "location":"same-block","position":{"producer":2,"output":0,"consumer":3},
        "method":"42","deploy":false,"vmCredit":false,"reserveShells":"1",
        "bodyBytes":0,"bodySha256":digest(b""),"handler":null,"callback":{"cause":hash(5),"account":who(2),"status":56},
        "value":[{"currencyId":2,"amount":"5"}]})
}
fn history(queue: Vec<Value>) -> Value {
    json!({"source":{"receivers":[who(2)]},"blockAssertions":[{
        "blockId":hash(8),"queueInternal":queue,"incoming":[],"economicsRecords":[],"accountUpdates":[]
    }]})
}

// Each pair gives a message and the blocks where it was sent and received.
fn across_blocks(edges: &[(Value, u8, u8)]) -> Value {
    let mut queues = std::collections::BTreeMap::<_, Vec<Value>>::new();
    for (row, from, to) in edges {
        let out = queues.entry(*from).or_default();
        let mut sent = row.clone();
        sent["location"] = json!("produced");
        sent["position"] = json!({"sourceThread":"00".repeat(34),"sourceBlockId":hash(99),
            "index":out.len(),"destinationSlot":4});
        out.push(sent);
        let input = queues.entry(*to).or_default();
        let mut received = row.clone();
        received["location"] = json!("consumed");
        received["position"] = json!({"queueSeq":input.len().to_string()});
        input.push(received);
    }
    let blocks = queues
        .into_iter()
        .map(|(id, rows)| json!({"blockId":hash(id),"queueInternal":rows}))
        .collect::<Vec<_>>();
    json!({"source":{"receivers":[who(2)]},"blockAssertions":blocks})
}

fn window(mut h: Value) -> Value {
    h["source"] = json!({"source":"block-window","exportRoutes":true,"receivers":[]});
    for (i, b) in h["blockAssertions"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        b["parentId"] = hash(7 + i as u8).into();
        b["providerThread"] = format!("{i:068x}").into();
        b["providerSeqNo"] = i.into();
        b["chainOrder"] = i.to_string().into();
        b["routingViewId"] = hash(21).into();
        b["configHash"] = hash(22).into();
        b["previousStateRoots"] = json!({"accountStateRoot":hash(40+i as u8)});
        b["nextStateRoots"] = json!({"accountStateRoot":hash(41+i as u8)});
        for row in b["queueInternal"].as_array_mut().unwrap() {
            row["wireHex"] = json!(hex::encode(b"projection"));
        }
    }
    h
}

fn routes(h: &Value) -> Result<Value> {
    routes::export(array(h, "blockAssertions")?, &links::analyze(h)?)
}

#[test]
fn a_provider_thread_change_is_only_a_hint() {
    let mut h = window(across_blocks(&[(call(), 8, 9)]));
    for _ in 0..2 {
        let r = routes(&h).unwrap();
        assert_eq!(r["counts"]["paired"], 1);
        assert_eq!(r["counts"]["parentLinks"], 1);
        assert_eq!(r["counts"]["matchingStateRoots"], 1);
        assert_eq!(r["counts"]["differentProviderThreads"], 1);
        assert_eq!(r["cases"][0]["originBlock"], hash(8));
        assert_eq!(r["cases"][0]["deliveryBlock"], hash(9));
        assert_eq!(r["cases"][0]["wireSha256"], digest(b"projection"));
        assert_eq!(r["activePartitions"], "unverified");
        assert_eq!(r["settlement"], "unknown");
        h["blockAssertions"].as_array_mut().unwrap().reverse();
    }
    let mut same = h.clone();
    same["blockAssertions"][1]["providerThread"] = json!("00".repeat(34));
    assert_eq!(
        routes(&same).unwrap()["counts"]["differentProviderThreads"],
        0
    );
    same["blockAssertions"][1]["providerSeqNo"] = json!(0);
    assert!(routes(&same).is_err());
    h["blockAssertions"][1]["chainOrder"] = json!("0");
    assert!(routes(&h).is_err());
}

#[test]
fn a_wire_mismatch_or_a_reverse_parent_prevents_delivery() {
    let h = window(across_blocks(&[(call(), 8, 9)]));
    let mut changed = h.clone();
    changed["blockAssertions"][1]["queueInternal"][0]["wireHex"] = json!("aa");
    assert_eq!(
        routes(&changed).unwrap()["unpaired"][0]["delivery"],
        "ambiguous"
    );
    let reversed = window(across_blocks(&[(call(), 9, 8)]));
    assert_eq!(routes(&reversed).unwrap()["counts"]["replayable"], 0);
    assert!(
        array(&links::analyze(&reversed).unwrap(), "gaps")
            .unwrap()
            .iter()
            .any(|g| g["code"] == "BLOCK_ORDER_CYCLE")
    );
    for (i, reason) in [(0, "consumed-only"), (1, "produced-only")] {
        let mut partial = h.clone();
        partial["blockAssertions"].as_array_mut().unwrap().remove(i);
        let r = routes(&partial).unwrap();
        assert_eq!(r["counts"]["replayable"], 0);
        assert_eq!(r["unpaired"][0]["delivery"], reason);
    }
}

#[test]
fn exporting_an_ordinary_call_keeps_its_handler_but_excludes_the_reply() {
    let mut self_call = call();
    self_call["destination"] = who(2).into();
    let mut cross = call();
    cross["destination"] = format!("{}:{}", hash(4), hash(3)).into();
    cross["sameDapp"] = json!(false);
    let mut deploy = call();
    deploy["deploy"] = true.into();
    let mut credit = call();
    credit["vmCredit"] = true.into();
    let mut others = vec![self_call, cross, deploy, credit];
    for (i, row) in others.iter_mut().enumerate() {
        row["messageId"] = hash(11 + i as u8).into();
    }
    others.extend([call(), callback()]);
    let h = window(history(others));
    let r = routes(&h).unwrap();
    assert_eq!(r["counts"]["replayable"], 1);
    assert_eq!(r["counts"]["sameBlock"], 1);
    assert_eq!(r["reserveShells"], "8");
    assert_eq!(r["cases"][0]["messageId"], hash(5));
    assert_eq!(ledger::analyze(&h).unwrap()["counts"]["deliveries"], 1);
}

#[test]
fn a_reply_cannot_return_to_the_block_that_sent_the_request() {
    let mut h = across_blocks(&[(call(), 8, 9), (callback(), 9, 8)]);
    for _ in 0..2 {
        let links = links::analyze(&h).unwrap();
        let expected = [ExpectedCallback::parse(&[hash(5), "56".into(), digest(b"")]).unwrap()];
        let wrong = [ExpectedCallback::parse(&[hash(5), "0".into(), digest(b"")]).unwrap()];
        for (required, checks) in [
            (vec![hash(5)], &[][..]),
            (vec![], &expected[..]),
            (vec![], &wrong[..]),
        ] {
            let mut gaps = vec![];
            assert_eq!(
                callbacks(&links, &required, checks, &mut gaps).unwrap(),
                (Value::Null, 0)
            );
            assert_eq!(
                gaps,
                vec![json!({"code":"REQUIRED_CALLBACK_UNOBSERVED","messageId":hash(5)})]
            );
        }
        assert_eq!(links["counts"]["paired"], 0);
        assert_eq!(links["counts"]["callbacks"], 0);
        assert_eq!(links["calls"][0]["delivery"], "ambiguous");
        assert!(links["calls"][0]["callback"].is_null());
        let conflicts = array(&links, "gaps")
            .unwrap()
            .iter()
            .filter(|g| g["code"] == "BLOCK_ORDER_CYCLE")
            .collect::<Vec<_>>();
        assert_eq!(conflicts.len(), 2);
        for (gap, id) in conflicts.into_iter().zip([5, 6]) {
            assert_eq!(gap["messageId"], hash(id));
            assert_eq!(array(gap, "evidence").unwrap().len(), 2);
        }
        h["blockAssertions"].as_array_mut().unwrap().reverse();
    }
}

#[test]
fn only_unambiguous_pairs_constrain_the_blocks() {
    let mut other = call();
    other["messageId"] = json!(hash(7));
    other["source"] = json!(who(3));
    other["destination"] = json!(who(4));
    other["handler"] = Value::Null;
    // The third edge belongs to other accounts, but it closes the same cycle.
    let mut h = across_blocks(&[(call(), 10, 8), (callback(), 8, 9), (other, 9, 10)]);
    let links = links::analyze(&h).unwrap();
    assert_eq!(links["counts"]["calls"], 1);
    assert_eq!(links["counts"]["paired"], 0);
    assert_eq!(links["counts"]["callbacks"], 0);
    assert!(
        array(&links, "gaps")
            .unwrap()
            .iter()
            .all(|gap| gap["messageId"] != hash(7))
    );

    // Conflicting payloads or a second send leave no edge from block 9 to 10.
    let mut mismatch = h.clone();
    mismatch["blockAssertions"][1]["queueInternal"][1]["bodySha256"] = json!(hash(88));
    let mut extra = h["blockAssertions"][1]["queueInternal"][1].clone();
    extra["position"]["index"] = json!(2);
    h["blockAssertions"][1]["queueInternal"]
        .as_array_mut()
        .unwrap()
        .push(extra);
    for history in [h, mismatch] {
        let links = links::analyze(&history).unwrap();
        assert_eq!(links["counts"]["paired"], 1);
        assert_eq!(links["counts"]["gaps"], 0);
        assert_eq!(links["calls"][0]["callback"]["bothDelivered"], true);
    }
}

#[test]
fn a_cycle_does_not_disqualify_deliveries_leaving_it() {
    let edge = |n| {
        let mut row = call();
        row["messageId"] = json!(hash(n));
        row["handler"] = Value::Null;
        row
    };
    let h = across_blocks(&[
        (edge(20), 8, 9),
        (edge(21), 9, 8),
        (edge(22), 8, 9),
        (call(), 9, 10),
        (callback(), 10, 11),
        (edge(23), 12, 13),
    ]);
    let links = links::analyze(&h).unwrap();
    assert_eq!(
        links["counts"],
        json!({"calls":5,"sameDapp":5,"paired":2,"callbacks":1,"gaps":3})
    );
    let conflicts = array(&links, "gaps")
        .unwrap()
        .iter()
        .map(|gap| gap["messageId"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(conflicts, [hash(20), hash(21), hash(22)]);
    let expected = [ExpectedCallback::parse(&[hash(5), "56".into(), digest(b"")]).unwrap()];
    let mut gaps = vec![];
    assert_eq!(
        callbacks(&links, &[], &expected, &mut gaps).unwrap(),
        (Value::Null, 1)
    );
    assert!(gaps.is_empty());
}

#[test]
fn callback_origin_must_match_the_block_that_consumed_the_request() {
    for (request_location, reply_location) in [
        ("same-block", "same-block"),
        ("consumed", "same-block"),
        ("same-block", "produced"),
        ("consumed", "produced"),
    ] {
        let mut request = call();
        request["location"] = json!(request_location);
        if request_location == "consumed" {
            request["position"] = json!({"queueSeq":"7"});
        }
        let mut reply = callback();
        reply["location"] = json!(reply_location);
        if reply_location == "produced" {
            reply["position"] = json!({"sourceThread":"00".repeat(34),"sourceBlockId":hash(9),"index":0,"destinationSlot":4});
        }
        let mut h = history(vec![request]);
        h["blockAssertions"]
            .as_array_mut()
            .unwrap()
            .push(json!({"blockId":hash(9),"queueInternal":[reply]}));
        if reply_location == "produced" {
            let mut delivered = callback();
            delivered["location"] = json!("consumed");
            delivered["position"] = json!({"queueSeq":"8"});
            h["blockAssertions"]
                .as_array_mut()
                .unwrap()
                .push(json!({"blockId":hash(10),"queueInternal":[delivered]}));
        }
        let links = links::analyze(&h).unwrap();
        assert_eq!(
            links["counts"]["callbacks"], 0,
            "{request_location} {reply_location}"
        );
        let mut gaps = vec![];
        callbacks(&links, &[hash(5)], &[], &mut gaps).unwrap();
        assert_eq!(gaps[0]["code"], "REQUIRED_CALLBACK_UNOBSERVED");
    }
}

#[test]
fn a_consumed_reply_needs_a_send_in_the_request_block() {
    for location in ["same-block", "consumed"] {
        let mut request = call();
        request["location"] = json!(location);
        if location == "consumed" {
            request["position"] = json!({"queueSeq":"7"});
        }
        let mut received = callback();
        received["location"] = json!("consumed");
        received["position"] = json!({"queueSeq":"8"});
        let mut h = history(vec![request]);
        h["blockAssertions"]
            .as_array_mut()
            .unwrap()
            .push(json!({"blockId":hash(10),"queueInternal":[received]}));
        let links = links::analyze(&h).unwrap();
        assert_eq!(links["counts"]["callbacks"], 0, "{location}");
        assert!(links["calls"][0]["callback"].is_null());
        let expected = [ExpectedCallback::parse(&[hash(5), "56".into(), digest(b"")]).unwrap()];
        for (required, checks) in [(vec![hash(5)], &[][..]), (vec![], &expected[..])] {
            let mut gaps = vec![];
            assert_eq!(
                callbacks(&links, &required, checks, &mut gaps).unwrap(),
                (Value::Null, 0)
            );
            assert_eq!(
                gaps,
                vec![json!({"code":"REQUIRED_CALLBACK_UNOBSERVED","messageId":hash(5)})]
            );
        }

        // The request's own send may be outside the capture.
        let mut sent = callback();
        sent["location"] = json!("produced");
        sent["position"] = json!({"sourceThread":"00".repeat(34),"sourceBlockId":hash(7),"index":0,"destinationSlot":4});
        h["blockAssertions"][0]["queueInternal"]
            .as_array_mut()
            .unwrap()
            .push(sent);
        let links = links::analyze(&h).unwrap();
        assert_eq!(links["calls"][0]["callback"]["bothDelivered"], true);
        let mut gaps = vec![];
        assert_eq!(
            callbacks(&links, &[], &expected, &mut gaps).unwrap(),
            (Value::Null, 1)
        );
        assert!(gaps.is_empty());
    }
}

#[test]
fn follow_deploy_replies_without_charging_an_ordinary_delivery() {
    let mut request = call();
    request["deploy"] = json!(true);
    for status in [0, 63] {
        let mut reply = callback();
        reply["callback"]["status"] = json!(status);
        let h = history(vec![request.clone(), reply]);
        let links = links::analyze(&h).unwrap();
        assert_eq!(links["counts"]["callbacks"], 1);
        assert_eq!(links["calls"][0]["deploy"], true);
        assert_eq!(links["calls"][0]["callback"]["bothDelivered"], true);
        assert_eq!(ledger::analyze(&h).unwrap()["counts"]["deliveries"], 0);
        let mut gaps = vec![];
        let mut expected =
            [ExpectedCallback::parse(&[hash(5), status.to_string(), digest(b"")]).unwrap()];
        assert_eq!(
            callbacks(&links, &[], &expected, &mut gaps).unwrap(),
            (Value::Null, 1)
        );
        expected[0].remote_status += 1;
        let (first, prefix) = callbacks(&links, &[], &expected, &mut gaps).unwrap();
        assert_eq!(prefix, 0);
        assert_eq!(first["observed"], status);
        assert!(gaps.is_empty());
    }
    request["handler"] = Value::Null;
    assert_eq!(
        links::analyze(&history(vec![request])).unwrap()["counts"]["calls"],
        0
    );
}

#[test]
fn an_external_call_without_outputs_still_identifies_the_participant() {
    let block = json!({"queueInternal":[],"incoming":[{
        "kind":"external","messageId":hash(8),"destination":who(2),
        "location":"consumed","position":{"queueSeq":"7"}
    }]});
    assert!(has_participant(&block, &[json!(who(2))]).unwrap());
    assert!(!has_participant(&block, &[json!(who(3))]).unwrap());
}

#[test]
fn a_callback_can_report_failure_without_proving_handler_execution() {
    let mut request = call();
    request["value"] =
        json!([{"currencyId":0,"amount":"0"},{"currencyId":7,"amount":u128::MAX.to_string()}]);
    let original = history(vec![request, callback()]);
    let result = links::analyze(&original).unwrap();
    let reply = &result["calls"][0]["callback"];
    assert_eq!(reply["remoteStatus"], 56);
    assert_eq!(reply["handlerOutcome"], "unknown");
    assert_eq!(reply["bothDelivered"], true);
    assert_eq!(reply["values"][0]["request"], "0");
    assert_eq!(reply["values"][0]["callback"], Value::Null);
    assert_eq!(reply["values"][1]["difference"], "5");
    assert_eq!(reply["values"][2]["difference"], u128::MAX.to_string());
    for (field, changed) in [
        ("/callback/cause", json!(hash(0))),
        ("/callback/account", json!(who(3))),
        ("/source", json!(who(9))),
        ("/method", json!("43")),
        ("/position/producer", json!(1)),
    ] {
        let mut h = original.clone();
        *h["blockAssertions"][0]["queueInternal"][1]
            .pointer_mut(field)
            .unwrap() = changed;
        let result = links::analyze(&h).unwrap();
        assert_eq!(result["counts"]["callbacks"], 0, "{field}");
        assert!(!result["gaps"].as_array().unwrap().is_empty());
    }
}

#[test]
fn check_status_then_body_in_request_order_and_keep_the_first_difference() {
    let mut second = call();
    second["messageId"] = json!(hash(3));
    let mut reply = callback();
    reply["messageId"] = json!(hash(4));
    reply["callback"]["cause"] = second["messageId"].clone();
    reply["bodyBytes"] = json!(7);
    reply["bodySha256"] = json!(digest(b"payload"));
    let links = links::analyze(&history(vec![call(), callback(), second, reply])).unwrap();
    let mut expectations = [
        ExpectedCallback::parse(&[hash(5), "56".into(), digest(b"")]).unwrap(),
        ExpectedCallback::parse(&[hash(3), "56".into(), digest(b"payload")]).unwrap(),
    ];
    let mut gaps = vec![];
    let run = |e: &[ExpectedCallback], g: &mut Vec<Value>| callbacks(&links, &[], e, g).unwrap();
    assert_eq!(run(&expectations, &mut gaps), (Value::Null, 2));
    expectations[1].body_sha256 = digest(b"other");
    let (difference, prefix) = run(&expectations, &mut gaps);
    assert_eq!(prefix, 1);
    assert_eq!(
        difference["path"],
        "/findings/links/calls/0/callback/bodySha256"
    );
    assert_eq!(difference["observed"], digest(b"payload"));
    assert_eq!(difference["expectation"], 1);
    expectations[0].remote_status = 0;
    expectations[0].body_sha256 = digest(b"wrong");
    let (difference, prefix) = run(&expectations, &mut gaps);
    assert_eq!(prefix, 0);
    assert_eq!(
        difference["path"],
        "/findings/links/calls/1/callback/remoteStatus"
    );
    assert_eq!(difference["observed"], 56);
    assert_eq!(difference["callbackId"], hash(6));
    expectations[0].message_id = hash(8);
    let (difference, prefix) = run(&expectations, &mut gaps);
    assert_eq!(prefix, 0);
    assert_eq!(difference["expectation"], 1);
    assert_eq!(
        gaps,
        vec![json!({"code":"REQUIRED_CALLBACK_UNOBSERVED","messageId":hash(8)})]
    );
    for bad in ["+1", "01", "-1", "4294967296"] {
        assert!(ExpectedCallback::parse(&[hash(5), bad.into(), digest(b"")]).is_err());
    }
}

#[test]
fn link_only_complementary_queues_and_keep_ambiguous_occurrences() {
    let mut sent = call();
    sent["location"] = json!("produced");
    sent["position"] = json!({"sourceThread":"00".repeat(34),"sourceBlockId":hash(4),"index":0,"destinationSlot":4});
    let mut received = sent.clone();
    received["location"] = json!("consumed");
    received["position"] = json!({"queueSeq":"7"});
    let mut h = history(vec![received.clone()]);
    assert_eq!(
        links::analyze(&h).unwrap()["calls"][0]["delivery"],
        "consumed-only"
    );
    let other = json!({"blockId":hash(9),"queueInternal":[sent]});
    h["blockAssertions"].as_array_mut().unwrap().push(other);
    let joined = links::analyze(&h).unwrap();
    assert_eq!(joined["counts"]["paired"], 1);
    assert_eq!(joined["calls"][0]["activePartition"], "unknown");
    assert_eq!(
        joined["calls"][0]["evidence"][1]["position"]["destinationSlot"],
        4
    );
    for changed in [
        json!({"reserveShells":"7"}),
        json!({"bodySha256":digest(b"another")}),
        json!({"bodyBytes":9}),
        json!({"location":"consumed"}),
        json!({"handler":null}),
    ] {
        let mut h = h.clone();
        h["blockAssertions"][1]["queueInternal"][0]
            .as_object_mut()
            .unwrap()
            .extend(changed.as_object().unwrap().clone());
        assert_eq!(
            links::analyze(&h).unwrap()["calls"][0]["delivery"],
            "ambiguous"
        );
    }
    h["blockAssertions"][0]["queueInternal"] = json!([received, received]);
    assert_eq!(links::analyze(&h).unwrap()["counts"]["paired"], 0);
}

#[test]
fn a_produced_callback_cannot_satisfy_a_delivery_requirement() {
    let mut reply = callback();
    reply["location"] = json!("produced");
    let result = links::analyze(&history(vec![call(), reply])).unwrap();
    assert_eq!(result["calls"][0]["callback"]["bothDelivered"], false);
    assert_eq!(result["gaps"][0]["code"], "DELIVERY_UNOBSERVED");
    let orphan = links::analyze(&history(vec![callback()])).unwrap();
    assert_eq!(orphan["counts"]["calls"], 0);
    assert_eq!(orphan["gaps"][0]["code"], "CALLBACK_CAUSE_UNOBSERVED");
}

fn account(n: u8, before: u128, after: u128) -> Value {
    json!({"dappId":hash(1),"accountId":hash(n),"body":{
        "previousBalances":[{"currencyId":2,"amount":before.to_string()}],
        "nextBalances":[{"currencyId":2,"amount":after.to_string()}]}})
}

fn record(n: u8, ord: u32, reason: u16, debit: u128, credit: u128, burn: u128) -> Value {
    json!({"dappId":hash(1),"accountId":hash(n),
        "ordinal":ord,"reason":reason,"currencyId":2,"debitAmount":debit.to_string(),
        "creditAmount":credit.to_string(),"burnAmount":burn.to_string()})
}

fn totals() -> Value {
    let mut h = history(vec![call()]);
    let b = &mut h["blockAssertions"][0];
    b["accountUpdates"] = json!([account(2, 100, 91), account(3, u128::MAX - 5, u128::MAX)]);
    b["economicsRecords"] = json!([
        record(2, 0, 1, 9, 0, 1),
        record(3, 1, 1, 0, 8, 0),
        record(3, 2, 4, 3, 0, 3)
    ]);
    h
}

#[test]
fn count_local_and_outbound_value_separately_from_reserves() {
    // The receiver is the only selected account. Its peer also sent value to another DApp.
    let mut local = call();
    local["handler"] = Value::Null;
    local["reserveShells"] = json!("10000");
    local["value"] = json!([{"currencyId":2,"amount":"32"}]);
    let mut sent = local.clone();
    sent["location"] = json!("produced");
    sent["messageId"] = json!(hash(7));
    sent["destination"] = json!(format!("{}:{}", hash(4), hash(4)));
    sent["sameDapp"] = json!(false);
    sent["value"] = json!([{"currencyId":2,"amount":"6230"}]);
    let mut h = history(vec![local, sent]);
    h["source"]["receivers"] = json!([who(3)]);
    let b = &mut h["blockAssertions"][0];
    b["accountUpdates"] = json!([
        account(2, 2_890_040, 2_847_120),
        account(3, 50_060_951_683, 50_060_882_179)
    ]);
    b["economicsRecords"] = json!([
        record(2, 0, 1, 20000, 1031, 1),
        record(2, 1, 2, 1, 0, 1),
        record(2, 2, 4, 17688, 0, 17688),
        record(3, 3, 1, 0, 10000, 0),
        record(3, 4, 4, 79536, 0, 79536)
    ]);
    let ledger = ledger::analyze(&h).unwrap();
    assert_eq!(ledger["counts"]["paired"], 1);
    assert_eq!(
        ledger["balances"][0]["transfers"],
        json!({
        "incoming":"0","outgoing":"6262","incomingQueue":[],"outgoingQueue":[0,1]})
    );
    assert_eq!(
        ledger["balances"][1]["transfers"],
        json!({
        "incoming":"32","outgoing":"0","incomingQueue":[0],"outgoingQueue":[]})
    );
    assert_eq!(ledger["groups"][0]["reserveShells"], "10000");
    assert_eq!(ledger["groups"][0]["attachedShells"], "32");
    assert_eq!(ledger["groups"][0]["comparison"], "mixed-inputs");
    assert_eq!(ledger["settlement"], "unknown");
    let mut missing = h.clone();
    missing["blockAssertions"][0]["accountUpdates"][0]["body"]["previousBalances"] = Value::Null;
    let unpaired = ledger::analyze(&missing).unwrap();
    assert_eq!(unpaired["counts"]["paired"], 0);
    assert_eq!(unpaired["counts"]["checkedBalances"], 1);
    assert!(unpaired["balances"][0].get("transfers").is_none());
    assert_eq!(unpaired["balances"][1]["transfers"]["incoming"], "32");
    for (i, changed) in [(0, "31"), (1, "6229")] {
        let mut bad = h.clone();
        bad["blockAssertions"][0]["queueInternal"][i]["value"][0]["amount"] = json!(changed);
        assert_eq!(ledger::analyze(&bad).unwrap_err().0, 4);
    }
}

#[test]
fn count_remote_value_only_on_the_observed_side_and_preserve_explicit_zero() {
    let mut h = totals();
    let b = &mut h["blockAssertions"][0];
    let mut incoming = call();
    incoming["location"] = json!("consumed");
    incoming["source"] = json!(who(3));
    incoming["destination"] = json!(who(2));
    incoming["value"] = json!([{"currencyId":0,"amount":"120"},{"currencyId":2,"amount":"6"}]);
    let mut outgoing = call();
    outgoing["location"] = json!("produced");
    outgoing["value"] = json!([{"currencyId":2,"amount":"7"},{"currencyId":7,"amount":"11"}]);
    let mut zero = call();
    zero["value"] = json!([{"currencyId":2,"amount":"0"}]);
    b["queueInternal"] = json!([call(), incoming, outgoing, zero]);
    b["accountUpdates"][0] = account(2, 100, 90);
    let ledger = ledger::analyze(&h).unwrap();
    assert_eq!(ledger["counts"]["checkedBalances"], 2);
    assert_eq!(
        ledger["balances"][0]["transfers"],
        json!({
        "incoming":"6","outgoing":"7","incomingQueue":[1],"outgoingQueue":[2,3]})
    );
    assert_eq!(
        ledger["balances"][1]["transfers"],
        json!({
        "incoming":"0","outgoing":"0","incomingQueue":[3],"outgoingQueue":[]})
    );
    assert!(
        ledger::analyze(&totals()).unwrap()["balances"][0]
            .get("transfers")
            .is_none()
    );
}

#[test]
fn compare_full_width_totals_without_wrapping_or_losing_self_transfers() {
    let mut h = totals();
    let b = &mut h["blockAssertions"][0];
    let mut same = call();
    same["destination"] = json!(who(2));
    same["value"] = json!([{"currencyId":2,"amount":u128::MAX.to_string()}]);
    b["queueInternal"] = json!([call(), same]);
    b["accountUpdates"][0] = account(2, u128::MAX, u128::MAX);
    b["economicsRecords"][0] = record(2, 0, 1, u128::MAX, u128::MAX, 0);
    let ledger = ledger::analyze(&h).unwrap();
    assert_eq!(ledger["balances"][0]["netChecked"], true);
    for key in ["incoming", "outgoing"] {
        assert_eq!(
            ledger["balances"][0]["transfers"][key],
            u128::MAX.to_string()
        );
    }
    // Both sides have identical low 128 bits but a different carry.
    h["blockAssertions"][0]["accountUpdates"][0] = account(2, u128::MAX, 0);
    h["blockAssertions"][0]["economicsRecords"][0] = record(2, 0, 1, 0, 1, 0);
    assert_eq!(ledger::analyze(&h).unwrap_err().0, 4);
    h["blockAssertions"][0]["queueInternal"][0]["value"] = json!([{"currencyId":2,"amount":"1"}]);
    assert_eq!(ledger::analyze(&h).unwrap_err().0, 5);
}

#[test]
fn leave_failed_or_special_transfers_unresolved() {
    let mut h = totals();
    let mut extra = call();
    extra["value"] = json!([{"currencyId":2,"amount":"5"}]);
    let mut deploy = extra.clone();
    deploy["deploy"] = json!(true);
    let mut credit = extra.clone();
    credit["vmCredit"] = json!(true);
    for row in [callback(), deploy, credit] {
        h["blockAssertions"][0]["queueInternal"] = json!([call(), row]);
        let ledger = ledger::analyze(&h).unwrap();
        assert_eq!(ledger["counts"]["checkedBalances"], 0);
        assert_eq!(ledger["gaps"][0]["code"], "UNRESOLVED_SHELL_TRANSFER");
    }
    let mut refusal = callback();
    refusal["value"] = json!([]);
    h["blockAssertions"][0]["queueInternal"] = json!([extra, refusal]);
    h["blockAssertions"][0]["accountUpdates"][0] = account(2, 100, 86);
    let ledger = ledger::analyze(&h).unwrap();
    assert_eq!(ledger["balances"][0]["netChecked"], true);
    assert_eq!(ledger["balances"][1]["netChecked"], false);
    assert_eq!(ledger["counts"]["paired"], 0);
    // A reply from a different account must not hide a wrong balance.
    h["blockAssertions"][0]["queueInternal"][1]["source"] = json!(who(4));
    assert_eq!(ledger::analyze(&h).unwrap_err().0, 4);
}

#[test]
fn reject_unsupported_economics_without_assuming_the_amount_burned() {
    for r in [
        record(2, 0, 2, 9, 0, 8),
        record(2, 0, 2, 9, 1, 9),
        record(2, 0, 9, 9, 0, 9),
    ] {
        let mut h = totals();
        h["blockAssertions"][0]["economicsRecords"][0] = r;
        let ledger = ledger::analyze(&h).unwrap();
        assert_eq!(ledger["gaps"][0]["code"], "OTHER_ECONOMICS_REASONS");
        assert_eq!(ledger["balances"][0]["netChecked"], false);
    }
}

#[test]
fn balance_reconciliation_accounts_for_debits_without_double_charging_burn() {
    let mut h = totals();
    let ledger = ledger::analyze(&h).unwrap();
    assert_eq!(ledger["counts"]["paired"], 1);
    assert_eq!(ledger["counts"]["equalCredits"], 1);
    assert_eq!(ledger["balances"][1]["burn"], "3");
    assert_eq!(ledger["settlement"], "unknown");
    h["blockAssertions"][0]["economicsRecords"][2]["debitAmount"] = json!("2");
    assert_eq!(ledger::analyze(&h).unwrap_err().0, 4);
    h["blockAssertions"][0]["accountUpdates"][1]["body"]["previousBalances"] = Value::Null;
    let missing = ledger::analyze(&h).unwrap();
    assert_eq!(missing["counts"]["paired"], 0);
    assert_eq!(missing["gaps"][0]["code"], "ACCOUNT_IMAGE_UNAVAILABLE");
}

#[test]
fn sum_matching_receiver_groups_without_attributing_unrelated_credits() {
    let mut h = totals();
    let mut second = call();
    second["messageId"] = json!(hash(7));
    second["source"] = json!(who(4));
    let b = &mut h["blockAssertions"][0];
    b["queueInternal"].as_array_mut().unwrap().push(second);
    // The second sender isn't in scope. Its value prevents attributing this aggregate.
    let mixed = ledger::analyze(&h).unwrap();
    assert_eq!(mixed["groups"][0]["comparison"], "mixed-inputs");
    h["source"]["receivers"] = json!([who(3)]);
    let group = ledger::analyze(&h).unwrap();
    assert_eq!(group["counts"]["deliveries"], 2);
    assert_eq!(group["groups"][0]["reserveShells"], "16");
    assert_eq!(group["groups"][0]["comparison"], "different");
    h["blockAssertions"][0]["queueInternal"][1]["reserveShells"] = json!(u128::MAX.to_string());
    assert_eq!(ledger::analyze(&h).unwrap_err().0, 5);
}

// Exercise the independent cross-checker without claiming to have decoded a block.
fn projection() -> (Files, Value) {
    let source = json!({"indexed":1,"withoutBlock":0,"includeBlocks":[]});
    let event = json!({"block_id":hash(8),"src_dapp_id":hash(1),"src_account":hash(3),
        "tx_hash":hash(5),"event_name":"example","lt":"1000","seq":0});
    let raw = json!({"data":{"blockchain":{"block":{"block_id":hash(8),"thread_id":"00".repeat(34),
        "block_merkle_tree_leaves":vec![hash(9);16]}}}});
    let staged = Files::from([
        ("review/source.json".into(), json_bytes(&source)),
        ("review/events.json".into(), json_bytes(&json!([event]))),
        (format!("review/block-{}.json", hash(8)), json_bytes(&raw)),
    ]);
    let roots = json!({"accountStateRoot":hash(1),"codeRegistryRoot":hash(2),"internalEventRingRoot":hash(3)});
    let r = call();
    let result = json!({"source":source,"historicalEligible":false,"settlement":"unknown",
        "finality":"unverified","anchor":"unverified","attestation":"unverified",
        "inclusion":"relative-to-supplied-block-id","networkConfig":"hash-from-block-part",
        "chainOrder":"provider","state":"unknown","sdkConfigHash":hash(7),"missingMessageLinks":0,
        "checked":[{"block":hash(8),"source":[hash(1),hash(3)],"lt":"1000","seq":0,"event":"example",
          "eventTxHash":hash(5),"messageMatched":true,"queueMessages":1,
          "leaf9":hash(9),"routingView":hash(4),"configHash":hash(7)}],
        "blockAssertions":[{"blockId":hash(8),"leaf9":hash(9),"providerThread":"00".repeat(34),
          "configHash":hash(7),"matchesSdkConfig":true,"routingViewId":hash(4),
          "previousStateRoots":roots,"nextStateRoots":roots,"accountUpdates":[],
          "economicsHex":"","economicsRecords":[],"queueInternal":[r],"internalMessages":[r],
          "incoming":[{"kind":"internal","messageId":hash(5),"destination":who(3),
               "location":"same-block","position":r["position"]}]}]});
    (staged, result)
}

#[test]
fn reject_changed_commitments_queue_projections_and_unsupported_claims() {
    let (staged, original) = projection();
    validate::validate(&staged, &original).unwrap();
    for (field, change) in [
        ("/settlement", json!("verified")),
        ("/historicalEligible", json!(true)),
        ("/source/indexed", json!(2)),
        ("/checked/0/event", json!("other")),
        ("/checked/0/messageMatched", json!(false)),
        ("/blockAssertions/0/matchesSdkConfig", json!(false)),
        ("/blockAssertions/0/leaf9", json!(hash(1))),
        ("/blockAssertions/0/economicsHex", json!("00")),
        (
            "/blockAssertions/0/previousStateRoots/codeRegistryRoot",
            Value::Null,
        ),
        ("/blockAssertions/0/queueInternal", json!([])),
        (
            "/blockAssertions/0/queueInternal/0/bodySha256",
            json!("bad"),
        ),
        ("/blockAssertions/0/queueInternal/0/bodyBytes", json!("4")),
        ("/blockAssertions/0/internalMessages", json!([])),
        ("/blockAssertions/0/incoming/0/kind", json!("external")),
        (
            "/blockAssertions/0/queueInternal/0/position/consumer",
            json!(1),
        ),
    ] {
        let mut h = original.clone();
        *h.pointer_mut(field).unwrap() = change;
        assert_eq!(validate::validate(&staged, &h).unwrap_err().0, 5, "{field}");
    }
}

#[test]
fn a_consistent_index_cannot_replace_the_nested_capture_digest() {
    let mut raw = Files::new();
    raw.insert("request.json".into(), b"{}".to_vec());
    let original = digest(&evidence::index_bytes(&raw).unwrap());
    raw.insert("request.json".into(), b"{ }".to_vec());
    let nested = evidence::index_bytes(&raw).unwrap();
    let payload = Files::from([
        ("captures/000/request.json".into(), b"{ }".to_vec()),
        ("captures/000/index.json".into(), nested),
    ]);
    let error = restore(&payload, "captures", &[original], &mut payload.len())
        .err()
        .unwrap();
    assert_eq!(error.2, "Nested capture index differs");
}

#[test]
fn inspection_accepts_wide_overlap_only_between_neighbours() {
    let capture = |before: u32, rows: &[(u8, u32)]| {
        let edges = rows
            .iter()
            .map(|(id, time)| json!({"node":{"block_id":hash(*id),"gen_utime":time}}))
            .collect::<Vec<_>>();
        Snapshot {
            digest: hash(1),
            facts: json!({"anchor":"block-window","window":{"before":before}}),
            files: Files::from([(
                "rpc/000.response.json".into(),
                json_bytes(&json!({"data":{"blockchain":{"blocks":{"edges":edges}}}})),
            )]),
        }
    };
    let sel = serde_json::from_value(
        json!({"kind":"message","id":hash(5),"from":11,"to":15,"findSplits":false}),
    )
    .unwrap();
    let run = |caps: &[Snapshot]| {
        inspect::report(
            &sel,
            caps,
            window(history(vec![call(), callback()])),
            &Value::Null,
        )
    };
    let primary = || capture(15, &[(8, 11), (9, 12), (10, 13)]);
    for before in [12, 13, 14] {
        let (r, _) = run(&[primary(), capture(before, &[(7, 10), (8, 11)])]).unwrap();
        assert_eq!(r["exit"], 0);
        assert_eq!(r["coverage"]["oldestCaptured"], 10);
    }
    assert!(run(&[primary(), capture(11, &[(7, 10)])]).is_err());
    assert!(run(&[primary(), capture(13, &[(7, 10), (11, 11)])]).is_err());
    assert!(run(&[primary(), capture(13, &[(8, 11)])]).is_err());
    assert!(
        run(&[
            primary(),
            capture(13, &[(7, 10), (8, 11)]),
            capture(14, &[(6, 9), (10, 13)])
        ])
        .is_err()
    );
}

#[test]
fn inspect_window_selects_deliveries_but_never_certifies_a_partition() {
    let mut h = window(across_blocks(&[(call(), 8, 9), (callback(), 9, 10)]));
    h["sdkConfigHash"] = json!(hash(22));
    let mut edges = vec![];
    for (i, b) in h["blockAssertions"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .enumerate()
    {
        b["incoming"] = json!([]);
        b["accountUpdates"] = json!([]);
        b["economicsRecords"] = json!([]);
        edges.push(json!({"node":{"block_id":b["blockId"],"gen_utime":10+i}}));
    }
    let captures = [Snapshot {
        digest: hash(1),
        facts: json!({"anchor":"block-window","window":{"before":13}}),
        files: Files::from([(
            "rpc/000.response.json".into(),
            json_bytes(&json!({"data":{"blockchain":{"blocks":{"edges":edges}}}})),
        )]),
    }];
    let mut sel: inspect::Selection = serde_json::from_value(
        json!({"kind":"dapp","id":hash(1),"from":null,"to":13,"findSplits":true}),
    )
    .unwrap();
    let run = |s: &inspect::Selection| {
        inspect::report(s, &captures, h.clone(), &Value::Null)
            .unwrap()
            .0
    };
    let r = run(&sel);
    assert_eq!(r["exit"], 0);
    assert_eq!(r["routing"]["candidates"][0]["messageId"], hash(5));
    assert_eq!(
        r["routing"]["configuration"]["observed"][0]["matchesSdk"],
        true
    );
    assert_eq!(r["routing"]["split"], "unverified");
    assert_eq!(r["settlement"], "unknown");
    assert!(r["economics"].get("reconciliation").is_none());
    let mut selection = serde_json::to_value(&sel).unwrap();
    assert!(selection.get("reconcile").is_none());
    selection["reconcile"] = json!(true);
    let checked = run(&serde_json::from_value(selection).unwrap());
    assert_eq!(checked["exit"], 5);
    assert_eq!(checked["gaps"][0]["code"], "ACCOUNT_IMAGE_UNAVAILABLE");
    assert_eq!(checked["graph"], r["graph"]);
    assert_eq!(checked["settlement"], "unknown");
    sel = serde_json::from_value(
        json!({"kind":"message","id":hash(6),"from":null,"to":13,"findSplits":false}),
    )
    .unwrap();
    assert_eq!(run(&sel)["graph"]["messageIds"], json!([hash(5), hash(6)]));
    for (from, to, code) in [
        (9, 13, "WINDOW_START_UNCOVERED"),
        (11, 13, "ORIGIN_UNOBSERVED"),
        (11, 12, "DELIVERY_UNOBSERVED"),
        (12, 13, "CALLBACK_CAUSE_UNOBSERVED"),
    ] {
        let sel = serde_json::from_value(
            json!({"kind":"message","id":hash(6),"from":from,"to":to,"findSplits":false}),
        )
        .unwrap();
        let r = run(&sel);
        assert_eq!(r["exit"], 5);
        assert!(
            array(&r, "gaps").unwrap().iter().any(|g| g["code"] == code),
            "{code} {}",
            r["gaps"]
        );
    }
}

fn inspect_totals(h: Value, reconcile: bool) -> Result<Value> {
    let mut h = window(h);
    h["sdkConfigHash"] = json!(hash(22));
    let edges = json!([{"node":{"block_id":hash(8),"gen_utime":10}}]);
    let captures = [Snapshot {
        digest: hash(1),
        facts: json!({"anchor":"block-window","window":{"before":13}}),
        files: Files::from([(
            "rpc/000.response.json".into(),
            json_bytes(&json!({"data":{"blockchain":{"blocks":{"edges":edges}}}})),
        )]),
    }];
    let sel = serde_json::from_value(json!({"kind":"dapp","id":hash(1),"from":null,"to":13,
        "findSplits":false,"reconcile":reconcile}))
    .unwrap();
    Ok(inspect::report(&sel, &captures, h, &Value::Null)?.0)
}

#[test]
fn reconcile_keeps_shell_difference_only_when_requested() {
    let mut h = totals();
    h["blockAssertions"][0]["accountUpdates"][0] = account(2, 100, 90);
    assert_eq!(inspect_totals(h.clone(), false).unwrap_err().0, 4);
    let r = inspect_totals(h, true).unwrap();
    assert_eq!(r["exit"], 5);
    assert_eq!(r["economics"]["balances"][0]["netChecked"], false);
    assert_eq!(r["economics"]["reconciliation"]["differences"], 1);
    assert_eq!(r["economics"]["reconciliation"]["rows"][0]["residual"], "1");
    assert!(
        array(&r, "gaps")
            .unwrap()
            .iter()
            .any(|g| g["code"] == "UNEXPLAINED_BALANCE" && g["currencyId"] == 2)
    );
}

#[test]
fn reconcile_keeps_refused_value_out_of_receiver_totals() {
    let mut h = totals();
    let mut request = call();
    request["value"] = json!([{"currencyId":2,"amount":"5"},{"currencyId":7,"amount":"3"},{"currencyId":8,"amount":"0"}]);
    let mut reply = callback();
    reply["value"] = json!([]);
    h["blockAssertions"][0]["queueInternal"] = json!([request, reply]);
    h["blockAssertions"][0]["accountUpdates"][0] = account(2, 100, 86);
    let r = inspect_totals(h, true).unwrap();
    let report = &r["economics"]["reconciliation"];
    assert_eq!(report["unresolvedTransfers"], 2);
    assert_eq!(r["exit"], 5);
    let rows = array(report, "rows").unwrap();
    let receiver = |currency: u32| {
        rows.iter()
            .find(|row| row["account"] == who(3) && row["currencyId"] == currency)
            .unwrap()
    };
    assert_eq!(receiver(2)["incoming"], "5");
    assert!(receiver(2)["residual"].is_null());
    assert!(receiver(7)["residual"].is_null());
    assert_eq!(receiver(8)["residual"], "0");
    assert_eq!(rows[0]["residual"], "0");
    assert_eq!(
        array(&r, "gaps")
            .unwrap()
            .iter()
            .filter(|g| g["code"] == "UNRESOLVED_INCOMING_VALUE")
            .count(),
        2
    );
}
