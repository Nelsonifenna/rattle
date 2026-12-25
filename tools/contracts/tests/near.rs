use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::process::Command;

fn run(v: &Value, exit: i32) -> Value {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("evidence.json");
    std::fs::write(&path, serde_json::to_vec(v).unwrap()).unwrap();
    let r = Command::new(env!("CARGO_BIN_EXE_rattle-contract"))
        .args(["near", "resolve", "--evidence"])
        .arg(path)
        .output()
        .unwrap();
    let out: Value = serde_json::from_slice(&r.stdout).unwrap();
    assert_eq!(r.status.code(), Some(exit), "{out}");
    out
}

fn receipt(block: &str, bytes: &[u8]) -> Value {
    let h = bs58::encode(Sha256::digest(bytes)).into_string();
    let code = STANDARD.encode(bytes);
    json!({"blockHash":block,"accountId":"receiver","account":{"blockHash":block,"globalContractAccountId":"publisher"},
        "code":{"kind":"global-account","publisherAccountId":"publisher","blockHash":block,"hash":h,"codeBase64":code,"shardHashes":[h,h]},
        "global":{"blockHash":block,"reference":"publisher","hash":h,"codeBase64":code}})
}
#[test]
fn execution_specific_code_and_replication() {
    let a = receipt("a", &wat::parse_str("(module)").unwrap());
    let b = receipt("b", &wat::parse_str("(module (func))").unwrap());
    let mut doc = json!({"chainId":"local","genesisHash":"fixture","executions":[a,b]});
    let result = run(&doc, 0);
    assert_ne!(
        result["resolved"][0]["codeHash"],
        result["resolved"][1]["codeHash"]
    );
    for (field, change) in [
        (
            "/executions/1/code/shardHashes/1",
            a["code"]["hash"].clone(),
        ),
        ("/executions/1/global", a["global"].clone()),
        ("/executions/1/code/publisherAccountId", json!("receiver")),
    ] {
        let mut altered = doc.clone();
        *altered.pointer_mut(field).unwrap() = change;
        run(&altered, 5);
    }
    doc["executions"][1]["code"] = json!({"kind":"none"});
    run(&doc, 5);
}
#[test]
fn missing_state_prefix_and_receipt() {
    let a = receipt("a", &wat::parse_str("(module)").unwrap());
    let page = json!({"blockHash":"a","accountId":"receiver","prefixBase64":"YQ==","entries":[{"keyBase64":"YWI=","valueBase64":""}],"complete":true});
    let mut doc = json!({"chainId":"local","genesisHash":"fixture","executions":[a],"statePages":[page],
        "receiptGraph":{"complete":true,"receipts":[{"id":"root","children":["child"]},{"id":"child","children":[]}],"refunds":[]}});
    run(&doc, 0);
    doc["statePages"][0]["complete"] = json!(false);
    assert!(
        run(&doc, 5)["error"]["message"]
            .as_str()
            .unwrap()
            .contains("cursor")
    );
    doc["statePages"][0] = page;
    doc["receiptGraph"]["receipts"]
        .as_array_mut()
        .unwrap()
        .pop();
    assert!(
        run(&doc, 5)["error"]["message"]
            .as_str()
            .unwrap()
            .contains("child")
    );
}
