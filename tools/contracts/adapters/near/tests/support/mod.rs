use near_workspaces::{result::ExecutionFinalResult, types::Gas};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};
pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
pub const HOST: &str = "634bc8c5e14a53c2a622c787975201b1505ec07712b8159f38e97ede3607e114";
// Keep the receipt budget stable when near-workspaces changes max_gas().
pub const CALL_GAS: Gas = Gas::from_tgas(300);
pub fn sha(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}
pub fn record(name: &str, result: &ExecutionFinalResult) -> Result<()> {
    let dir = PathBuf::from(env::var("WC_NEAR_OUT")?);
    let outcomes:Vec<_>=result.receipt_outcomes().iter().map(|r|json!({
        "id":r.transaction_hash.to_string(),"block":r.block_hash.to_string(),
        "receiver":r.executor_id.as_str(),"children":r.receipt_ids.iter().map(ToString::to_string).collect::<Vec<_>>(),
        "logs":r.logs,"success":r.is_success(),"failure":r.is_failure(),
        "gasBurnt":r.gas_burnt.as_gas().to_string(),"tokensBurnt":r.tokens_burnt.as_yoctonear().to_string(),
        "status":format!("{:?}",r.clone().into_result()),
    })).collect();
    fs::write(
        dir.join(format!("{name}.json")),
        serde_json::to_vec_pretty(&json!({
            "schema":"wc/near-local/1","transactionSuccess":result.is_success(),"receipts":outcomes,"host":HOST
        }))?,
    )?;
    Ok(())
}
