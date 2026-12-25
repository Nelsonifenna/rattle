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
    let prefixes = [1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 0, 2];
    assert_eq!(raw[b"WC-CODEC".as_slice()], prefixes);
    assert_eq!(raw[&[0u8][..]], expected);

    let write = contract.call("write_collections").transact().await?;
    record("codec-collections", &write)?;
    write.into_result()?;
    let mut keys = raw.clone();
    keys.insert(vec![1, 1], vec![11]);
    keys.insert(vec![2, 1], vec![22]);
    assert_eq!(contract.view_state().await?, keys);

    let dropped = contract.call("write_dropped_collection").transact().await?;
    record("codec-drop", &dropped)?;
    dropped.into_result()?;
    keys.insert(vec![3, 7], vec![77]);
    assert_eq!(contract.view_state().await?, keys);
    let values: Value = contract.view("collection_values").await?.json()?;
    assert_eq!(values, json!([11, 22, 77]));

    // The guest detects the alias. The sandbox must roll back even the flushed write.
    let collision = contract.call("collision_probe").transact().await?;
    record("codec-collision", &collision)?;
    assert!(collision.is_failure());
    assert!(format!("{collision:?}").contains("storage prefix collision"));
    assert_eq!(contract.view_state().await?, keys);

    let removed = contract.call("delete_left").transact().await?;
    record("codec-delete", &removed)?;
    assert_eq!(removed.json::<u8>()?, 11);
    keys.remove(&vec![1, 1]);
    assert_eq!(contract.view_state().await?, keys);
    let values: Value = contract.view("collection_values").await?.json()?;
    assert_eq!(values, json!([null, 22, 77]));
    save(
        "codec-state",
        json!({"state":prefixes,"snapshot":expected,
       "removed":[1,1],"right":[2,1],"dropped":[3,7],"collision":[1,9],"wasmSha256":sha(&wasm)}),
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
            .gas(CALL_GAS)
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
        let begin = c.call("begin").gas(CALL_GAS).transact_async().await?;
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
            let reply = c.call("resume").gas(CALL_GAS).transact().await?;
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
        let late = c.call("resume").gas(CALL_GAS).transact().await?;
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

#[tokio::test]
async fn global_accounts() -> Result<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use sha2::{Digest, Sha256};
    use std::process::Command;
    let wasm = module("global")?;
    let worker = near_workspaces::sandbox().await?;
    let endpoint = worker.rpc_addr().trim_end_matches('/').to_owned();
    assert!(endpoint.starts_with("http://127.0.0.1:") || endpoint.starts_with("http://localhost:"));
    let raw = Command::new("/usr/bin/curl")
        .env_clear()
        .args([
            "-q",
            "--fail",
            "--silent",
            "--max-time",
            "5",
            &format!("{endpoint}/status"),
        ])
        .output()?;
    assert!(raw.status.success(), "status RPC {endpoint} {}", raw.status);
    let network: Value = serde_json::from_slice(&raw.stdout)?;
    let chain = network["chain_id"].as_str().unwrap();
    let driver = env::var("WC_DRIVER")?;
    let capture = |name: &str,
                   account: &str,
                   kind: &str,
                   bytes: Option<&[u8]>,
                   block: &str|
     -> Result<Value> {
        let dir = PathBuf::from(env::var("WC_NEAR_OUT")?).join(name);
        let run = Command::new(&driver)
            .args([
                "capture",
                "--target",
                "near-wasm-v1",
                "--endpoint",
                &endpoint,
                "--network",
                chain,
                "--account",
                account,
                "--block",
                block,
                "--out",
            ])
            .arg(&dir)
            .output()?;
        assert!(
            !run.stdout.is_empty(),
            "{}",
            String::from_utf8_lossy(&run.stderr)
        );
        let result: Value = serde_json::from_slice(&run.stdout)?;
        assert!(run.status.success(), "{name} {result}");
        assert_eq!(result["snapshot"]["reference"], kind);
        assert_eq!(result["snapshot"]["shard"], 0);
        assert_eq!(result["snapshot"]["protocol"], 86);
        if kind.starts_with("global") {
            assert_eq!(result["snapshot"]["state"]["pages"], 2);
            assert_eq!(result["snapshot"]["state"]["keys"], 517);
            assert_eq!(result["snapshot"]["block"], block);
        }
        if let Some(data) = bytes {
            assert!(fs::read(dir.join("code.wasm"))? == data)
        } else {
            assert!(!dir.join("code.wasm").exists())
        }
        save(&format!("{name}-result"), result.clone())?;
        Ok(result)
    };
    let publisher = worker.dev_deploy(&wasm).await?;
    let by_hash = worker.dev_deploy(&wasm).await?;
    let by_id = worker.dev_deploy(&wasm).await?;
    let empty = worker.dev_create_account().await?;
    worker.fast_forward(5).await?;
    capture(
        "publisher",
        publisher.id().as_str(),
        "local",
        Some(&wasm),
        "final",
    )?;
    capture("empty", empty.id().as_str(), "none", None, "final")?;
    let code = module("yield")?;
    for by_account in [false, true] {
        let r = publisher
            .call("publish")
            .args_json(json!({"module":STANDARD.encode(&code),"by_id":by_account}))
            .gas(CALL_GAS)
            .transact()
            .await?;
        record(&format!("publish-{by_account}"), &r)?;
        r.into_result()?;
        worker.fast_forward(5).await?;
        let digest = (!by_account).then(|| Sha256::digest(&code).to_vec());
        let target = if by_account { &by_id } else { &by_hash };
        let label = if by_account {
            "global-account"
        } else {
            "global-hash"
        };
        let r = target
            .call("select")
            .args_json(json!({"publisher":publisher.id(),"digest":digest,"label":label}))
            .gas(CALL_GAS)
            .transact()
            .await?;
        record(&format!("select-{label}"), &r)?;
        r.into_result()?;
        worker.fast_forward(5).await?;
        assert_eq!(
            target.view_state().await?[b"owner".as_slice()],
            label.as_bytes()
        );
        let block = probe(target, label, 1).await?;
        capture(label, target.id().as_str(), label, Some(&code), &block)?;
    }
    let next = module("near-codecs")?;
    let r = publisher
        .call("publish")
        .args_json(json!({"module":STANDARD.encode(&next),"by_id":true}))
        .gas(CALL_GAS)
        .transact()
        .await?;
    record("republish", &r)?;
    r.into_result()?;
    worker.fast_forward(5).await?;
    capture(
        "switched",
        by_id.id().as_str(),
        "global-account",
        Some(&next),
        &probe(&by_id, "switched", 2).await?,
    )?;
    capture(
        "immutable",
        by_hash.id().as_str(),
        "global-hash",
        Some(&code),
        &probe(&by_hash, "immutable", 1).await?,
    )?;
    assert_eq!(publisher.view_code().await?, wasm);
    assert_eq!(
        by_id.view_state().await?[b"owner".as_slice()],
        b"global-account"
    );
    Ok(())
}

