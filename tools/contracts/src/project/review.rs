//! Review declarations and byte changes without running the project.
use super::*;
use std::collections::BTreeSet;

pub fn interface(t: Target, attached: bool) -> Value {
    let mut v = json!({"schema":"wc/interface/1","origin":if attached{"unavailable"}else{"reservation-v1"},
        "entrypoints":{},"callerClasses":{},"codecs":{},"state":{},"effects":{},"gas":{}});
    if attached {
        return v;
    }
    match t {
        Target::Near => {
            let methods = [
                (
                    "vault.new",
                    "uninitialized",
                    "free:U128,max_amount:U128,authorized_sender:AccountId",
                ),
                (
                    "vault.reserve",
                    "authorized predecessor",
                    "id:u64,amount:U128,beneficiary:AccountId,peer:AccountId",
                ),
                ("vault.resolve", "private", "id:u64,peer:AccountId"),
                (
                    "vault.recover_refusal",
                    "bound peer",
                    "id:u64,peer:AccountId,evidence_version:u32",
                ),
                ("vault.state", "view", ""),
                ("vault.balance", "view", "beneficiary:AccountId"),
                ("vault.free", "view", ""),
                (
                    "worker.new",
                    "uninitialized",
                    "owner:AccountId,vault:AccountId,version:u32,fixture:String",
                ),
                ("worker.set_fixture", "owner", "fixture:String"),
                (
                    "worker.request",
                    "vault",
                    "id:u64,amount:U128,beneficiary:AccountId",
                ),
                ("worker.waiting", "view", "id:u64"),
                ("worker.release", "owner", "id:u64"),
                ("worker.finish", "private", "id:u64"),
                ("worker.confirm_refusal", "owner", "id:u64"),
            ];
            for (method, caller, args) in methods {
                v["entrypoints"][method] = json!({"input":args,"payable":false});
                v["callerClasses"][method] = json!(caller);
            }
            v["state"] = json!({"vault":"STATE","worker":"STATE"});
            v["codecs"] = json!({"arguments":"JSON","U128":"decimal string","storage":"Borsh"});
            v["effects"] = json!({"vault.reserve":["worker.request","vault.resolve"],"worker.request":["yield to worker.finish"],
                "worker.release":["resume"],"worker.confirm_refusal":["vault.recover_refusal"]});
            v["gas"] = json!({"worker.request":"30 Tgas","vault.resolve":"10 Tgas","worker.finish":"8 Tgas","vault.recover_refusal":"15 Tgas"});
        }
        Target::Acki => {
            v["entrypoints"] = json!({"worker.request":"7265736572766501","vault.confirm":"7265736572766502",
                "vault.callback.P":"7265736572766601","vault.callback.Q":"7265736572766602"});
            v["callerClasses"] = json!({"worker.request":"bound vault","vault.confirm":"bound peer",
                "vault.callback.P":"P callback","vault.callback.Q":"Q callback"});
            v["codecs"] = json!({"integers":"little endian","vault.reserve":"u8,u64,u128,u64,u64,u32",
                "worker.request":"u64,u128,u64,u64","vault.result":"u64,u32,u8"});
            v["effects"] = json!({"vault.reserve":["worker.request"],"worker.request":["callback"],"peer.confirm":["vault.confirm"]});
            v["gas"] = json!({"worker.request":"8 SHELL","vault.confirm":"8 SHELL"});
        }
    }
    v
}

fn read(root: &Path, path: &str) -> Result<Vec<u8>> {
    input::read(&input::confined(root, Path::new(path))?, input::BYTE_LIMIT)
}
fn config(root: &Path, path: &str) -> Result<Value> {
    let bytes = read(root, path)?;
    if bytes.len() > 262144 {
        return Err(incomplete("Manifest size limit"));
    }
    let s = std::str::from_utf8(&bytes).map_err(|_| invalid(path))?;
    let table = toml::from_str::<toml::Table>(s).map_err(|_| invalid(path))?;
    let raw = serde_json::to_vec(&table).map_err(|_| invalid(path))?;
    wire::parse(&raw)
}
fn describe_avm(v: &mut Value, root: &Path, actor: &str) -> Result<()> {
    let abi = config(root, &format!("contracts/{actor}/avm-contract.toml"))?;
    v["state"][actor] = abi["descriptor"].clone();
    v["codecs"][actor] = json!({"types":abi["abi"]["types"],"init":abi["abi"]["init_input_type_id"],"errors":abi["abi"]["errors"]});
    v["resources"][actor] = abi["build"].clone();
    for method in abi["abi"]["methods"]
        .as_array()
        .ok_or_else(|| invalid("Missing AVM methods"))?
    {
        let name = method["name"]
            .as_str()
            .ok_or_else(|| invalid("Unnamed AVM method"))?;
        if v["entrypoints"].get(name).is_some() {
            return Err(invalid("Duplicate AVM method"));
        }
        v["entrypoints"][name] = json!({"actor":actor,"input":method["input_type_id"]});
        v["callerClasses"][name] = method["caller"].clone();
    }
    Ok(())
}

