//! A new local check retains both journals. Compare roles, causal positions and
//! application payloads. Raw message IDs and costs are specific to each run.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(clap::Args)]
pub struct Reexecute {
    #[arg(long, default_value = ".")]
    project: PathBuf,
    #[command(flatten)]
    original: Replay,
    /// New directory for the second bundle and cross-run mapping
    #[arg(long)]
    out: PathBuf,
}

fn field<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| incomplete(format!("Missing {k}")))
}
fn roles(raw: &Value) -> Result<BTreeMap<&str, &str>> {
    let mut names = BTreeMap::new();
    for role in ["vault", "P", "Q", "owner"] {
        if role == "owner" && raw["origin"] == "avm-local-stand" {
            continue;
        }
        if names.insert(field(&raw["actors"], role)?, role).is_some() {
            return Err(incomplete("Ambiguous actor map"));
        }
    }
    Ok(names)
}
fn identity(raw: &Value) -> Result<BTreeMap<String, String>> {
    let mut result = BTreeMap::new();
    let mut ids = BTreeSet::new();
    let roles = roles(raw)?;
    for (name, role) in &roles {
        result.insert(format!("actor/{role}"), name.to_string());
    }
    if raw["origin"] == "avm-local-stand" {
        // Each call is drained before the next one. The native projector has
        // checked the bytes and callback cause against each receipt at this cut.
        let paths = [
            "deploy/P",
            "deploy/Q",
            "deploy/vault",
            "bind/P",
            "bind/Q",
            "A/reserve",
            "A/reserve/0/request-P",
            "A/reserve/0/request-P/0/callback",
            "B/reserve",
            "B/reserve/0/request-Q",
            "B/reserve/0/request-Q/0/callback",
            "A/stale",
            "A/stale/0/notify",
            "A/stale/0/notify/0/system",
            "A/resolve",
            "A/resolve/0/notify",
            "A/repeat",
            "A/repeat/0/notify",
            "A/reuse",
        ];
        for (i, key) in paths.iter().enumerate() {
            let id = field(&raw["receipts"][i], "message_id")?;
            if !ids.insert(id) {
                return Err(incomplete("Duplicate stand message"));
            }
            result.insert(key.to_string(), id.to_string());
        }
    } else {
        // The native graph visits each receipt in its parent's output order.
        // Payloads and the sender/receiver roles were checked against this case.
        for (name, tx) in raw["receipts"]
            .as_object()
            .ok_or_else(|| incomplete("Missing transactions"))?
        {
            let mut paths: BTreeMap<&str, String> = BTreeMap::new();
            let mut indices: BTreeMap<&str, usize> = BTreeMap::new();
            for node in tx["graph"]
                .as_array()
                .ok_or_else(|| incomplete("Missing receipt graph"))?
            {
                let id = field(node, "id")?;
                let role = roles
                    .get(field(node, "receiver")?)
                    .ok_or_else(|| incomplete("Unknown receiver"))?;
                let parent = if node["parent"].is_null() {
                    name.clone()
                } else {
                    let p = field(node, "parent")?;
                    let key = paths.get(p).ok_or_else(|| incomplete("Unmapped parent"))?;
                    let n = indices.entry(p).or_default();
                    let prefix = format!("{key}/{n}");
                    *n += 1;
                    prefix
                };
                let method = node["actions"][0]["FunctionCall"]["method_name"]
                    .as_str()
                    .unwrap_or("refund");
                let path = format!("{parent}/{role}/{method}");
                if !ids.insert(id) || result.insert(path.clone(), id.into()).is_some() {
                    return Err(incomplete("Ambiguous receipt map"));
                }
                paths.insert(id, path);
            }
        }
    }
    Ok(result)
}
fn correspondence(before: &Value, after: &Value) -> Result<Value> {
    let left = identity(before)?;
    let right = identity(after)?;
    if !left.keys().eq(right.keys()) {
        return Err(incomplete("Non-bijective receipt mapping"));
    }
    let mut rows = vec![];
    for (key, id) in left {
        rows.push(json!({"path":key,"original":id,"new":right[&key],"changed":id!=right[&key]}));
    }
    Ok(json!(rows))
}

pub fn reexecute(args: Reexecute) -> Result<Value> {
    let old = evidence::verify_bundle(&args.original.bundle, &args.original.index_sha256)?;
    let original = take(&old, "report.json")?;
    if original["runtimeAdmission"] != "executed"
        || original["claim"] != "local"
        || !old.contains_key("host/run.json")
    {
        return Err(incomplete("Reexecution requires an isolated local check"));
    }
    let old_index = args.original.index_sha256.clone();
    replay(args.original)?;
    if verify(&args.project)? != take(&old, "lock.json")? {
        return Err(invalid("Project and original lock differ"));
    }
    std::fs::create_dir(&args.out).map_err(io)?;
    let path = args.out.join("evidence");
    let new = run(
        Run {
            project: args.project,
            evidence: None,
            bundle: Some(path.clone()),
            claim: "local".into(),
            unproved: false,
        },
        true,
    )?;
    let index = field(&new, "indexSha256")?;
    let fresh = evidence::verify_bundle(&path, index)?;
    let before = take(&old, "raw/observations.json")?;
    let after = take(&fresh, "raw/observations.json")?;
    let mapping = correspondence(&before, &after)?;
    let same_build = take(&old, "host/build.json")? == take(&fresh, "host/build.json")?;
    let mut first = None;
    for i in 0..6 {
        for k in ["free", "pending", "done", "consumed", "effects", "decision"] {
            if first.is_none() {
                first = mismatch(
                    &format!("/steps/{i}/{k}"),
                    &before["steps"][i][k],
                    &after["steps"][i][k],
                );
            }
        }
    }
    let exit = if !same_build {
        5
    } else if first.is_some() {
        4
    } else {
        new["exit"].as_u64().unwrap_or(5)
    };
    let result = json!({"schema":"wc/reexecution/1","operation":"reexecute","claim":"local",
        "originalIndexSha256":old_index,"indexSha256":index,"bundle":path,"mapping":mapping,
        "sameBuild":same_build,"firstDifference":first,"traceCheck":new["traceCheck"],
        "sameProjection":first.is_none(),"historical":false,"implementationEquivalence":"not-proved",
        "nativeAccounting":"retained per run","exit":exit});
    put(&args.out, "comparison.json", &json_bytes(&result))?;
    Ok(result)
}