async fn probe(target: &Contract, name: &str, expected: u8) -> Result<String> {
    let outcome = target.call("revision").gas(CALL_GAS).transact().await?;
    record(&format!("revision-{name}"), &outcome)?;
    let first = &outcome.receipt_outcomes()[0];
    assert_eq!(&first.executor_id, target.id());
    assert!(first.is_success());
    let block = first.block_hash.to_string();
    assert_eq!(outcome.json::<u8>()?, expected);
    Ok(block)
}

#[tokio::test]
async fn flow_join() -> Result<()> {
    let wasm = module("flow")?;
    let worker = near_workspaces::sandbox().await?;
    for (slow, detached, starve) in [
        (1, false, false),
        (2, false, false),
        (1, true, false),
        (2, true, false),
        (1, false, true),
    ] {
        let c = worker.dev_deploy(&wasm).await?;
        assert_eq!(c.view_code().await?, wasm);
        let case = format!("join-{slow}-{detached}-{starve}");
        let result = c
            .call("start")
            .args_json(json!({"slow":slow,"detached":detached,"starve":starve}))
            .gas(CALL_GAS)
            .transact()
            .await?;
        record(&case, &result)?;
        let state = c.view_state().await?;
        let arrival = state[b"arrival".as_slice()].clone();
        assert_eq!(arrival, [3 - slow, slow]);
        assert_eq!(result.receipt_failures().len(), usize::from(starve));
        let logs = result.logs();
        for leaf in ["leaf 1", "leaf 2"] {
            assert_eq!(logs.iter().filter(|l| **l == leaf).count(), 1)
        }
        save(
            &format!("{case}-state"),
            json!({"arrival":arrival,"joined":state.get(b"joined".as_slice()),"pending":state.get(b"pending".as_slice()),"wasmSha256":sha(&wasm)}),
        )?;
        if starve {
            assert!(result.is_failure());
            let cause = format!("{:?}", result.receipt_failures()[0].clone().into_result());
            assert!(
                cause.contains("GasExceeded") || cause.contains("Exceeded the prepaid gas"),
                "{cause}"
            );
            assert_eq!(state[b"pending".as_slice()], b"1");
            assert!(!state.contains_key(b"joined".as_slice()));
            assert!(!logs.contains(&"joined"));
        } else {
            assert_eq!(state[b"joined".as_slice()], [1, 2]);
            assert!(!state.contains_key(b"pending".as_slice()));
            assert_eq!(logs.iter().filter(|l| **l == "joined").count(), 1);
            let returned: Vec<u8> = result.json()?;
            assert_eq!(returned, if detached { vec![9] } else { vec![1, 2] });
        }
    }
    Ok(())
}

