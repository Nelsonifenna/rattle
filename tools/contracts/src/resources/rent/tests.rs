use crate::resources::audit;
use serde_json::{Value, json};

fn frozen() -> Value {
    serde_json::from_str(include_str!("../../../tests/fixtures/avm/frozen-rent.json")).unwrap()
}

fn refuses(record: &Value, exit: u8) {
    assert_eq!(audit(record).unwrap_err().0, exit, "{record}");
}

fn exact_payment() -> Value {
    let mut v = frozen();
    v["value"] = json!("87430");
    v["storage"]["debtAfter"] = json!("0");
    v["storage"]["unpaidAfter"] = json!(0);
    v["sender"]["after"] = json!("1778022");
    v["receiver"]["charged"] = json!("87430");
    v["guest"] = json!({"status":0,"fuel":"20867"});
    v
}

#[test]
fn a_failed_guest_has_no_success_balance_to_compare() {
    let mut v = exact_payment();
    assert_eq!(audit(&v).unwrap()["expectedStatus"], 0);

    // At exact payment the balances alone cannot distinguish failure from success.
    v["guest"] = json!({"status":1700,"fuel":"20084"});
    refuses(&v, 5);
    // On a trap the receiver does not keep the reserve.
    v["prepaid"] = json!("1");
    v["sender"]["charged"] = json!("1129");
    v["sender"]["after"] = json!("1778021");
    v["guest"] = json!({"status":30,"fuel":"15736"});
    refuses(&v, 5);
}

#[test]
fn a_refused_output_can_have_zero_vm_and_contract_status() {
    let mut v = exact_payment();
    v["sender"]["charged"] = json!("1129");
    v["sender"]["after"] = json!("1778021");
    v["callbackRequested"] = json!(true);
    v["guest"] = json!({"status":0,"fuel":"28537"});
    v["callback"] = json!({"status":0,"shells":null});
    assert_eq!(audit(&v).unwrap()["callbackStatus"], 0);
    v["callback"]["status"] = json!(56);
    refuses(&v, 5);
    v["callback"]["shells"] = json!("0");
    refuses(&v, 5);

    // The stand returned the reserve to the sender.
    v["prepaid"] = json!("8");
    v["sender"]["charged"] = json!("1137");
    v["callback"]["shells"] = json!("8");
    refuses(&v, 5);
}

#[test]
fn exact_payment_without_a_handler_still_needs_a_delivery_result() {
    let mut v = exact_payment();
    v["guest"] = json!({"status":null,"fuel":"28518"});
    refuses(&v, 5);
}

#[test]
fn a_frozen_receiver_cannot_keep_the_rejection_fee() {
    let mut v = frozen();
    v["receiver"]["after"] = json!("3");
    refuses(&v, 4);
}

#[test]
fn a_frozen_refusal_keeps_the_unpaid_count() {
    let mut v = frozen();
    v["storage"]["unpaidAfter"] = json!(2);
    refuses(&v, 4);
}

#[test]
fn the_local_rent_rule_does_not_cover_another_dapp() {
    let mut v = frozen();
    let address = v["receiver"]["address"].as_str().unwrap();
    v["receiver"]["address"] = json!(format!("ff{}", &address[2..]));
    refuses(&v, 5);
}

#[test]
fn lowering_the_receipt_cannot_hide_a_spurious_refund() {
    let mut v = frozen();
    assert_eq!(audit(&v).unwrap()["senderRent"], "127");
    v["sender"]["charged"] = json!("1127");
    v["sender"]["after"] = json!("1865450");
    refuses(&v, 4);
    v["senderFees"]["external"] = json!(u128::MAX.to_string());
    refuses(&v, 5);
}

#[test]
fn rejection_can_consume_all_value_without_a_callback() {
    let mut v = frozen();
    let report = audit(&v).unwrap();
    assert_eq!(report["expectedStatus"], 12);
    assert_eq!(report["rejectionFee"], "3");
    assert_eq!(report["returned"], "0");
    assert_eq!(report["receiverFuel"], "0");
    assert!(report["callbackStatus"].is_null());
    v["value"] = json!("4");
    assert_eq!(audit(&v).unwrap()["returned"], "1");
    v["sender"]["after"] = json!("1865448");
    refuses(&v, 4);
    v["sender"]["after"] = json!("1865449");
    v["callback"] = json!({"status":12,"shells":"1"});
    refuses(&v, 4);
}

#[test]
fn only_the_callback_can_return_unused_reserve() {
    let mut v = frozen();
    v["prepaid"] = json!("8");
    v["sender"]["charged"] = json!("1136");
    v["sender"]["after"] = json!("1865444");
    v["receiver"]["charged"] = json!("8");
    let report = audit(&v).unwrap();
    assert_eq!(report["rejectionFee"], "3");
    assert_eq!(report["burnedReserve"], "5");
    assert_eq!(report["returned"], "3");
    v["callbackRequested"] = json!(true);
    v["sender"]["charged"] = json!("1137");
    v["sender"]["after"] = json!("1865448");
    v["receiver"]["charged"] = json!("3");
    refuses(&v, 5);
    v["callback"] = json!({"status":12,"shells":"8"});
    assert_eq!(audit(&v).unwrap()["burnedReserve"], "0");
    v["callback"]["shells"] = json!("3");
    refuses(&v, 4);
    v["callback"] = json!({"status":56,"shells":"8"});
    refuses(&v, 4);
}

