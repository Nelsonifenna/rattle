//! Offline validation of captured NEAR RPC evidence. This module never contacts a node.
use crate::{Result, incomplete, invalid};
use clap::Subcommand;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Subcommand)]
pub enum NearCommand {
    /// Validate saved view_account/view_code receipts and resolve code per execution.
    Resolve(ResolveArgs),
}

#[derive(Clone, Debug, clap::Args)]
pub struct ResolveArgs {
    /// JSON file containing chain, block, account and code RPC evidence.
    #[arg(long)]
    pub evidence: PathBuf,
}

pub fn run(command: NearCommand) -> Result<Value> {
    match command {
        NearCommand::Resolve(args) => resolve(&args.evidence),
    }
}

fn resolve(path: &Path) -> Result<Value> {
    let doc = crate::wire::read(path)?;
    let chain = string(&doc, "chainId")?;
    let genesis = string(&doc, "genesisHash")?;
    if chain.is_empty() || genesis.is_empty() {
        return Err(incomplete("chain identity is incomplete"));
    }
    let executions = doc
        .get("executions")
        .and_then(Value::as_array)
        .ok_or_else(|| incomplete("executions must be an array"))?;
    if executions.is_empty() {
        return Err(incomplete("no receipt executions supplied"));
    }
    let mut resolved = Vec::new();
    for (i, e) in executions.iter().enumerate() {
        let block = string(e, "blockHash")
            .map_err(|_| incomplete(format!("execution {i}: missing blockHash")))?;
        let account = string(e, "accountId")
            .map_err(|_| incomplete(format!("execution {i}: missing accountId")))?;
        let reference = e
            .get("account")
            .ok_or_else(|| incomplete(format!("execution {i}: missing account evidence")))?;
        let view_block = string(reference, "blockHash")
            .map_err(|_| incomplete(format!("execution {i}: account block missing")))?;
        if view_block != block {
            return Err(invalid(format!(
                "execution {i}: account snapshot block mismatch"
            )));
        }
        let code = e
            .get("code")
            .ok_or_else(|| incomplete(format!("execution {i}: missing code resolution")))?;
        let kind = string(code, "kind")?;
        if kind == "none" {
            if reference
                .get("codeHash")
                .and_then(Value::as_str)
                .is_some_and(|h| !h.is_empty())
                || reference.get("globalContractHash").is_some()
                || reference.get("globalContractAccountId").is_some()
            {
                return Err(invalid(format!(
                    "execution {i}: no-code claim conflicts with account reference"
                )));
            }
            resolved.push(json!({"index":i,"accountId":account,"blockHash":block,"resolution":"no-code","execution":"not-admitted"}));
            continue;
        }
        if !matches!(kind, "local" | "global-hash" | "global-account") {
            return Err(invalid(format!(
                "execution {i}: unsupported code kind {kind}"
            )));
        }
        let code_block = string(code, "blockHash")
            .map_err(|_| incomplete(format!("execution {i}: code block missing")))?;
        if code_block != block {
            return Err(invalid(format!(
                "execution {i}: code resolved at a different block"
            )));
        }
        let encoded = string(code, "codeBase64")?;
        let bytes = decode64(encoded)
            .ok_or_else(|| incomplete(format!("execution {i}: malformed codeBase64")))?;
        let hash = base58(&Sha256::digest(&bytes));
        if string(code, "hash")? != hash {
            return Err(invalid(format!(
                "execution {i}: view_code hash does not match bytes"
            )));
        }
        let expected = match kind {
            "local" => string(reference, "codeHash")?,
            "global-hash" => string(reference, "globalContractHash")?,
            _ => string(reference, "globalContractAccountId")?,
        };
        if kind != "global-account" && expected != hash {
            return Err(invalid(format!(
                "execution {i}: code hash conflicts with account reference"
            )));
        }
        if kind == "global-account" && string(code, "publisherAccountId")? != expected {
            return Err(invalid(format!(
                "execution {i}: global publisher account mismatch"
            )));
        }
        if kind != "local" {
            let global = e
                .get("global")
                .ok_or_else(|| incomplete(format!("execution {i}: global code query missing")))?;
            if string(global, "blockHash")? != block
                || string(global, "reference")? != expected
                || string(global, "hash")? != hash
                || string(global, "codeBase64")? != encoded
            {
                return Err(incomplete(format!(
                    "execution {i}: global code observations disagree"
                )));
            }
        }
        if let Some(shard_hashes) = code.get("shardHashes").and_then(Value::as_array)
            && (shard_hashes.is_empty()
                || shard_hashes
                    .iter()
                    .any(|v| v.as_str() != Some(hash.as_str())))
        {
            return Err(incomplete(format!(
                "execution {i}: shard code observations disagree or are absent"
            )));
        }
        resolved.push(json!({"index":i,"accountId":account,"blockHash":block,"resolution":kind,"codeHash":hash,"wasmBytes":bytes.len()}));
    }
    let state = validate_state_pages(&doc)?;
    let graph = validate_graph(&doc)?;
    Ok(
        json!({"schema":"wc/near-resolution/1","operation":"near-resolve","trust":"provider","chainId":chain,"genesisHash":genesis,"resolved":resolved,"statePages":state,"receiptGraph":graph,"finality":"not-verified","limitations":["RPC signatures and state proofs are not verified","missing receipts cannot be ruled out","global-account publisher code must be resolved at each execution"]}),
    )
}