#[tokio::test]
async fn flow_upgrade_and_storage() -> Result<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let old = module("flow")?;
    let new = module("flow-v2")?;
    assert_ne!(sha(&old), sha(&new));
    let worker = near_workspaces::sandbox().await?;
    let vault = worker.dev_deploy(&old).await?;
    assert_eq!(vault.view_code().await?, old);
    let r = vault
        .call("send")
        .args_json(json!({"replacement":STANDARD.encode(&new)}))
        .gas(CALL_GAS)
        .transact()
        .await?;
    record("upgrade-callback", &r)?;
    assert_eq!(r.json::<u8>()?, 2);
    assert_eq!(vault.view_code().await?, new);
    let state = vault.view_state().await?;
    assert!(!state.contains_key(b"pending".as_slice()));
    assert_eq!(state[b"arrival".as_slice()], [1]);
    assert_eq!(state[b"settled".as_slice()], b"version-2");
    let small = worker
        .root_account()?
        .create_subaccount("small")
        .initial_balance(NearToken::from_near(3))
        .transact()
        .await?
        .into_result()?;
    let limited = small.deploy(&old).await?.into_result()?;
    let before = limited.view_state().await?;
    let usage_before = limited.view_account().await?.storage_usage;
    let failed = limited.call("overdraw").gas(CALL_GAS).transact().await?;
    record("stake-shortfall", &failed)?;
    assert!(failed.is_failure(), "{failed:?}");
    let failures = failed.receipt_failures();
    assert_eq!(failures.len(), 1);
    assert_eq!(&failures[0].executor_id, limited.id());
    let reason = format!("{:?}", failures[0].clone().into_result());
    assert!(reason.contains("LackBalanceForState"), "{reason}");
    assert_eq!(failures[0].logs, ["wrote both values"]);
    let after = limited.view_state().await?;
    let usage_after = limited.view_account().await?.storage_usage;
    assert_eq!(after, before);
    assert_eq!(usage_after, usage_before);
    save(
        "upgrade-state",
        json!({
            "before":sha(&old), "after":sha(&new),
            "arrival":state[b"arrival".as_slice()], "settled":state[b"settled".as_slice()],
            "prepaidGas":CALL_GAS.as_gas().to_string(),
            "storageUsageBefore":usage_before, "storageUsageAfter":usage_after,
            "rollback":before == after && usage_before == usage_after
        }),
    )
}