#[test]
fn third_miss_and_frozen_refusal_have_different_receipts() {
    let mut v = frozen();
    v["storage"]["debtBefore"] = json!("87213");
    v["storage"]["debtAfter"] = json!("87321");
    v["storage"]["unpaidBefore"] = json!(2);
    v["prepaid"] = json!("8");
    v["sender"]["before"] = json!("1867714");
    v["sender"]["charged"] = json!("1136");
    v["sender"]["after"] = json!("1866575");
    let third = audit(&v).unwrap();
    assert_eq!(third["rentPaid"], "3");
    assert_eq!(third["burnedReserve"], "8");
    assert_eq!(third["returned"], "0");
    assert_eq!(third["expectedStatus"], 12);
    assert!(third["callbackStatus"].is_null());
    v["receiver"]["charged"] = json!("8");
    refuses(&v, 4);
}

#[test]
fn third_unpaid_call_collects_rent_before_freezing() {
    let mut v = frozen();
    v["storage"]["debtBefore"] = json!("87213");
    v["storage"]["debtAfter"] = json!("87321");
    v["storage"]["unpaidBefore"] = json!(2);
    let report = audit(&v).unwrap();
    assert_eq!(report["rentPaid"], "3");
    assert_eq!(report["rejectionFee"], "0");
    assert_eq!(report["expectedStatus"], 12);
    v["storage"]["unpaidBefore"] = json!(1);
    v["storage"]["unpaidAfter"] = json!(2);
    assert_eq!(audit(&v).unwrap()["expectedStatus"], 56);
    v["storage"]["debtAfter"] = json!("87213");
    refuses(&v, 4);
}

#[test]
fn reserve_cannot_pay_the_last_shell_of_rent() {
    let mut v = frozen();
    v["value"] = json!("87429");
    v["prepaid"] = json!("8");
    v["sender"]["charged"] = json!("1136");
    v["sender"]["after"] = json!("1865444");
    v["receiver"]["charged"] = json!("8");
    assert_eq!(audit(&v).unwrap()["frozen"], true);
    v["guest"] = json!({"status":0,"fuel":"20867"});
    refuses(&v, 4);
    v["value"] = json!("87430");
    v["storage"]["unpaidAfter"] = json!(0);
    v["storage"]["debtAfter"] = json!("0");
    v["sender"]["after"] = json!("1778014");
    v["receiver"]["charged"] = json!("87430");
    v["receiver"]["after"] = json!("8");
    let report = audit(&v).unwrap();
    assert_eq!(report["rentPaid"], "87430");
    assert_eq!(report["expectedStatus"], 0);
    assert_eq!(report["frozen"], false);
    v["guest"]["fuel"] = json!("1031871956");
    refuses(&v, 4);
    v["guest"] = Value::Null;
    refuses(&v, 5);
}

#[test]
fn callback_distinguishes_an_explicit_zero_from_no_shell_entry() {
    let mut v = frozen();
    v["callbackRequested"] = json!(true);
    v["sender"]["charged"] = json!("1129");
    v["sender"]["after"] = json!("1865448");
    v["callback"] = json!({"status":12,"shells":"0"});
    assert_eq!(audit(&v).unwrap()["callbackStatus"], 12);
    v["callback"]["shells"] = Value::Null;
    refuses(&v, 5);
    v["value"] = json!("87430");
    v["storage"]["debtAfter"] = json!("0");
    v["storage"]["unpaidAfter"] = json!(0);
    v["sender"]["after"] = json!("1778021");
    v["receiver"]["charged"] = json!("87430");
    v["guest"] = json!({"status":0,"fuel":"20886"});
    v["callback"]["status"] = json!(0);
    assert_eq!(audit(&v).unwrap()["callbackStatus"], 0);
    v["callback"]["shells"] = json!("0");
    refuses(&v, 4);
}

#[test]
fn malformed_or_unbounded_inputs_cannot_establish_a_rent_payment() {
    let original = frozen();
    for (field, invalid) in [
        ("value", json!("03")),
        ("prepaid", json!(1)),
        ("profile", json!("shellnet")),
        ("callbackRequested", json!(null)),
        ("unknown", json!(true)),
    ] {
        let mut v = original.clone();
        v[field] = invalid;
        refuses(&v, 5);
    }
    for field in original.as_object().unwrap().keys() {
        let mut v = original.clone();
        v.as_object_mut().unwrap().remove(field);
        refuses(&v, 5);
    }
    let mut v = original.clone();
    v["receiver"]["address"] = v["sender"]["address"].clone();
    refuses(&v, 5);
    let mut v = original;
    v["storage"]["debtBefore"] = json!(u128::MAX.to_string());
    refuses(&v, 5);
}
