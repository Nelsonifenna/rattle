//! Projection controls. SDK membership and real balances are checked by acceptance/avm_routes.py.
use super::*;

fn event(block: u8, account: u8, input: u8) -> Value {
    json!({"block":hash(block),"source":[hash(1),hash(account)],
           "eventTxHash":hash(input),"messageMatched":true})
}

fn indexed(mut h: Value, rows: Vec<Value>) -> Value {
    h["source"]["eventSources"] = json!([{"indexSha256":hash(99),"receiver":who(2)}]);
    h["checked"] = json!(rows);
    for b in h["blockAssertions"].as_array_mut().unwrap() {
        let inputs = b["queueInternal"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["location"] != "produced")
            .map(|m| {
                json!({"kind":"internal","location":m["location"],"messageId":m["messageId"],
                            "destination":m["destination"],"position":m["position"]})
            })
            .collect::<Vec<_>>();
        b["incoming"] = json!(inputs);
        for k in ["accountUpdates", "economicsRecords"] {
            if b[k].is_null() {
                b[k] = json!([]);
            }
        }
    }
    h
}

fn trace(h: &Value, ids: &[String]) -> (Value, Vec<Value>) {
    let findings =
        json!({"links":links::analyze(h).unwrap(), "ledger":ledger::analyze(h).unwrap()});
    let mut gaps = vec![];
    let result = event_links::analyze(h, &findings, &routes(h).unwrap(), ids, &mut gaps).unwrap();
    (result, gaps)
}

fn parent(id: u8, consumer: u32) -> Value {
    let mut m = call();
    m["messageId"] = json!(hash(id));
    m["source"] = json!(who(9));
    m["destination"] = json!(who(2));
    m["handler"] = Value::Null;
    m["position"] = json!({"producer":0,"output":id,"consumer":consumer});
    m
}

fn find_call<'a>(links: &'a Value, id: &str) -> &'a Value {
    links["calls"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["messageId"] == id)
        .unwrap()
}

#[test]
fn identical_payments_use_distinct_input_ids_and_share_block_balances() {
    let mut second = call();
    second["messageId"] = json!(hash(15));
    second["position"] = json!({"producer":7,"output":0,"consumer":8});
    let h = indexed(
        window(history(vec![parent(4, 1), call(), parent(14, 7), second])),
        vec![event(8, 2, 14), event(8, 2, 4), event(8, 2, 14)],
    );
    let (out, gaps) = trace(&h, &[hash(5), hash(15)]);
    assert!(gaps.is_empty());
    let a = find_call(&out, &hash(5));
    let b = find_call(&out, &hash(15));
    let at = |row: &Value| &out["inputs"][row["producer"].as_u64().unwrap() as usize];
    assert_eq!(at(a)["inputId"], hash(4));
    assert_eq!(at(b)["inputId"], hash(14));
    assert_eq!(at(b)["checkedEvents"], json!([0, 2]));
    assert_eq!(a["senderBalance"], b["senderBalance"]);
    assert_eq!(a["receiverBalance"], b["receiverBalance"]);
    assert_ne!(a["senderBalance"], a["receiverBalance"]);
    assert!(a["receiver"].is_null() && a["callback"].is_null());
    assert_eq!(out["settlement"], "unknown");
    // Both producer executions are also deliveries of their own requests.
    assert_eq!(
        out["counts"],
        json!({"linkedCalls":4,"linkedInputs":2,"linkedEvents":3})
    );
}

#[test]
fn a_queue_sequence_or_ambiguous_consumer_cannot_name_the_producer() {
    let h = indexed(
        window(history(vec![parent(4, 1), call()])),
        vec![event(8, 2, 4)],
    );
    for cause in ["queue", "account", "batch", "unmatched"] {
        let mut modified = h.clone();
        let inputs = &mut modified["blockAssertions"][0]["incoming"];
        match cause {
            "queue" => {
                inputs[0]["location"] = json!("consumed");
                inputs[0]["position"] = json!({"queueSeq":"1"});
            }
            "account" => inputs[0]["destination"] = json!(who(12)),
            "batch" => {
                let mut other = inputs[0].clone();
                other["messageId"] = json!(hash(18));
                inputs.as_array_mut().unwrap().push(other);
            }
            _ => modified["checked"][0]["messageMatched"] = json!(false),
        };
        let (out, gaps) = trace(&modified, &[hash(5)]);
        assert!(
            out["calls"]
                .as_array()
                .unwrap()
                .iter()
                .all(|c| c["messageId"] != hash(5)),
            "{cause}"
        );
        assert_eq!(
            gaps.last().unwrap()["code"],
            "REQUIRED_EVENT_LINK_UNOBSERVED"
        );
    }
}