fn validate_state_pages(doc: &Value) -> Result<Value> {
    let Some(pages) = doc.get("statePages") else {
        return Ok(json!({"status":"not-supplied"}));
    };
    let pages = pages
        .as_array()
        .ok_or_else(|| incomplete("statePages must be an array"))?;
    if pages.is_empty() {
        return Err(incomplete("statePages is empty"));
    }
    let block = string(&pages[0], "blockHash")?;
    let mut keys = std::collections::BTreeSet::new();
    let mut complete = false;
    for (i, page) in pages.iter().enumerate() {
        if string(page, "blockHash")? != block {
            return Err(invalid("state pages mix block hashes"));
        }
        let rows = page
            .get("entries")
            .and_then(Value::as_array)
            .ok_or_else(|| incomplete(format!("state page {i} missing entries")))?;
        for row in rows {
            let key = string(row, "keyBase64")?;
            if !keys.insert(key.to_owned()) {
                return Err(invalid("duplicate state key across pages"));
            }
        }
        if page.get("complete").and_then(Value::as_bool) == Some(true) {
            if i + 1 != pages.len() {
                return Err(invalid("pages continue after complete marker"));
            }
            complete = true;
        }
        if i > 0 {
            let expected = pages[i - 1]
                .get("nextAfterKeyBase64")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    incomplete(format!("state page {} lacks continuation cursor", i - 1))
                })?;
            if string(page, "afterKeyBase64")? != expected {
                return Err(invalid(format!(
                    "state page {i} cursor does not continue previous page"
                )));
            }
            if rows.is_empty()
                && pages[i - 1]
                    .get("nextAfterKeyBase64")
                    .and_then(Value::as_str)
                    == page.get("afterKeyBase64").and_then(Value::as_str)
            {
                return Err(invalid("state pagination made no progress"));
            }
        }
    }
    if !complete {
        return Err(incomplete(
            "state pagination has no explicit completion marker",
        ));
    }
    Ok(json!({"status":"complete-prefix-scan","blockHash":block,"keys":keys.len()}))
}

fn validate_graph(doc: &Value) -> Result<Value> {
    let Some(g) = doc.get("receiptGraph") else {
        return Ok(json!({"status":"not-supplied","refundEvidence":"unknown"}));
    };
    let receipts = g
        .get("receipts")
        .and_then(Value::as_array)
        .ok_or_else(|| incomplete("receiptGraph.receipts missing"))?;
    let mut ids = std::collections::BTreeSet::new();
    for r in receipts {
        ids.insert(string(r, "id")?.to_owned());
    }
    for r in receipts {
        let id = string(r, "id")?;
        if let Some(children) = r.get("children").and_then(Value::as_array) {
            for child in children {
                let child = child
                    .as_str()
                    .ok_or_else(|| incomplete("receipt child id must be string"))?;
                if !ids.contains(child) {
                    return Err(incomplete(format!(
                        "receipt {id} has missing descendant {child}"
                    )));
                }
            }
        }
    }
    if g.get("complete").and_then(Value::as_bool) != Some(true) {
        return Err(incomplete("receipt graph is not declared complete"));
    }
    let refunds = g
        .get("refunds")
        .and_then(Value::as_array)
        .ok_or_else(|| incomplete("refund evidence absent"))?;
    for r in receipts {
        if r.get("requiresRefund").and_then(Value::as_bool) == Some(true) {
            let id = string(r, "id")?;
            if !refunds
                .iter()
                .any(|f| f.get("receiptId").and_then(Value::as_str) == Some(id))
            {
                return Err(incomplete(format!(
                    "receipt {id} requires refund evidence, none supplied"
                )));
            }
        }
    }
    Ok(
        json!({"status":"captured-graph-complete","receipts":receipts.len(),"refundRecords":refunds.len(),"refundSettlement":"captured-only"}),
    )
}

fn string<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| incomplete(format!("missing string field {key}")))
}

fn decode64(s: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s).ok()
}

fn base58(bytes: &[u8]) -> String {
    bs58::encode(bytes).into_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn known_base58_sha256() {
        assert_eq!(
            base58(&Sha256::digest(b"")),
            "GKot5hBsd81kMupNCXHaqbhv3huEbxAFMLnpcX2hniwn"
        );
    }
    #[test]
    fn base64_bytes() {
        assert_eq!(decode64("YWJj"), Some(b"abc".to_vec()));
        assert_eq!(decode64("YQ==trailing"), None);
    }
    #[test]
    fn state_pages_reject_cross_block_and_missing_tail() {
        let x = json!([{"blockHash":"a","entries":[],"nextAfterKeyBase64":"YQ=="},{"blockHash":"b","afterKeyBase64":"YQ==","entries":[],"complete":true}]);
        assert!(validate_state_pages(&json!({"statePages":x})).is_err());
        let y = json!([{"blockHash":"a","entries":[],"nextAfterKeyBase64":"YQ=="}]);
        assert!(validate_state_pages(&json!({"statePages":y})).is_err());
    }
    #[test]
    fn graph_requires_descendants_and_refunds() {
        let missing = json!({"receiptGraph":{"complete":true,"receipts":[{"id":"r","children":["c"],"requiresRefund":true}],"refunds":[]}});
        assert!(validate_graph(&missing).is_err());
        let absent_refund = json!({"receiptGraph":{"complete":true,"receipts":[{"id":"r","children":[],"requiresRefund":true}],"refunds":[]}});
        assert!(validate_graph(&absent_refund).is_err());
    }
}
