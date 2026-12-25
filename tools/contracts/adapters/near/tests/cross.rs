//! C11. The AVM module deploys but has an incompatible contract entrypoint.
use std::{env, fs, path::PathBuf};
mod support;
use support::*;

#[tokio::test]
async fn avm_batch_wasm_is_refused_by_near_host() -> Result<()> {
    let wasm = fs::read(env::var("WC_FOREIGN_WASM")?)?;
    assert_eq!(sha(&fs::read(env::var("NEAR_SANDBOX_BIN_PATH")?)?), HOST);
    let worker = near_workspaces::sandbox().await?;
    let account = worker.dev_create_account().await?;
    let deployment = account.deploy(&wasm).await?;
    let contract = deployment.into_result()?;
    assert_eq!(contract.view_code().await?, wasm);
    let before = contract.view_state().await?;
    let result = contract
        .call("process_message")
        .args(Vec::new())
        .gas(CALL_GAS)
        .transact()
        .await?;
    record("foreign", &result)?;
    assert!(result.is_failure());
    assert!(
        result.failures().iter().any(|outcome| {
            format!("{:?}", (**outcome).clone().into_result())
                .contains("MethodResolveError(MethodInvalidSignature)")
        }),
        "{result:#?}"
    );
    assert_eq!(contract.view_state().await?, before);
    let dir = PathBuf::from(env::var("WC_NEAR_OUT")?);
    fs::write(dir.join("foreign.sha256"), sha(&wasm))?;
    Ok(())
}
