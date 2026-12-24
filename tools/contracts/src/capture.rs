//! Audits saved read-only network exchanges. This module never performs RPC.
use crate::{Problem, Result};
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn fail(detail: impl Into<String>) -> Problem {
    Problem(5, "CAPTURE_INCOMPLETE", detail.into())
}
pub(super) fn forbidden(v: &Value) -> bool {
    match v {
        Value::Object(m) => m.iter().any(|(k, x)| {
            let k = k.to_ascii_lowercase();
            [
                "credential",
                "authorization",
                "auth_header",
                "private_key",
                "wallet_state",
                "secret",
                "access_token",
                "api_token",
                "bearer",
            ]
            .iter()
            .any(|s| k.contains(s))
                || forbidden(x)
        }),
        Value::Array(a) => a.iter().any(forbidden),
        _ => false,
    }
}
fn get<'a>(v: &'a Value, k: &str) -> Result<&'a Value> {
    v.get(k).ok_or_else(|| fail(format!("Missing {k}")))
}
fn text<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    get(v, k)?
        .as_str()
        .ok_or_else(|| fail(format!("{k} must be a string")))
}

/// Validate a saved exchange archive and return its bounded evidence assessment.
/// Shape: `{target,network:{name,genesis,adapter,provider,observedAt}, acquisition:"read-only",
/// exchanges:[{method,request,response,block,trust}], facts:[{name,trust,source}], gaps:[]}`.
pub fn audit(input: &Value) -> Result<Value> {
    if forbidden(input) {
        return Err(fail("Credential or secret field is forbidden"));
    }
    let target = text(input, "target")?;
    let methods: BTreeSet<&str> = match target {
        "near-wasm-v1" => [
            "status",
            "block",
            "chunk",
            "account",
            "code",
            "view_state",
            "view_call",
            "transaction",
            "receipt",
            "protocol_config",
        ]
        .into_iter()
        .collect(),
        "acki-avm-v2" => [
            "inspect",
            "account",
            "code",
            "descriptor",
            "acab",
            "message",
            "receipt",
            "block",
            "events",
            "state",
        ]
        .into_iter()
        .collect(),
        _ => return Err(fail("Unknown capture target")),
    };
    if text(input, "acquisition")? != "read-only" {
        return Err(fail("Capture acquisition must be read-only"));
    }
    let net = get(input, "network")?;
    for k in ["name", "genesis", "adapter", "provider", "observedAt"] {
        text(net, k)?;
    }
    let exchanges = get(input, "exchanges")?
        .as_array()
        .ok_or_else(|| fail("exchanges must be array"))?;
    if exchanges.is_empty() {
        return Err(fail("No saved exchanges"));
    }
    let mut blocks = BTreeSet::new();
    let mut allowed = 0;
    let mut unpinned = false;
    for (i, e) in exchanges.iter().enumerate() {
        let m = text(e, "method")?;
        if !methods.contains(m) {
            return Err(fail(format!("Exchange {i} method is not allowlisted")));
        }
        allowed += 1;
        for k in ["request", "response"] {
            get(e, k)?;
        }
        if let Some(block) = e
            .get("block")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            blocks.insert(block);
        } else {
            unpinned = true;
        }
        if text(e, "trust")? != "provider" || e["finality"] == "verified" {
            return Err(fail(
                "Capture needs independent verification to raise provider trust",
            ));
        }
    }
    let facts = input
        .get("facts")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for f in &facts {
        let trust = text(f, "trust")?;
        text(f, "source")?;
        if trust != "provider" {
            return Err(fail("Unverified fact trust"));
        }
    }
    let gaps = input
        .get("gaps")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if blocks.len() > 1 {
        return Err(fail("Cross-block join is forbidden"));
    }
    let acki = target == "acki-avm-v2";
    // A block label supplied alongside /v2/account does not bind its response.
    let account = acki && exchanges.iter().any(|e| e["method"] == "account");
    let latest = account || unpinned || blocks.is_empty();
    let mut diagnostics = Vec::new();
    if latest {
        diagnostics.push("NO_COMMON_FINALIZED_SNAPSHOT")
    }
    if !gaps.is_empty() {
        diagnostics.push("EVIDENCE_GAP")
    }
    if acki && exchanges.iter().any(|e| e["method"] == "events") {
        diagnostics.push("EVENTS_DO_NOT_BIND_ACCOUNT_STATE");
    }
    if acki
        && exchanges.iter().any(|e| {
            e["method"] == "message"
                && matches!(
                    e["response"]["status"].as_str(),
                    Some("queued" | "consumed")
                )
        })
    {
        diagnostics.push("DELIVERY_FINALITY_UNKNOWN");
    }
    if input["claim"]
        .as_str()
        .is_some_and(|c| matches!(c, "deployed" | "historical" | "finalized"))
    {
        return Err(fail(
            "Provider observations cannot establish the requested anchor",
        ));
    }
    let mut report = json!({"schema":"wc/capture-audit/1","target":target,"network":net,
        "exchanges":allowed,"anchor":if latest{"latest-only"}else{"block-pinned"},
        "historicalEligible":false,"commonFinalizedSnapshot":false,"settlement":"unknown",
        "trust":"provider","gaps":gaps,"diagnostics":diagnostics});
    let nested: Vec<_> = exchanges
        .iter()
        .filter(|e| e["response"]["op"] == "RUNWASM")
        .collect();
    let route = input
        .get("route")
        .map(|_| text(input, "route"))
        .transpose()?;
    if !nested.is_empty() && route != Some("tvm-runwasm") {
        return Err(fail("RUNWASM requires a separate tvm-runwasm observation"));
    }
    match route {
        None => {}
        Some("tvm-bridge") if acki => {
            let legs = input["observed_legs"]
                .as_array()
                .ok_or_else(|| fail("Missing bridge legs"))?;
            if legs.len() != 2
                || !legs.iter().any(|l| l == "avm")
                || !legs.iter().any(|l| l == "tvm")
            {
                return Err(Problem(
                    5,
                    "CROSS_VM_GAP",
                    "TVM bridge has an unobserved leg".into(),
                ));
            }
            return Err(Problem(
                5,
                "CROSS_VM_GAP",
                "Correlate the transfer, fees, scales and final credit across both VMs".into(),
            ));
        }
        Some("tvm-runwasm") if acki => {
            let [exchange] = nested.as_slice() else {
                return Err(fail("Require one RUNWASM component observation"));
            };
            let component = &exchange["response"]["component"];
            let bytes = hex::decode(text(component, "wasm")?)
                .map_err(|_| fail("Malformed component bytes"))?;
            if !wasmparser::Parser::is_component(&bytes) {
                return Err(fail("RUNWASM needs a component with its own interface"));
            }
            wasmparser::Validator::new()
                .validate_all(&bytes)
                .map_err(|_| fail("Invalid component"))?;
            report["route"] = json!("tvm-runwasm");
            report["component"] = json!({"sha256":crate::digest(&bytes),"size":bytes.len(),"parent":"acki-tvm",
                "scope":"inventory-only","wit":"unverified","instructionSemantics":"unverified",
                "arguments":component.get("arguments").is_some_and(|v|!v.is_null()),
                "result":component.get("result").is_some_and(|v|!v.is_null())});
            report["gaps"]
                .as_array_mut()
                .unwrap()
                .push(json!("TVM instruction semantics and WIT contract required"));
        }
        _ => return Err(crate::invalid("Unsupported VM route for this target")),
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn base() -> Value {
        json!({"target":"near-wasm-v1","network":{"name":"mainnet","genesis":"g","adapter":"near-wasm-v1","provider":"rpc","observedAt":"t"},"acquisition":"read-only","exchanges":[{"method":"account","request":{},"response":{},"block":"h1","trust":"provider"}],"facts":[],"gaps":[]})
    }
    #[test]
    fn latest_reads_do_not_form_a_snapshot_a10() {
        let mut x = base();
        x["exchanges"][0].as_object_mut().unwrap().remove("block");
        x["exchanges"]
            .as_array_mut()
            .unwrap()
            .push(json!({"method":"code","request":{},"response":{},"trust":"provider"}));
        let r = audit(&x).ok().unwrap();
        assert_eq!(r["anchor"], "latest-only");
        assert_eq!(r["historicalEligible"], false);
    }
    #[test]
    fn one_bridge_leg_is_gap_a11() {
        let mut x = base();
        x["target"] = json!("acki-avm-v2");
        x["route"] = json!("tvm-bridge");
        x["observed_legs"] = json!(["avm"]);
        x["exchanges"][0]["method"] = json!("message");
        assert!(audit(&x).is_err());
    }
    #[test]
    fn rejects_cross_block_join_n03() {
        let mut x = base();
        x["exchanges"].as_array_mut().unwrap().push(
            json!({"method":"receipt","request":{},"response":{},"block":"h2","trust":"provider"}),
        );
        assert!(audit(&x).is_err());
    }
    #[test]
    fn refuses_credentials_and_trust_escalation() {
        let mut x = base();
        x["api_token"] = json!("secret");
        assert!(audit(&x).is_err());
        let mut x = base();
        x["facts"] = json!([{"name":"x","source":"provider","trust":"verified-anchor"}]);
        assert!(audit(&x).is_err());
    }
}
