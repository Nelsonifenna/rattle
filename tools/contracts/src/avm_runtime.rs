//! Offline audit of explicitly supplied AVM transition observations.
//! This validates internal consistency only; it does not execute an AVM.
use crate::{Problem, Result};
use serde_json::{Value, json};

fn missing(field: &str) -> Problem {
    Problem(
        5,
        "MISSING_OBSERVATION",
        format!("missing or invalid {field}"),
    )
}
fn contradiction(message: &str) -> Problem {
    Problem(4, "OBSERVATION_CONTRADICTION", message.into())
}
fn usize_field(v: &Value, k: &str) -> Result<usize> {
    v.get(k)
        .and_then(Value::as_u64)
        .and_then(|n| usize::try_from(n).ok())
        .ok_or_else(|| missing(k))
}
fn str_field<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v.get(k).and_then(Value::as_str).ok_or_else(|| missing(k))
}
fn bytes(v: &Value, k: &str) -> Result<Vec<u8>> {
    v.get(k)
        .and_then(Value::as_array)
        .ok_or_else(|| missing(k))?
        .iter()
        .map(|n| {
            n.as_u64()
                .and_then(|x| u8::try_from(x).ok())
                .ok_or_else(|| missing(k))
        })
        .collect()
}

/// Check a caller-supplied transition record. Successful output means the
/// supplied fields are self-consistent, not that an external runtime ran.
pub fn audit(value: &Value) -> Result<Value> {
    let previous_size = usize_field(value, "previous_image_size")?;
    let mode = str_field(value, "state_update_mode")?;
    let base = bytes(value, "base_data")?;
    let expected = bytes(value, "output_data")?;
    let patches_value = value
        .get("patches")
        .and_then(Value::as_array)
        .ok_or_else(|| missing("patches"))?;
    let mut patches = Vec::new();
    for p in patches_value {
        let offset = usize_field(p, "offset")?;
        patches.push((offset, bytes(p, "bytes")?));
    }
    let reconstructed = match mode {
        "DataPatchList" => {
            crate::patches::apply(previous_size, &base, &patches).map_err(contradiction)?
        }
        "FullReplace" => {
            if previous_size > 65_536 {
                return Err(contradiction("large image requires DataPatchList"));
            }
            if !patches.is_empty() {
                return Err(contradiction("FullReplace must not contain patches"));
            }
            bytes(value, "replacement_data")?
        }
        _ => return Err(missing("state_update_mode")),
    };
    if reconstructed != expected {
        return Err(contradiction("reconstructed data differs from output_data"));
    }

    let nonce_before = usize_field(value, "nonce_before")?;
    let nonce_after = usize_field(value, "nonce_after")?;
    let admission = str_field(value, "admission")?;
    let spent = match admission {
        "refused" => {
            if nonce_after != nonce_before {
                return Err(contradiction("refused request changed nonce"));
            }
            false
        }
        "spent" => {
            if nonce_after <= nonce_before || nonce_after != usize_field(value, "request_nonce")? {
                return Err(contradiction(
                    "spent request must install its strictly increasing nonce",
                ));
            }
            true
        }
        _ => return Err(missing("admission")),
    };
    let pre_block_key = str_field(value, "pre_block_owner_key")?;
    let observed_key = str_field(value, "authorization_owner_key")?;
    if pre_block_key != observed_key {
        return Err(contradiction(
            "authorization did not use pre-block owner key",
        ));
    }
    let fees = value
        .get("fees")
        .filter(|v| v.is_object())
        .ok_or_else(|| missing("fees"))?;
    let fee_entries = fees.as_object().unwrap();
    if fee_entries
        .values()
        .any(|v| v.as_str().is_none_or(|s| s.parse::<u128>().is_err()))
    {
        return Err(missing("fees"));
    }
    Ok(
        json!({"audit":"consistent-observation","scope":"supplied-fields-only","state_update_mode":mode,"output_bytes":reconstructed.len(),"nonce_spent":spent,"fee_fields":fee_entries.len(),"owner_key":"pre-block-match","runtime_execution":"not-established"}),
    )
}

#[cfg(test)]
mod tests {
    use super::audit;
    use serde_json::json;
    fn observation() -> serde_json::Value {
        json!({"previous_image_size":65537,"state_update_mode":"DataPatchList","base_data":[1,2,3],"output_data":[1,9,3],"patches":[{"offset":1,"bytes":[9]}],"request_nonce":5,"nonce_before":4,"nonce_after":5,"admission":"spent","pre_block_owner_key":"aa","authorization_owner_key":"aa","fees":{"compute":"10","rent":"0"}})
    }
    #[test]
    fn accepts_consistent_record_with_limited_claim() {
        let r = audit(&observation()).ok().unwrap();
        assert_eq!(r["runtime_execution"], "not-established");
    }
    #[test]
    fn rejects_wrong_mode_and_partial_reconstruction() {
        let mut v = observation();
        v["state_update_mode"] = json!("FullReplace");
        assert_eq!(audit(&v).err().unwrap().1, "OBSERVATION_CONTRADICTION");
        let mut v = observation();
        v["output_data"] = json!([1, 8, 3]);
        assert!(audit(&v).is_err());
    }
    #[test]
    fn nonce_refusal_and_key_boundary_are_checked() {
        let mut v = observation();
        v["admission"] = json!("refused");
        assert!(audit(&v).is_err());
        v["nonce_after"] = json!(4);
        assert!(audit(&v).is_ok());
        v["authorization_owner_key"] = json!("bb");
        assert!(audit(&v).is_err());
    }
}