#[test]
fn receiver_and_callback_require_their_own_block_account_and_input() {
    let h = indexed(
        window(across_blocks(&[(call(), 8, 9), (callback(), 9, 10)])),
        vec![event(9, 3, 5), event(10, 2, 6)],
    );
    let (out, gaps) = trace(&h, &[hash(5)]);
    assert!(gaps.is_empty());
    let row = find_call(&out, &hash(5));
    assert!(row["producer"].is_null() && row["senderBalance"].is_null());
    assert_eq!(row["receiver"], 0);
    assert_eq!(row["callback"], 1);
    assert_eq!(row["receiverBalance"], 0);
    let mut changed = h;
    changed["checked"] = json!([
        event(8, 3, 5),
        event(9, 2, 5),
        event(10, 2, 22),
        event(9, 2, 6)
    ]);
    let (out, gaps) = trace(&changed, &[]);
    assert_eq!(out["calls"], json!([]));
    assert_eq!(gaps, vec![json!({"code":"NO_EVENT_LINK"})]);
}

#[test]
fn supplied_blocks_must_include_the_specific_event_source() {
    let mut h = indexed(
        window(history(vec![call(), callback()])),
        vec![event(8, 3, 5)],
    );
    h["source"]["eventSources"][0]["includeBlocks"] = json!([hash(8)]);
    assert!(trace(&h, &[]).1.is_empty());
    h["source"]["eventSources"][0]["receiver"] = json!(who(44));
    assert_eq!(trace(&h, &[]).1[0]["code"], "BLOCK_WITHOUT_PARTICIPANT");
}

#[test]
fn event_inputs_share_the_capture_limit_and_keep_old_requests_canonical() {
    let prior = json!({"schema":ROUTES,"captures":[hash(1)],"bases":[],"projectLockSha256":null,
                     "systemMintersSha256":digest(b""),"requireCallback":[],"expectCallback":[],
                     "requireSettlement":false,"parser":{}});
    let mut r: Request = serde_json::from_value(prior.clone()).unwrap();
    assert_eq!(json!(&r), prior);
    r.require_event_link.push(hash(45));
    assert_eq!(r.check().unwrap_err().0, 2);
    r.event_sources = (2..=16).map(hash).collect();
    r.check().unwrap();
    r.require_event_link.push(hash(45));
    assert_eq!(r.check().unwrap_err().0, 2);
    r.require_event_link.pop();
    r.bases.push(hash(17));
    assert_eq!(r.check().unwrap_err().0, 5);
    r.bases.clear();
    r.event_sources[0] = hash(1);
    assert_eq!(r.check().unwrap_err().0, 2);
    r.event_sources[0] = hash(2);
    r.schema = REQUEST.to_owned();
    assert_eq!(r.check().unwrap_err().0, 2);
}

// Staging consumes reconstructed snapshots. The SDK runs separately in acceptance.
fn scope() -> Value {
    json!({"target":"acki-avm-v2","network":"dev","genesis":"local","projectLockSha256":hash(50)})
}

fn staged_window() -> (Files, Value) {
    let block = json!({"block_id":hash(8),"thread_id":"00".repeat(34),"seq_no":17,
                      "block_merkle_tree_leaves":vec![hash(2);16],"data":"AA=="});
    let mut window = scope();
    window["anchor"] = json!("block-window");
    window["pages"] = json!(1);
    let primary = Snapshot {
        digest: hash(1),
        facts: window,
        files: Files::from([(
            "rpc/000.response.json".into(),
            json_bytes(&json!({"data":{"blockchain":{"blocks":{"edges":[{"node":block}]}}}})),
        )]),
    };
    let staged = stage::stage(&[primary], &[], &[], stage::Mode::Routes).unwrap();
    (staged, block)
}

fn event_page(id: u8, block: Option<&Value>) -> Snapshot {
    let mut facts = scope();
    facts["anchor"] = json!("latest-only");
    facts["receiver"] = json!(who(id));
    let mut files = Files::new();
    let mut edges = vec![];
    let mut records = vec![];
    let mut blocks = vec![];
    if let Some(b) = block {
        edges.push(json!({"node":{"block_id":b["block_id"],"tx_hash":hash(5),"seq":0}}));
        records.push(event(8, id, 5));
        blocks.push(json!({"id":b["block_id"],"response":"entry"}));
        files.insert(
            "entry".into(),
            json_bytes(&json!({"data":{"blockchain":{"block":b}}})),
        );
    }
    facts["events"] = json!({"pages":1,"records":records,"blocks":blocks});
    files.insert(
        "rpc/001.response.json".into(),
        json_bytes(&json!({"data":{"blockchain":{"avm_events":{"edges":edges}}}})),
    );
    Snapshot {
        digest: hash(id),
        facts,
        files,
    }
}

