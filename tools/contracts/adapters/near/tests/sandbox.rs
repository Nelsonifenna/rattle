//! Run final Wasm on the pinned local sandbox. No RPC endpoint is accepted.
use base64::{engine::general_purpose::STANDARD, Engine};
use near_workspaces::{
    operations::Function,
    types::{Gas, NearToken},
};
use serde_json::{json, Value};
use std::{env, fs, path::PathBuf};

mod support;
use support::*;
#[tokio::test]
async fn reservation_receipts() -> Result<()> {
    let host = env::var("NEAR_SANDBOX_BIN_PATH")?;
    assert_eq!(sha(&fs::read(host)?), HOST);
    let inputs = PathBuf::from(env::var("WC_NEAR_WASM")?);
    let out = PathBuf::from(env::var("WC_NEAR_OUT")?);
    let vault_wasm = fs::read(inputs.join("vault.wasm"))?;
    let worker_wasm = fs::read(inputs.join("worker.wasm"))?;
    let worker = near_workspaces::sandbox().await?;
    let owner = worker.dev_create_account().await?;
    let stranger = worker.dev_create_account().await?;
    let peer = worker.dev_deploy(&worker_wasm).await?;
    let vault = worker.dev_deploy(&vault_wasm).await?;
    assert_eq!(sha(&vault.view_code().await?), sha(&vault_wasm));
    assert_eq!(sha(&peer.view_code().await?), sha(&worker_wasm));
    fs::write(
        out.join("actors.json"),
        serde_json::to_vec_pretty(&json!({
            "sandbox":HOST,"protocol":86,"vault":vault.id(),"worker":peer.id(),"owner":owner.id(),
            "vaultSha256":sha(&vault_wasm),"workerSha256":sha(&worker_wasm),
        }))?,
    )?;
    let init = json!({"free":"10","max_amount":"10","authorized_sender":owner.id()});
    vault
        .call("new")
        .args_json(&init)
        .transact()
        .await?
        .into_result()?;
    peer.call("new")
        .args_json(json!({"owner":owner.id(),"vault":vault.id(),"version":1,"fixture":"success"}))
        .transact()
        .await?
        .into_result()?;
    let pre = vault.view_state().await?;
    let args = |id: u64, amount: &str| json!({"id":id,"amount":amount,"beneficiary":owner.id(),"peer":peer.id()});
    let mut cases = vec![
        ("repeat-init", vault.call("new").args_json(&init)),
        (
            "attached-deposit",
            owner
                .call(vault.id(), "reserve")
                .args_json(args(1, "4"))
                .deposit(NearToken::from_yoctonear(1))
                .gas(CALL_GAS),
        ),
        (
            "wrong-caller",
            stranger
                .call(vault.id(), "reserve")
                .args_json(args(1, "4"))
                .gas(CALL_GAS),
        ),
        (
            "private-callback",
            owner
                .call(vault.id(), "resolve")
                .args_json(json!({"id":1,"peer":peer.id()})),
        ),
        (
            "zero",
            owner
                .call(vault.id(), "reserve")
                .args_json(args(1, "0"))
                .gas(CALL_GAS),
        ),
        (
            "over-limit",
            owner
                .call(vault.id(), "reserve")
                .args_json(args(1, &u128::MAX.to_string()))
                .gas(CALL_GAS),
        ),
    ];
    for (name, call) in cases.drain(..) {
        let result = call.transact().await?;
        record(name, &result)?;
        if name == "attached-deposit" {
            details(&worker.rpc_addr(), name, &result)?;
        }
        assert!(result.is_failure(), "{name}");
        assert_eq!(pre, vault.view_state().await?, "{name}");
    }
    let batch = owner
        .batch(vault.id())
        .call(
            Function::new("reserve")
                .args_json(args(1, "4"))
                .gas(Gas::from_tgas(120)),
        )
        .call(
            Function::new("reserve")
                .args_json(args(1, "4"))
                .gas(Gas::from_tgas(100)),
        )
        .transact()
        .await?;
    record("second-action-failed", &batch)?;
    details(&worker.rpc_addr(), "second-action-failed", &batch)?;
    assert!(batch.is_failure());
    assert_eq!(batch.receipt_failures().len(), 1);
    let status = format!("{:?}", batch.receipt_failures()[0].clone().into_result());
    assert!(status.contains("index: Some(1)"), "{status}");
    assert_eq!(pre, vault.view_state().await?);
    assert!(!batch
        .receipt_outcomes()
        .iter()
        .any(|r| &r.executor_id == peer.id()));
    for (id, mode, amount, free, pending) in [
        (1, "success", "3", "7", 0),
        (2, "refusal", "4", "7", 0),
        (3, "fail", "2", "5", 1),
        (4, "malformed", "1", "4", 2),
        (5, "oversized", "1", "3", 3),
    ] {
        owner
            .call(peer.id(), "set_fixture")
            .args_json(json!({"fixture":mode}))
            .transact()
            .await?
            .into_result()?;
        let tx = owner
            .call(vault.id(), "reserve")
            .args_json(args(id, amount))
            .gas(CALL_GAS)
            .transact()
            .await?;
        record(mode, &tx)?;
        details(&worker.rpc_addr(), mode, &tx)?;
        assert!(tx.is_success(), "{mode}: {tx:?}");
        if let Some(reason) = match mode {
            "fail" => Some("peer receipt failed"),
            "malformed" => Some("peer result malformed"),
            "oversized" => Some("peer result too large"),
            _ => None,
        } {
            assert!(
                tx.receipt_failures()
                    .iter()
                    .any(|r| &r.executor_id == vault.id() && r.logs.iter().any(|s| s == reason)),
                "{mode}: {tx:?}"
            );
        }
        let children = tx.receipt_outcomes();
        assert!(
            children
                .iter()
                .any(|r| &r.executor_id == peer.id() && r.is_failure() == (mode == "fail")),
            "peer: {mode}"
        );
        assert_eq!(
            children
                .iter()
                .filter(|r| &r.executor_id == vault.id() && r.is_failure())
                .count(),
            usize::from(id >= 3),
            "callback: {mode}"
        );
        let state: Value = vault.view("state").await?.json()?;
        assert_eq!(state["free"], free, "{mode}");
        assert_eq!(state["completed"], json!([[owner.id(), "3"]]));
        assert_eq!(
            state["pending"].as_array().unwrap().len(),
            pending,
            "{mode}"
        );
        let raw: Vec<_> = vault
            .view_state()
            .await?
            .iter()
            .map(|(k, v)| json!({"key":STANDARD.encode(k),"value":STANDARD.encode(v)}))
            .collect();
        fs::write(
            out.join(format!("{mode}-state.json")),
            serde_json::to_vec(&json!({"raw":raw,"state":state}))?,
        )?;
    }
    let prior = vault.view_state().await?;
    let forged = owner
        .call(vault.id(), "recover_refusal")
        .args_json(json!({"id":4,"peer":peer.id(),"evidence_version":1}))
        .transact()
        .await?;
    assert!(forged.is_failure());
    assert_eq!(prior, vault.view_state().await?);
    for n in 0..2 {
        let tx = owner
            .call(peer.id(), "confirm_refusal")
            .args_json(json!({"id":4}))
            .gas(CALL_GAS)
            .transact()
            .await?;
        record(&format!("resolution-{n}"), &tx)?;
        assert!(tx.receipt_failures().is_empty());
        let state: Value = vault.view("state").await?.json()?;
        assert_eq!(state["free"], "4");
        assert_eq!(state["consumed"], json!([1, 2, 4]));
        assert_eq!(
            state["consumed_peers"],
            json!([peer.id(), peer.id(), peer.id()])
        );
    }
    // A registered account can name itself but cannot resolve a peer's ticket.
    let before = vault.view_state().await?;
    let wrong = owner
        .call(vault.id(), "recover_refusal")
        .args_json(json!({"id":4,"peer":owner.id(),"evidence_version":1}))
        .gas(CALL_GAS)
        .transact()
        .await?;
    assert!(
        wrong.is_failure()
            && wrong.receipt_failures().iter().any(|receipt| {
                &receipt.executor_id == vault.id()
                    && receipt
                        .logs
                        .iter()
                        .any(|s| s == "domain refusal: WrongPeer")
            }),
        "{wrong:?}"
    );
    assert_eq!(before, vault.view_state().await?);
    Ok(())
}

