//! Bind the metered fixture's pure price calculation to the supplied code section.
//! A direct call path is structural evidence only. The AnTT check runs separately.
use crate::{Problem, Result, digest, incomplete, wasm};
use serde_json::{Value, json};
use std::collections::VecDeque;
use wasmparser::{Operator, Parser, Payload, ValType::I32};

// Includes the local declaration vector. The proof checks the bytes extracted
// from the provided module against the encoding of its instruction sequence.
const PRICE: &[u8] = &[
    1, 2, 126, 32, 1, 173, 32, 0, 173, 126, 66, 232, 7, 128, 34, 3, 32, 2, 173, 34, 4, 32, 3, 32,
    4, 84, 27, 167, 11,
];

fn mismatch(detail: &str) -> Problem {
    Problem(4, "METERED_PRICE_MISMATCH", detail.into())
}

pub fn audit(bytes: &[u8]) -> Result<Value> {
    let inv = wasm::inventory(bytes)?;
    if !inv.imports.is_empty() || inv.start.is_some() {
        return Err(mismatch("Unexpected imports or start function"));
    }
    let entry = inv
        .exports
        .iter()
        .find(|f| f.name == "process_message" && f.signature.as_deref() == Some("(i32,i32)->(i64)"))
        .and_then(|f| f.index)
        .ok_or_else(|| mismatch("Missing process_message entry"))?;
    let mut signatures = Vec::new();
    let mut functions = Vec::new();
    let mut graph = Vec::new();
    let mut found = None;
    for section in Parser::new(0).parse_all(bytes) {
        match section? {
            Payload::TypeSection(types) => {
                for ty in types.into_iter_err_on_gc_types() {
                    let ty = ty?;
                    signatures.push(ty.params() == [I32; 3] && ty.results() == [I32]);
                }
            }
            Payload::FunctionSection(rows) => {
                if rows.count() > 16384 {
                    return Err(incomplete("Too many functions in metered guest"));
                }
                for row in rows {
                    functions.push(signatures[row? as usize]);
                }
            }
            Payload::CodeSectionEntry(body) => {
                let index = graph.len();
                if body.as_bytes() == PRICE {
                    if !functions[index] || found.is_some() {
                        return Err(mismatch("Expected one (i32,i32,i32)->i32 price function"));
                    }
                    found = Some((index, body.range().start, body.as_bytes()));
                }
                let mut calls = Vec::new();
                for op in body.get_operators_reader()? {
                    if let Operator::Call { function_index } = op? {
                        calls.push(function_index as usize);
                    }
                }
                graph.push(calls);
            }
            _ => {}
        }
    }
    let (price, offset, body) = found.ok_or_else(|| mismatch("Price body differs"))?;
    let root = entry as usize;
    let mut parent = vec![None; graph.len()];
    let mut queue = VecDeque::from([root]);
    parent[root] = Some(root);
    while let Some(caller) = queue.pop_front() {
        for &callee in &graph[caller] {
            if parent[callee].is_none() {
                parent[callee] = Some(caller);
                queue.push_back(callee);
            }
        }
    }
    let mut path = vec![price];
    let mut current = price;
    while current != root {
        current = parent[current].ok_or_else(|| mismatch("No direct call path to price"))?;
        path.push(current);
    }
    path.reverse();
    Ok(json!({
        "operation":"audit", "runtimeAdmission":"not-run", "modelProof":"not-run",
        "findings": {
            "profile":"wc/metered-price/1",
            "wasmSha256":digest(bytes), "codeHash":blake3::hash(bytes).to_hex().as_str(),
            "export":"process_message", "entryIndex":entry, "directCallPath":path,
            "functionIndex":price, "signature":"(i32,i32,i32)->(i32)",
            "bodyOffset":offset, "bodyHex":hex::encode(body), "bodySha256":digest(body)
        }
    }))
}

#[cfg(test)]
#[path = "../adapters/acki/metered/src/price.rs"]
mod price;

#[cfg(test)]
mod tests {
    use super::*;
    const RULE: &str = r#"(func $charge (param i32 i32 i32) (result i32) (local i64 i64)
        local.get 1 i64.extend_i32_u local.get 0 i64.extend_i32_u i64.mul
        i64.const 1000 i64.div_u local.tee 3 local.get 2 i64.extend_i32_u local.tee 4
        local.get 3 local.get 4 i64.lt_u select i32.wrap_i64)"#;

    fn module(rule: &str, body: &str) -> Vec<u8> {
        wat::parse_str(format!(
            r#"(module {rule}
            (func $pay (param i32 i32) (result i64) {body})
            (func (export "process_message") (param i32 i32) (result i64)
                local.get 0 local.get 1 call $pay))"#
        ))
        .unwrap()
    }

    #[test]
    fn native_charge_matches_wide_integers() {
        let edges = [0, 1, 17, 37, 375, 999, 1000, 1001, 65535, 1 << 31, u32::MAX];
        for u in edges {
            for r in edges {
                for d in edges {
                    let expected = (u128::from(u) * u128::from(r) / 1000).min(u128::from(d));
                    assert_eq!(u128::from(price::charge(u, r, d)), expected);
                }
            }
        }
        assert_eq!(price::charge(37, 375, 30), 13);
    }

    #[test]
    fn exact_body_and_path() {
        let call = "local.get 0 local.get 1 i32.const 5 call $charge i64.extend_i32_u";
        let bytes = module(RULE, call);
        let doc = audit(&bytes).unwrap();
        let data = &doc["findings"];
        assert_eq!(data["directCallPath"], json!([2, 1, 0]));
        let offset = data["bodyOffset"].as_u64().unwrap() as usize;
        assert_eq!(&bytes[offset..offset + PRICE.len()], PRICE);
        assert_eq!(doc["modelProof"], "not-run");
        assert_eq!(doc["runtimeAdmission"], "not-run");
        assert_eq!(data["bodySha256"], digest(PRICE));
        assert_eq!(data["wasmSha256"], digest(&bytes));
        assert!(audit(&bytes[..bytes.len() - 1]).is_err());
        for bad in [
            module(&RULE.replace("1000", "1001"), call),
            module(&RULE.replace("i64.lt_u", "i64.gt_u"), call),
            module(RULE, "i64.const 0"),
            module(&format!("{RULE} (func $boot) (start $boot)"), call),
            module(
                &format!(r#"{RULE} (export "price" (func $charge))"#),
                "i64.const 0",
            ),
            module(
                &format!("{RULE} {}", RULE.replace("$charge", "$unused")),
                call,
            ),
            module(&format!(r#"(import "host" "f" (func)) {RULE}"#), call),
            module(
                &RULE
                    .replace("i32 i32 i32", "i32 i32 i32 i64")
                    .replace("(local i64 i64)", "(local i64)"),
                "i64.const 0",
            ),
        ] {
            assert!(matches!(
                audit(&bad),
                Err(Problem(4, "METERED_PRICE_MISMATCH", _))
            ));
        }
    }
}