#[test]
fn empty_event_sources_preserve_order_and_indexed_rows() {
    let (mut original, block) = staged_window();
    let mut pair = [event_page(2, None), event_page(3, Some(&block))];
    for empty in [0, 1] {
        let mut staged = original.clone();
        stage::include_events(&mut staged, &pair, &[]).unwrap();
        let source = wire::parse(&staged["review/source.json"]).unwrap();
        assert_eq!(source["receivers"], json!([who(2), who(3)]));
        assert_eq!(source["eventSources"][empty]["indexSha256"], hash(2));
        assert_eq!(source["eventSources"][empty]["indexed"], 0);
        assert_eq!(source["eventSources"][1 - empty]["indexed"], 1);
        assert_eq!(source["indexed"], 1);
        let rows = wire::parse(&staged["review/events.json"]).unwrap();
        assert_eq!(
            rows,
            json!([{"block_id":hash(8),"tx_hash":hash(5),"seq":0}])
        );
        pair.reverse();
    }
    pair[1].facts["events"]["blocks"] = json!([]);
    let err = stage::include_events(&mut original, &pair, &[]).unwrap_err();
    assert_eq!(err.0, 5);
    assert!(err.2.contains("--event-blocks"));
}

#[test]
fn only_a_verified_empty_page_can_omit_blocks_in_a_window() {
    let (mut staged, _) = staged_window();
    for mode in [stage::Mode::History, stage::Mode::Routes] {
        let err = stage::stage(&[event_page(2, None)], &[], &[], mode).unwrap_err();
        assert!(err.2.contains("--include-block"));
    }
    let mut missing = event_page(2, None);
    missing.files.clear();
    let mut no_pages = event_page(2, None);
    no_pages.facts["events"]["pages"] = json!(0);
    let mut wrong_count = event_page(2, None);
    wrong_count.facts["events"]["records"] = json!([event(8, 2, 5)]);
    for bad in [missing, no_pages, wrong_count] {
        let err = stage::include_events(&mut staged, &[bad], &[]).unwrap_err();
        assert_eq!(err.0, 5);
    }
}

#[test]
fn an_empty_event_page_keeps_the_callback_mismatch_and_the_gap() {
    let (mut staged, _) = staged_window();
    stage::include_events(&mut staged, &[event_page(2, None)], &[]).unwrap();
    let mut h = indexed(window(history(vec![call(), callback()])), vec![]);
    h["source"] = wire::parse(&staged["review/source.json"]).unwrap();
    h["missingMessageLinks"] = json!(0);
    let mut primary = scope();
    primary["anchor"] = json!("block-window");
    let mut req: Request = serde_json::from_value(json!({
        "schema":ROUTES,"captures":[hash(1)],"eventSources":[hash(2)],"bases":[],
        "projectLockSha256":null,"systemMintersSha256":digest(b""),"requireCallback":[],
        "expectCallback":[{"messageId":hash(5),"remoteStatus":56,"bodySha256":digest(b"")}],
        "requireSettlement":false,"parser":{}
    }))
    .unwrap();
    let (gap, _) = build_report(&req, &primary, "recorded-only", h.clone(), None).unwrap();
    assert_eq!(gap["exit"], 5);
    assert_eq!(gap["gaps"], json!([{"code":"NO_EVENT_LINK"}]));
    assert_eq!(gap["coverage"]["events"], 0);
    assert_eq!(gap["matchedCallbackPrefix"], 1);
    req.expect_callback[0].remote_status = 1;
    let (report, _) = build_report(&req, &primary, "recorded-only", h, None).unwrap();
    assert_eq!(report["exit"], 4);
    assert_eq!(report["gaps"], gap["gaps"]);
    assert_eq!(report["firstMismatch"]["expected"], 1);
    assert_eq!(report["firstMismatch"]["observed"], 56);
    assert_eq!(report["firstMismatch"]["messageId"], hash(5));
    assert_eq!(
        report["firstMismatch"]["path"],
        "/findings/links/calls/0/callback/remoteStatus"
    );
}

#[test]
fn an_event_source_can_neither_extend_a_window_nor_change_its_fields() {
    let (original, block) = staged_window();
    let mut account = event_page(3, None).facts;
    account["events"]["includeBlocks"] = json!([hash(8)]);
    account["events"]["blocks"] = json!([{"id":hash(8),"response":"entry"}]);
    let join = |staged: &mut Files, facts: Value, value: &Value| {
        let mut extra = event_page(3, None);
        extra.facts = facts;
        extra.files.insert(
            "entry".into(),
            json_bytes(&json!({"data":{"blockchain":{"block":value}}})),
        );
        stage::include_events(staged, &[extra], &[])
    };
    let mut merged = original.clone();
    join(&mut merged, account.clone(), &block).unwrap();
    let name = format!("review/block-{}.json", hash(8));
    assert_eq!(merged[&name], original[&name]);
    assert_eq!(merged.len(), original.len());
    merged.remove(&name);
    assert_eq!(join(&mut merged, account.clone(), &block).unwrap_err().0, 5);
    for key in [
        "data",
        "seq_no",
        "thread_id",
        "block_merkle_tree_leaves",
        "block_id",
    ] {
        let mut other = block.clone();
        other[key] = json!("different");
        let err = join(&mut original.clone(), account.clone(), &other).unwrap_err();
        assert_eq!(err.0, 5);
        assert!(err.2.ends_with(key));
    }
    for key in ["network", "genesis", "projectLockSha256", "anchor"] {
        let mut other = account.clone();
        other[key] = json!("different");
        assert_eq!(join(&mut original.clone(), other, &block).unwrap_err().0, 2);
    }
}