fn details(
    endpoint: &str,
    name: &str,
    r: &near_workspaces::result::ExecutionFinalResult,
) -> Result<Value> {
    use std::process::Command;
    assert!(endpoint.starts_with("http://127.0.0.1:") || endpoint.starts_with("http://localhost:"));
    let tx = r.outcome();
    let request = json!({"id":1,"jsonrpc":"2.0","method":"EXPERIMENTAL_tx_status",
      "params":{"tx_hash":tx.transaction_hash.to_string(),"sender_account_id":tx.executor_id.as_str(),"wait_until":"FINAL"}});
    let run = Command::new("/usr/bin/curl")
        .env_clear()
        .args([
            "-q",
            "--silent",
            "--fail",
            "--max-filesize",
            "16777216",
            "--max-time",
            "12",
            "--header",
            "content-type: application/json",
            "--data-binary",
            &request.to_string(),
            "--url",
            endpoint,
        ])
        .output()?;
    assert!(run.status.success());
    let path = PathBuf::from(env::var("WC_NEAR_OUT")?).join(format!("{name}-rpc.json"));
    fs::write(path, &run.stdout)?;
    let doc: Value = serde_json::from_slice(&run.stdout)?;
    assert!(doc["error"].is_null(), "{doc}");
    let observed = &doc["result"];
    assert_eq!(
        observed["transaction"]["hash"],
        tx.transaction_hash.to_string()
    );
    Ok(observed.clone())
}

