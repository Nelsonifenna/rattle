//! Explicit fixture lane. Each case deploys the exact module to a local sandbox.
mod support;
use near_workspaces::{types::NearToken, Contract};
use serde_json::{json, Value};
use std::{env, fs, path::PathBuf};
use support::*;

fn module(name: &str) -> Result<Vec<u8>> {
    assert_eq!(sha(&fs::read(env::var("NEAR_SANDBOX_BIN_PATH")?)?), HOST);
    Ok(fs::read(
        PathBuf::from(env::var("WC_NEAR_WASM")?).join(format!("{name}.wasm")),
    )?)
}
fn save(name: &str, data: Value) -> Result<()> {
    let out = PathBuf::from(env::var("WC_NEAR_OUT")?);
    fs::write(
        out.join(format!("{name}.json")),
        serde_json::to_vec_pretty(&data)?,
    )?;
    Ok(())
}
#[tokio::test]
async fn codecs() -> Result<()> {
    let wasm = module("near-codecs")?;
    let worker = near_workspaces::sandbox().await?;
    let contract = worker.dev_deploy(&wasm).await?;
    assert_eq!(contract.view_code().await?, wasm);
    contract.call("new").transact().await?.into_result()?;
    for amount in [0, 1, u64::MAX as u128 + 1, u128::MAX] {
        let bytes = amount.to_le_bytes().to_vec();
        let reply = contract.view("echo_borsh").args(bytes.clone()).await?;
        assert_eq!(reply.result, bytes);
        let value: String = contract
            .view("echo_json")
            .args_json(json!({"amount":amount.to_string()}))
            .await?
            .json()?;
        assert_eq!(value, amount.to_string());
    }
    let before = contract.view_state().await?;
    let overflow = "340282366920938463463374607431768211456";
    let rejected = contract
        .call("write_snapshot")
        .args_json(json!({"amount":overflow,"label":"x"}))
        .transact()
        .await?;
    record("codec-overflow", &rejected)?;
    assert!(rejected.is_failure());
    assert_eq!(before, contract.view_state().await?);
    let result = contract
        .call("write_snapshot")
        .args_json(json!({"amount":u128::MAX.to_string(),"label":"persisted"}))
        .transact()
        .await?;
    record("codec-write", &result)?;
    result.into_result()?;
    let raw = contract.view_state().await?;
    let state: Vec<u8> = contract.view("view_state").await?.json()?;
    let mut expected = u128::MAX.to_le_bytes().to_vec();
    expected.extend_from_slice(&9u32.to_le_bytes());
    expected.extend_from_slice(b"persisted");
    assert_eq!(state, expected);
    assert_eq!(raw.len(), 2);
    assert_eq!(raw[b"WC-CODEC".as_slice()], [1, 0, 0, 0, 0]);
    assert_eq!(raw[&[0u8][..]], expected);
    save(
        "codec-state",
        json!({"state":raw[b"WC-CODEC".as_slice()],"snapshot":raw[&[0u8][..]],"wasmSha256":sha(&wasm)}),
    )
}

