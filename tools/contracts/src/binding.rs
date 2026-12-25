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

use crate::{Inspect, Target, digest, input, invalid, project::Files, wire};
use std::path::Path;

fn verified(wasm: &[u8], files: &Files) -> Result<Value> {
    let acab = &files["contract.acab"];
    let descriptor = &files["contract.descriptor"];
    let mut triple = avm(wasm, acab, descriptor)?;
    triple["buildBinding"] = json!("unverified");
    if let Some(raw) = files.get("build.json") {
        let record = wire::parse(raw)?;
        if record["operation"] != "build"
            || record["target"] != "acki-avm-v2"
            || record["mode"] != "isolated-rebuild"
            || record["sourceBinding"] != "exact-bytes"
        {
            return Err(invalid("Expected an AVM rebuild report"));
        }
        let actors = record["actors"]
            .as_array()
            .ok_or_else(|| invalid("Missing build actors"))?;
        let mut names = std::collections::BTreeSet::new();
        let mut found = None;
        let expected = [
            ("contract.wasm", wasm),
            ("contract.acab", acab),
            ("contract.descriptor", descriptor),
        ]
        .map(|(n, b)| (n, digest(b), b.len()));
        for row in actors {
            let actor = row["actor"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid("Missing build actor"))?;
            if !names.insert(actor) {
                return Err(invalid("Duplicate build actor"));
            }
            if expected.iter().all(|(name, sha, size)| {
                let c = &row["comparison"][*name];
                c["leftSha256"] == *sha
                    && c["rightSha256"] == *sha
                    && c["leftSize"] == *size
                    && c["rightSize"] == *size
                    && c["identical"] == true
                    && c.get("firstDifference") == Some(&Value::Null)
            }) && found.replace(actor).is_some()
            {
                return Err(invalid("Ambiguous artifact triple"));
            }
        }
        triple["buildActor"] = json!(found.ok_or_else(|| Problem(
            2,
            "ARTIFACT_MISMATCH",
            "No actor matches all three artifacts".into()
        ))?);
        triple["buildBinding"] = json!("matching-supplied-digests");
        triple["buildReportSha256"] = json!(digest(raw));
    }
    Ok(triple)
}

pub fn companions(args: &Inspect, wasm: &[u8]) -> Result<Option<(Value, Files)>> {
    if args.acab.is_none() && args.descriptor.is_none() {
        return Ok(None);
    }
    if args.target != Target::Acki {
        return Err(invalid("AVM companions require acki-avm-v2"));
    }
    let (Some(a), Some(d)) = (&args.acab, &args.descriptor) else {
        return Err(Problem(
            5,
            "MISSING_COMPANION",
            "Supply both ACAB and descriptor".into(),
        ));
    };
    let mut files = Files::from([
        ("contract.acab".into(), input::read(a, input::BYTE_LIMIT)?),
        ("contract.descriptor".into(), input::read(d, 1024)?),
    ]);
    if let Some(path) = &args.build_report {
        files.insert("build.json".into(), input::read(path, input::BYTE_LIMIT)?);
    }
    Ok(Some((verified(wasm, &files)?, files)))
}

pub fn attached(root: &Path, wasm: &[u8], expected: &Value) -> Result<Value> {
    let mut files = Files::new();
    for file in ["contract.acab", "contract.descriptor", "build.json"] {
        if file == "build.json" && expected.get("buildReportSha256").is_none() {
            continue;
        }
        let local = Path::new("artifacts").join(file);
        files.insert(
            file.into(),
            input::read(
                &input::confined(root, &local)?,
                if file == "contract.descriptor" {
                    1024
                } else {
                    input::BYTE_LIMIT
                },
            )?,
        );
    }
    let triple = verified(wasm, &files)?;
    if triple != *expected {
        return Err(invalid("Attached AVM companions changed"));
    }
    Ok(triple)
}