/// Keep both requests outstanding. Resume B before A and inspect every cut.
#[tokio::test]
async fn interleaved() -> Result<()> {
    use near_workspaces::Contract;
    async fn save(vault: &Contract, step: usize) -> Result<Value> {
        let map = vault.view_state().await?;
        assert_eq!(map.len(), 1);
        let borsh = map.get(b"STATE".as_slice()).expect("missing state");
        let view: Value = vault.view("state").await?.json()?;
        let out = PathBuf::from(env::var("WC_NEAR_OUT")?);
        fs::write(
            out.join(format!("cut-{step}.json")),
            serde_json::to_vec(&json!({"state":STANDARD.encode(borsh),"view":view}))?,
        )?;
        Ok(view)
    }
    async fn held(peer: &Contract, id: u64, amount: &str) -> Result<()> {
        for _ in 0..60 {
            let item: Value = peer
                .view("waiting")
                .args_json(json!({"id":id}))
                .await?
                .json()?;
            if !item.is_null() {
                assert_eq!(item, json!([amount, peer.id()]));
                let state = peer.view_state().await?;
                assert_eq!(state.len(), 1);
                let out = PathBuf::from(env::var("WC_NEAR_OUT")?);
                fs::write(
                    out.join(format!("held-{id}.borsh")),
                    &state[b"STATE".as_slice()],
                )?;
                return Ok(());
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        panic!("request {id} failed to yield")
    }
    let inputs = PathBuf::from(env::var("WC_NEAR_WASM")?);
    let out = PathBuf::from(env::var("WC_NEAR_OUT")?);
    assert_eq!(sha(&fs::read(env::var("NEAR_SANDBOX_BIN_PATH")?)?), HOST);
    let vault_wasm = fs::read(inputs.join("vault.wasm"))?;
    let worker_wasm = fs::read(inputs.join("worker.wasm"))?;
    let worker = near_workspaces::sandbox().await?;
    let owner = worker.dev_create_account().await?;
    let vault = worker.dev_deploy(&vault_wasm).await?;
    let p = worker.dev_deploy(&worker_wasm).await?;
    let q = worker.dev_deploy(&worker_wasm).await?;
    assert_eq!(vault.view_code().await?, vault_wasm);
    for (peer, fixture) in [(&p, "held-malformed"), (&q, "held-success")] {
        assert_eq!(peer.view_code().await?, worker_wasm);
        peer.call("new")
            .args_json(json!({"vault":vault.id(),"owner":owner.id(),"version":1,"fixture":fixture}))
            .transact()
            .await?
            .into_result()?;
    }
    vault
        .call("new")
        .args_json(json!({"free":"10","max_amount":"10","authorized_sender":owner.id()}))
        .transact()
        .await?
        .into_result()?;
    fs::write(
        out.join("interleaved-actors.json"),
        serde_json::to_vec(&json!({
            "sandbox":HOST,"vault":vault.id(),"owner":owner.id(),"P":p.id(),"Q":q.id(),
            "vaultSha256":sha(&vault_wasm),"workerSha256":sha(&worker_wasm)
        }))?,
    )?;
    assert_eq!(save(&vault, 0).await?["free"], "10");
    let reserve = |peer: &Contract, id: u64, amount: &str| {
        owner
            .call(vault.id(), "reserve")
            .args_json(json!({"id":id,"amount":amount,"peer":peer.id(),"beneficiary":peer.id()}))
            .gas(CALL_GAS)
    };
    let a = reserve(&p, 1, "4").transact_async().await?;
    held(&p, 1, "4").await?;
    assert_eq!(save(&vault, 1).await?["free"], "6");
    let b = reserve(&q, 2, "3").transact_async().await?;
    held(&q, 2, "3").await?;
    let both = save(&vault, 2).await?;
    assert_eq!(both["free"], "3");
    assert_eq!(both["pending"].as_array().unwrap().len(), 2);
    let release_b = owner
        .call(q.id(), "release")
        .args_json(json!({"id":2}))
        .gas(CALL_GAS)
        .transact()
        .await?;
    details(&worker.rpc_addr(), "release-b", &release_b)?;
    release_b.into_result()?;
    let b = b.await?;
    details(&worker.rpc_addr(), "reserve-b", &b)?;
    assert!(b.receipt_failures().is_empty(), "{b:?}");
    let settled = save(&vault, 3).await?;
    assert_eq!(settled["completed"], json!([[q.id(), "3"]]));
    let release_a = owner
        .call(p.id(), "release")
        .args_json(json!({"id":1}))
        .gas(CALL_GAS)
        .transact()
        .await?;
    details(&worker.rpc_addr(), "release-a", &release_a)?;
    release_a.into_result()?;
    let a = a.await?;
    details(&worker.rpc_addr(), "reserve-a", &a)?;
    assert!(
        a.receipt_failures()
            .iter()
            .any(|r| &r.executor_id == vault.id()
                && r.logs.iter().any(|log| log == "peer result malformed")),
        "{a:?}"
    );
    assert_eq!(save(&vault, 4).await?, settled);
    for step in [5, 6] {
        let resolution = owner
            .call(p.id(), "confirm_refusal")
            .args_json(json!({"id":1}))
            .gas(CALL_GAS)
            .transact()
            .await?;
        details(&worker.rpc_addr(), &format!("recovery-{step}"), &resolution)?;
        resolution.into_result()?;
        let end = save(&vault, step).await?;
        assert_eq!(end["free"], "7");
        assert_eq!(end["consumed"], json!([2, 1]));
        assert_eq!(end["consumed_peers"], json!([q.id(), p.id()]));
        assert_eq!(end["completed"], json!([[q.id(), "3"]]));
        assert_eq!(end["pending"], json!([]));
    }
    Ok(())
}