pub fn describe(root: &Path, m: &Value, inputs: &Value) -> Result<Value> {
    let mut v = inputs[INTERFACE].clone();
    if v["schema"] != "wc/interface/1"
        || v.as_object().is_none_or(|o| o.len() != 8)
        || v["origin"].as_str().is_none_or(str::is_empty)
        || [
            "entrypoints",
            "callerClasses",
            "codecs",
            "state",
            "effects",
            "gas",
        ]
        .iter()
        .any(|k| !v[*k].is_object())
    {
        return Err(invalid("Invalid interface declaration"));
    }
    for key in ["dependencies", "resources", "sources", "exports"] {
        v[key] = json!({})
    }
    if m.get("wasmSha256").is_some() {
        let bytes = read(root, "artifacts/contract.wasm")?;
        v["sources"]["artifacts/contract.wasm"] = json!(digest(&bytes));
        for export in crate::wasm::inventory(&bytes)?.exports {
            v["exports"][export.name] = json!(export);
        }
        v["dependencies"]["selection"] = m["selection"].clone();
        v["state"]["observedDescriptor"] = m["actors"][0]["triple"].clone();
    } else {
        let t = target(m)?;
        for actor in ["vault", "worker"] {
            let cargo = config(root, &format!("contracts/{actor}/Cargo.toml"))?;
            for key in [
                "dependencies",
                "dev-dependencies",
                "build-dependencies",
                "features",
                "target",
                "patch",
                "workspace",
                "profile",
            ] {
                if let Some(value) = cargo.get(key) {
                    v["dependencies"][format!("{actor}.{key}")] = value.clone();
                }
            }
            for file in ["Cargo.lock", "Cargo.toml", "src/lib.rs"] {
                let path = format!("contracts/{actor}/{file}");
                v["sources"][&path] = json!(digest(&read(root, &path)?));
            }
            if t == Target::Acki {
                describe_avm(&mut v, root, actor)?
            }
        }
        let domain = "contracts/vault/src/domain.rs";
        v["sources"][domain] = json!(digest(&read(root, domain)?));
    }
    let scope = &inputs[SCOPE];
    v["assumptions"] = json!({"scope":scope["assumptions"],"approval":scope["approved"]});
    v["tests"] = json!({"cases":scope["cases"],"scenario":inputs[CASE],"negative":inputs[CONTROLS],
        "hostOrders":scope["hostOrders"],"modelOrders":scope["modelOrders"]});
    v["proofCoverage"] = json!({"properties":inputs[REGISTRY]["properties"],"methods":scope["methods"],"required":scope["properties"]});
    v["projection"] = inputs[PROJECTION].clone();
    v["resources"]["bounds"] = m["bounds"].clone();
    Ok(v)
}

fn delta(left: &Value, right: &Value) -> Value {
    let keys = |v: &Value| {
        v.as_object()
            .into_iter()
            .flatten()
            .map(|(k, _)| k.clone())
            .collect::<BTreeSet<_>>()
    };
    let (a, b) = (keys(left), keys(right));
    let mut changes = json!({"added":{},"removed":{},"changed":{}});
    for k in a.union(&b) {
        match (left.get(k), right.get(k)) {
            (None, Some(value)) => changes["added"][k] = value.clone(),
            (Some(value), None) => changes["removed"][k] = value.clone(),
            (Some(l), Some(r)) if l != r => changes["changed"][k] = json!({"before":l,"after":r}),
            _ => (),
        }
    }
    changes
}
pub fn changes(left: &Value, right: &Value) -> Value {
    let mut result = json!({});
    if left["origin"] != right["origin"] {
        result["origin"] = json!({"before":left["origin"],"after":right["origin"]});
    }
    for section in [
        "entrypoints",
        "exports",
        "callerClasses",
        "codecs",
        "state",
        "effects",
        "gas",
        "resources",
        "dependencies",
        "sources",
        "assumptions",
        "tests",
        "proofCoverage",
        "projection",
    ] {
        if left[section] != right[section] {
            result[section] = delta(&left[section], &right[section])
        }
    }
    result
}
pub fn locked(left: &Value, right: &Value) -> Value {
    let mut v = changes(&left["inputs"]["review"], &right["inputs"]["review"]);
    v["files"] = delta(&left["files"], &right["files"]);
    let tools = |s: &Value| {
        json!({"driver":s["driver"],"oracle":s["oracle"],"checkerGraph":s["checkerGraph"],
        "helpers":s["helpers"],"runtime":s["inputs"]["runtime.json"]})
    };
    v["toolchain"] = delta(&tools(left), &tools(right));
    v
}

/// Keep static inspection available on systems without host workers.
/// Missing binaries are explicit and cannot enter an execution.
fn programs(t: Target) -> Vec<&'static str> {
    let mut names = vec![
        "/usr/bin/timeout",
        "/usr/bin/prlimit",
        "/usr/bin/bwrap",
        "/usr/bin/gcc",
        "/usr/bin/ld",
        "/usr/bin/as",
    ];
    if t == Target::Acki {
        names.extend([
            "/bin/bash",
            "/usr/bin/realpath",
            "/usr/bin/sha256sum",
            "/usr/bin/grep",
            "/usr/bin/jq",
            "/usr/bin/python3",
            "/usr/bin/mktemp",
            "/usr/bin/mkdir",
            "/usr/bin/cp",
            "/usr/bin/cmp",
            "/usr/bin/cut",
            "/usr/bin/rm",
        ]);
    }
    names
}
pub(super) fn helpers(t: Target) -> Value {
    let mut v = json!({});
    for path in programs(t) {
        v[path] = json!(
            Path::new(path)
                .canonicalize()
                .ok()
                .and_then(|p| input::read(&p, 128 * 1024 * 1024).ok())
                .map(|b| digest(&b))
        );
    }
    v
}
pub fn require_helpers(t: Target, lock: &Value, live: bool) -> Result<()> {
    let saved = &lock["helpers"];
    let names = programs(t);
    if saved.as_object().map(|m| m.len()) != Some(names.len()) {
        return Err(incomplete("Incomplete helper set"));
    }
    for path in names {
        if !saved[path].as_str().is_some_and(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        }) {
            return Err(incomplete(format!("Missing helper digest for {path}")));
        }
    }
    if live && helpers(t) != *saved {
        return Err(invalid("Build or host tools changed"));
    }
    Ok(())
}