#[tokio::test]
async fn ft_resolver() -> Result<()> {
    let wasm = module("ft")?;
    let worker = near_workspaces::sandbox().await?;
    let sender = worker.dev_create_account().await?;
    let sink = worker.dev_create_account().await?;
    for case in [
        "registered",
        "unregister",
        "fail-resolver",
        "fail-receiver",
        "malformed",
        "oversize",
    ] {
        let token = worker.dev_deploy(&wasm).await?;
        assert_eq!(token.view_code().await?, wasm);
        token
            .call("new")
            .args_json(json!({"sender":sender.id(),"sink":sink.id()}))
            .transact()
            .await?
            .into_result()?;
        let result = sender
            .call(token.id(), "ft_transfer_call")
            .args_json(json!({"receiver_id":token.id(),"amount":"10","msg":case}))
            .deposit(NearToken::from_yoctonear(1))
            .max_gas()
            .transact()
            .await?;
        record(&format!("ft-{case}"), &result)?;
        let state: Value = token
            .view("balances")
            .args_json(json!({"sender":sender.id()}))
            .await?
            .json()?;
        let registered = case != "unregister";
        let failed = case == "fail-resolver";
        let receiver_failed = case == "fail-receiver";
        let expected = if receiver_failed { "10" } else { "3" };
        let logs = result.logs();
        assert!(
            logs.contains(&format!("resolve {expected} {registered}").as_str()),
            "{case} {result:#?}"
        );
        assert_eq!(result.is_failure(), failed);
        assert_eq!(
            result.receipt_failures().len(),
            usize::from(failed || receiver_failed)
        );
        let refund = logs
            .iter()
            .filter_map(|s| s.strip_prefix("EVENT_JSON:"))
            .map(serde_json::from_str::<Value>)
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let refunds: Vec<_> = refund
            .iter()
            .filter(|v| v["data"][0]["memo"] == "refund")
            .collect();
        if failed {
            assert!(refunds.is_empty())
        } else {
            assert_eq!(refunds.len(), 1);
            let event = refunds[0];
            assert_eq!(
                event["event"],
                if registered { "ft_transfer" } else { "ft_burn" }
            );
            assert_eq!(event["data"][0]["amount"], expected);
            if registered {
                assert_eq!(event["data"][0]["new_owner_id"], sender.id().as_str());
                assert_eq!(event["data"][0]["old_owner_id"], token.id().as_str());
            } else {
                assert_eq!(event["data"][0]["owner_id"], token.id().as_str())
            }
            let used: String = result.json()?;
            assert_eq!(
                used,
                if !registered {
                    "10"
                } else if receiver_failed {
                    "0"
                } else {
                    "7"
                }
            );
        }
        assert_eq!(
            state,
            json!({"registered":registered,"supply":if registered{"10"}else{"7"},
             "sender":if registered&&!failed{expected}else{"0"},"receiver":if failed{"3"}else{"0"},"sink":if receiver_failed{"0"}else{"7"}})
        );
        save(
            &format!("ft-{case}-balances"),
            json!({"state":state,"wasmSha256":sha(&wasm)}),
        )?;
    }
    Ok(())
}

async fn status(c: &Contract) -> Result<Value> {
    Ok(c.view("status").await?.json()?)
}

#[tokio::test]
async fn yield_resume() -> Result<()> {
    let wasm = module("yield")?;
    let worker = near_workspaces::sandbox().await?;
    for outcome in ["approved", "timeout"] {
        let c = worker.dev_deploy(&wasm).await?;
        assert_eq!(c.view_code().await?, wasm);
        c.call("new").transact().await?.into_result()?;
        let begin = c.call("begin").max_gas().transact_async().await?;
        let mut pending = status(&c).await?;
        for _ in 0..50 {
            if pending["created"] != 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            pending = status(&c).await?;
        }
        assert_ne!(pending["created"], 0);
        assert!(pending["terminal"].is_null());
        assert_ne!(pending["token"], json!(vec![0u8; 32]));
        if outcome == "approved" {
            let reply = c.call("resume").max_gas().transact().await?;
            record("yield-approved-resume", &reply)?;
            assert!(reply.json::<bool>()?);
        } else {
            worker.fast_forward(201).await?
        }
        let result = begin.await?;
        record(&format!("yield-{outcome}"), &result)?;
        result.into_result()?;
        let end = status(&c).await?;
        assert_eq!(end["terminal"], outcome);
        assert_eq!(end["token"], pending["token"]);
        let blocks = end["completed"].as_u64().unwrap() - pending["created"].as_u64().unwrap();
        assert_eq!(blocks >= 200, outcome == "timeout");
        let late = c.call("resume").max_gas().transact().await?;
        record(&format!("yield-{outcome}-late"), &late)?;
        assert!(!late.json::<bool>()?);
        assert_eq!(status(&c).await?, end);
        save(
            &format!("yield-{outcome}-state"),
            json!({"before":pending,"after":end,"wasmSha256":sha(&wasm)}),
        )?;
    }
    Ok(())
}
