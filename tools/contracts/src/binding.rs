//! Artifact byte identities for the pinned AVM SDK format.
use crate::{Problem, Result};
use serde_json::{Value, json};

fn bad(s: &str) -> Problem {
    Problem(5, "ARTIFACT_BINDING", s.into())
}
/// Bind raw artifact identities and parse the descriptor according to
/// `host/node/libs/avm-code-registry/src/lib.rs::parse_descriptor_canonical`.
pub fn avm(wasm: &[u8], acab: &[u8], descriptor: &[u8]) -> Result<Value> {
    if wasm.is_empty() || acab.len() < 54 || &acab[..4] != b"ACAB" {
        return Err(bad("Empty Wasm or invalid ACAB header"));
    }
    if descriptor.len() < 66 {
        return Err(bad("Descriptor shorter than canonical prefix"));
    }
    if acab[8..40] != descriptor[1..33] {
        return Err(Problem(
            2,
            "ACAB_SCHEMA_MISMATCH",
            "Different ACAB and descriptor state schemas".into(),
        ));
    }
    let mode = descriptor[0];
    if mode > 2 {
        return Err(bad("Unknown execution mode"));
    }
    let collector_end = match descriptor[65] {
        0 => 66,
        1 => 130,
        _ => return Err(bad("Invalid collector presence flag")),
    };
    if descriptor.len() < collector_end
        || ![0usize, 4].contains(&(descriptor.len() - collector_end))
    {
        return Err(bad("Malformed optional collector/owner-key fields"));
    }
    let wh = blake3::hash(wasm).to_hex().to_string();
    let ah = blake3::hash(&[b"AVM_ABI".as_slice(), acab].concat())
        .to_hex()
        .to_string();
    let dh = blake3::hash(descriptor).to_hex().to_string();
    let owner = if descriptor.len() - collector_end == 4 {
        Some(u32::from_le_bytes(
            descriptor[collector_end..].try_into().unwrap(),
        ))
    } else {
        None
    };
    let schema = hex::encode(&descriptor[1..33]);
    let limits = json!({"maxBatchMessages":u32::from_le_bytes(descriptor[33..37].try_into().unwrap()),"maxBatchStateBytes":u32::from_le_bytes(descriptor[37..41].try_into().unwrap()),"maxBatchInputBytes":u32::from_le_bytes(descriptor[41..45].try_into().unwrap()),"maxBatchOutputBytes":u32::from_le_bytes(descriptor[45..49].try_into().unwrap()),"batchMinFuelFeeShells":u128::from_le_bytes(descriptor[49..65].try_into().unwrap()).to_string()});
    Ok(
        json!({"wasmBlake3":wh,"acabAvmAbiBlake3":ah,"descriptorBlake3":dh,"executionMode":mode,"dappLocal":mode==2,"stateSchemaId":schema,"batchLimits":limits,"ownerKeyOffset":owner,"descriptorCodeBinding":"none-in-descriptor","trustAssumptions":["Artifact digests use BLAKE3(raw Wasm/descriptor) and BLAKE3(AVM_ABI || ACAB), per pinned SDK cli-reference.md","Descriptor fields and canonical offsets follow pinned SDK code-registry parser","This does not authenticate deployment or bind these artifacts to an account"]}),
    )
}
