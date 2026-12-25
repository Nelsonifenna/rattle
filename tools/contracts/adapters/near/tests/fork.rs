//! Import one receiver into a fresh sandbox. Never contact the source provider.
use base64::{engine::general_purpose::STANDARD, Engine};
use near_workspaces::{types::NearToken, AccountDetailsPatch, AccountId};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;

#[tokio::test]
async fn read_receiver() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let v: Value = serde_json::from_slice(&fs::read("/build/input.json")?)?;
    let receiver: AccountId = v["receiver"].as_str().ok_or("receiver")?.parse()?;
    let wasm = fs::read("/build/code.wasm")?;
    let method = v["method"].as_str().ok_or("method")?;
    let args = STANDARD.decode(v["args"].as_str().ok_or("args")?)?;
    let amount = NearToken::from_yoctonear(v["amount"].as_str().ok_or("amount")?.parse()?);
    let locked = NearToken::from_yoctonear(v["locked"].as_str().ok_or("locked")?.parse()?);
    let usage = v["storageUsage"].as_u64().ok_or("storage usage")?;
    let worker = near_workspaces::sandbox().await?;
    let mut patch = worker
        .patch(&receiver)
        .account(
            AccountDetailsPatch::default()
                .balance(amount)
                .locked(locked)
                .storage_usage(usage),
        )
        .code(&wasm);
    let mut expected = std::collections::BTreeMap::new();
    for row in v["rows"].as_array().ok_or("state")? {
        let k = STANDARD.decode(row["key"].as_str().ok_or("key")?)?;
        let data = STANDARD.decode(row["value"].as_str().ok_or("value")?)?;
        patch = patch.state(&k, &data);
        assert!(expected.insert(k, data).is_none());
    }
    patch.transact().await?;
    assert_eq!(worker.view_code(&receiver).await?, wasm);
    let actual = worker.view_account(&receiver).await?;
    assert_eq!(
        (actual.balance, actual.locked, actual.storage_usage),
        (amount, locked, usage)
    );
    let before = worker.view_state(&receiver).await?;
    assert_eq!(before.len(), expected.len());
    for (key, value) in &expected {
        assert_eq!(before.get(key), Some(value));
    }
    let raw = worker.view(&receiver, method).args(args).await?;
    assert_eq!(before, worker.view_state(&receiver).await?);
    fs::write(
        "/work/observed.json",
        serde_json::to_vec(&json!({
            "receiver":receiver,"method":method,"keys":expected.len(),
            "wasmSha256":format!("{:x}",Sha256::digest(&wasm)),
            "resultBase64":STANDARD.encode(raw.result),"logs":raw.logs,
            "stateUnchanged":true
        }))?,
    )?;
    Ok(())
}
