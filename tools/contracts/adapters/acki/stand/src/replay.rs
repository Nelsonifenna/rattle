//! Resolve the same captured bytes twice. No contract code or chain state is loaded.
use super::{PROFILE, route};
use anyhow::{Context, Result, anyhow, bail, ensure};
use avm_config::{AvmExecutionConfig, network_execution_config};
use avm_message_codec::{MessageView, extra_currency_at, message_hash, parse_message_view};
use avm_types::AccountAddress;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::io::Read;

fn actor(a: AccountAddress) -> String {
    format!("{}:{}", hex::encode(a.dapp_id), hex::encode(a.account_id))
}

fn replay(input: &Value, config: &AvmExecutionConfig) -> Result<Value> {
    let wire = hex::decode(input["wireHex"].as_str().context("missing wire")?)?;
    let hash = hex::encode(Sha256::digest(&wire));
    ensure!(input["wireSha256"] == hash, "different wire digest");
    let parsed = parse_message_view(&wire, config).map_err(|e| anyhow!("message: {e:?}"))?;
    let id = hex::encode(message_hash(&parsed));
    ensure!(input["messageId"] == id, "different message ID");
    let MessageView::Internal(m) = parsed else {
        bail!("expected an internal message")
    };
    let (src, dst) = (m.source_account_address(), m.dst_account_address());
    ensure!(
        src.dapp_id == dst.dapp_id
            && src.account_id != dst.account_id
            && !m.is_deploy()
            && !m.is_vm_credit()
            && m.callback_header().is_none(),
        "expected an ordinary same-DApp request between distinct accounts"
    );
    let local = route::resolve(src, dst, None)?;
    let split = route::resolve(src, dst, Some((src, dst)))?;
    ensure!(local.free && !split.free, "expected a routing change");
    let reserve = m.fuel_fee_shells();
    let amounts = m.extra_currencies();
    let mut value = vec![];
    for i in 0..usize::from(amounts.count) {
        let c = extra_currency_at(amounts, i).context("missing currency")?;
        value.push(json!({"currencyId":c.currency_id,"amount":c.amount.to_string()}));
    }
    Ok(json!({
        "messageId":id, "wireSha256":hash, "source":actor(src), "destination":actor(dst),
        "method":m.method_id().to_string(), "reserveShells":reserve.to_string(), "value":value,
        "handler":m.callback_request().map(|r| r.request.handler_method_id.to_string()),
        "bodyBytes":m.body().len(), "bodySha256":hex::encode(Sha256::digest(m.body())),
        "local":{"view":local.record,"localFree":local.free,
            "fuelBudget":config.limits.max_message_execution_fuel.to_string()},
        "split":{"view":split.record,"localFree":split.free,
            "fuelBudget":route::paid_budget(config, reserve)?.to_string()}
    }))
}

pub(super) fn run() -> Result<()> {
    // The audit command adds its index digest to the bounded history report.
    const LIMIT: u64 = 16 * 1024 * 1024 + 1024;
    let mut bytes = vec![];
    std::io::stdin().take(LIMIT + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= LIMIT, "oversized audit");
    let source: Value = serde_json::from_slice(&bytes)?;
    let routes = &source["findings"]["routes"];
    ensure!(
        source["schema"] == "wc/avm-routes/1"
            && source["operation"] == "audit"
            && source["exit"] == 0
            && source["historicalEligible"] == false
            && source["settlement"] == "unknown"
            && routes["schema"] == "wc/avm-route-inputs/1",
        "expected a successful route input audit"
    );
    let config = network_execution_config(*blake3::hash(PROFILE).as_bytes());
    let cases = routes["cases"].as_array().context("missing inputs")?;
    ensure!(
        !cases.is_empty() && routes["counts"]["replayable"] == cases.len(),
        "incomplete inputs"
    );
    let mut previous = None;
    let mut calls = vec![];
    for input in cases {
        let id = input["messageId"].as_str().context("missing ID")?;
        ensure!(
            previous.is_none_or(|last| last < id),
            "duplicate or unordered input"
        );
        previous = Some(id);
        calls.push(replay(input, &config)?);
    }
    let report = json!({
        "schema":"wc/avm-route-journal/1","runtime":"rattle-avm-stand","canonical":false,
        "indexSha256":source["indexSha256"],"historySha256":source["historySha256"],
        "profileSha256":hex::encode(Sha256::digest(PROFILE)), "assumption":"MessageIsolated",
        "guestExecution":"not-run","settlement":"unknown","calls":calls
    });
    let encoded = serde_json::to_string(&report)?;
    ensure!(
        encoded.len() < 16 * 1024 * 1024,
        "use a smaller block window"
    );
    println!("{encoded}");
    Ok(())
}
