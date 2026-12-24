//! Recover the WC projection from all seven Borsh snapshots and six final transactions.
use super::*;
use crate::near_graph;
use base64::{Engine, engine::general_purpose::STANDARD};

const HOST: &str = "634bc8c5e14a53c2a622c787975201b1505ec07712b8159f38e97ede3607e114";
const TXS: [&str; 6] = [
    "reserve-a",
    "reserve-b",
    "release-b",
    "release-a",
    "recovery-5",
    "recovery-6",
];
pub(super) fn paths() -> Vec<String> {
    let mut names = vec![
        "interleaved-actors.json",
        "wasm/vault.wasm",
        "wasm/worker.wasm",
        "held-1.borsh",
        "held-2.borsh",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect::<Vec<_>>();
    names.extend(TXS.map(|n| format!("{n}-rpc.json")));
    names.extend((0..=6).map(|i| format!("cut-{i}.json")));
    names
}

fn decode(s: &str) -> Result<Vec<u8>> {
    STANDARD.decode(s).map_err(|_| incomplete("Invalid Base64"))
}
fn list<'a>(v: &'a Value, k: &str) -> Result<&'a [Value]> {
    v[k].as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| incomplete(format!("Missing list {k}")))
}
fn account(v: &Value, a: &Value) -> Result<u64> {
    ["owner", "P", "Q"]
        .iter()
        .position(|k| a[k] == *v)
        .map(|i| i as u64)
        .ok_or_else(|| bad("Unbound account"))
}
fn string(v: &mut Vec<u8>, s: &str) {
    v.extend((s.len() as u32).to_le_bytes());
    v.extend(s.as_bytes());
}
fn amount(v: &Value) -> Result<u128> {
    wire::decimal(v).ok_or_else(|| incomplete("Expected decimal credits"))
}

// Independently serialize the public view and the fixed frame. A view cannot
// conceal a changed key, amount, account alias, version or consumed ticket.
fn state(cut: &Value, actors: &Value, i: usize) -> Result<Value> {
    let view = &cut["view"];
    let mut raw = amount(&view["free"])?.to_le_bytes().to_vec();
    let mut pending = json!({});
    let tickets = list(view, "pending")?;
    raw.extend((tickets.len() as u32).to_le_bytes());
    let mut prior = 0;
    for t in tickets {
        let id = t["id"]
            .as_u64()
            .ok_or_else(|| incomplete("Invalid ticket"))?;
        let beneficiary = account(&t["beneficiary"], actors)?;
        let dest = account(&t["peer"], actors)?;
        if id <= prior || beneficiary != id || dest != id {
            return Err(bad(format!("cut-{i}: ticket or peer binding")));
        }
        prior = id;
        raw.extend(id.to_le_bytes());
        string(&mut raw, &amount(&t["amount"])?.to_string());
        raw.extend(beneficiary.to_le_bytes());
        raw.extend(dest.to_le_bytes());
        pending[ticket(id)?] = t["amount"].clone();
    }
    let completed = list(view, "completed")?;
    raw.extend((completed.len() as u32).to_le_bytes());
    let mut done = json!({});
    let mut prior = 0;
    for pair in completed {
        let dest = account(&pair[0], actors)?;
        if dest <= prior || pair.as_array().is_none_or(|a| a.len() != 2) {
            return Err(bad("Noncanonical completed credits"));
        }
        prior = dest;
        raw.extend(dest.to_le_bytes());
        raw.extend(amount(&pair[1])?.to_le_bytes());
        done[peer(dest)?] = pair[1].clone();
    }
    let ids = list(view, "consumed")?;
    let peers = list(view, "consumed_peers")?;
    if peers.len() != ids.len() {
        return Err(bad("Missing or extra consumed peer"));
    }
    raw.extend((ids.len() as u32).to_le_bytes());
    let mut consumed = Vec::new();
    for (x, bound) in ids.iter().zip(peers) {
        let id = x
            .as_u64()
            .ok_or_else(|| incomplete("Unknown consumed ID"))?;
        let peer = account(bound, actors)?;
        if id != peer || consumed.contains(&ticket(id)?) {
            return Err(bad(format!(
                "cut-{i}: repeated ticket or wrong recovery peer"
            )));
        }
        raw.extend(id.to_le_bytes());
        raw.extend(peer.to_le_bytes());
        consumed.push(ticket(id)?);
    }
    consumed.sort();
    let n = 1 + i.min(2);
    raw.extend((n as u32).to_le_bytes());
    for name in &["owner", "P", "Q"][..n] {
        string(&mut raw, text(actors, name)?)
    }
    string(&mut raw, text(actors, "owner")?);
    raw.extend(10u128.to_le_bytes());
    raw.extend(1u32.to_le_bytes());
    if decode(text(cut, "state")?)? != raw {
        return Err(bad(format!(
            "cut-{i}: public view differs from Borsh STATE"
        )));
    }
    Ok(json!({"free":view["free"],"pending":pending,"done":done,"consumed":consumed}))
}

fn yield_id(bytes: &[u8], actors: &Value, id: u64, quantity: u128) -> Result<String> {
    let mut data = Vec::new();
    string(&mut data, text(actors, "owner")?);
    string(&mut data, text(actors, "vault")?);
    data.extend(1u32.to_le_bytes());
    data.extend(0u32.to_le_bytes());
    data.push(if id == 1 { 6 } else { 5 });
    data.extend(1u32.to_le_bytes());
    data.extend(id.to_le_bytes());
    let token = bytes
        .get(data.len()..data.len() + 32)
        .ok_or_else(|| incomplete("Truncated yield token"))?;
    data.extend(token);
    data.push(u8::from(id == 2));
    data.extend(quantity.to_le_bytes());
    string(&mut data, text(actors, peer(id)?)?);
    if data != bytes || token == [0; 32] {
        return Err(bad("Peer yield storage or request differs"));
    }
    Ok(bs58::encode(token).into_string())
}

fn action<'a>(
    graph: &'a Value,
    method: &str,
    receiver: &Value,
    parent: Option<&Value>,
    args: Value,
) -> Result<&'a Value> {
    let mut found = list(graph, "graph")?
        .iter()
        .filter(|r| r["actions"][0]["FunctionCall"]["method_name"] == method);
    let r = found
        .next()
        .ok_or_else(|| incomplete(format!("Missing {method}")))?;
    let call = &r["actions"][0]["FunctionCall"];
    if found.next().is_some()
        || list(r, "actions")?.len() != 1
        || r["receiver"] != *receiver
        || r["parent"] != *parent.unwrap_or(&Value::Null)
        || call["deposit"] != "0"
        || wire::parse(&decode(text(call, "args")?)?)? != args
    {
        return Err(bad(format!("Unexpected {method} binding or arguments")));
    }
    Ok(r)
}
fn graph(
    files: &Files,
    name: &str,
    a: &Value,
    count: usize,
    resume: Option<(&str, &str)>,
) -> Result<Value> {
    let doc = wire::provider(raw(files, &format!("{name}-rpc.json"))?)?;
    let graph = near_graph::audit_with_resume(&doc, resume)?;
    if doc["result"]["transaction"]["signer_id"] != a["owner"]
        || list(&graph, "graph")?
            .iter()
            .filter(|r| r["actions"][0]["FunctionCall"].is_object())
            .count()
            != count
    {
        return Err(bad(format!("{name}: signer or effect count differs")));
    }
    Ok(graph)
}
pub(super) fn project(files: &Files) -> Result<Value> {
    let a = read(files, "interleaved-actors.json")?;
    let ids = ["owner", "vault", "P", "Q"]
        .map(|k| text(&a, k))
        .into_iter()
        .collect::<Result<std::collections::BTreeSet<_>>>()?;
    if ids.len() != 4
        || a["sandbox"] != HOST
        || a["vaultSha256"] != digest(raw(files, "wasm/vault.wasm")?)
        || a["workerSha256"] != digest(raw(files, "wasm/worker.wasm")?)
    {
        return Err(incomplete("Host, actor or module identity changed"));
    }
    let initial = state(&read(files, "cut-0.json")?, &a, 0)?;
    if initial != json!({"free":"10","pending":{},"done":{},"consumed":[]}) {
        return Err(bad("Unexpected initial credits"));
    }
    let mut steps = Vec::new();
    for i in 1..=6 {
        let mut cut = state(&read(files, &format!("cut-{i}.json"))?, &a, i)?;
        cut["effects"] = json!([]);
        steps.push(cut);
    }
    let mut graphs = json!({});
    for (id, label, qty) in [(1u64, "a", "4"), (2, "b", "3")] {
        let who = peer(id)?;
        let p = &a[who];
        let held = yield_id(
            raw(files, &format!("held-{id}.borsh"))?,
            &a,
            id,
            amount(&json!(qty))?,
        )?;
        let name = format!("reserve-{label}");
        let release = format!("release-{label}");
        let resumed = graph(files, &release, &a, 1, None)?;
        let release_action = action(&resumed, "release", p, None, json!({"id":id}))?;
        if release_action["status"]["SuccessValue"] != "" {
            return Err(bad("Peer release failed"));
        }
        let g = graph(files, &name, &a, 4, Some((&held, text(&a, who)?)))?;
        let root = action(
            &g,
            "reserve",
            &a["vault"],
            None,
            json!({"id":id,"amount":qty,"beneficiary":p,"peer":p}),
        )?;
        let request = action(
            &g,
            "request",
            p,
            Some(&root["id"]),
            json!({"id":id,"amount":qty,"beneficiary":p}),
        )?;
        let finish = action(&g, "finish", p, Some(&request["id"]), json!({"id":id}))?;
        let cb = action(
            &g,
            "resolve",
            &a["vault"],
            Some(&root["id"]),
            json!({"id":id,"peer":p}),
        )?;
        if root["status"]["SuccessValue"] != ""
            || request["status"]["SuccessReceiptId"] != finish["id"]
            || list(finish, "outputs")?.len() != 1
            || cb["inputs"] != json!([finish["outputs"][0]["data_id"]])
        {
            return Err(bad("Request, yield or callback dependency differs"));
        }
        let result = wire::parse(&decode(text(&finish["status"], "SuccessValue")?)?)?;
        let i = id as usize - 1;
        steps[i]["decision"] = json!("accepted");
        steps[i]["effects"] = json!([format!("send:{}:{who}:{qty}", ticket(id)?)]);
        if id == 2 {
            if result != json!({"id":id,"peer":p,"disposition":"succeeded","version":1})
                || decode(text(&cb["status"], "SuccessValue")?)? != b"true"
                || !list(&g, "failures")?.is_empty()
            {
                return Err(bad("Unexpected successful peer outcome"));
            }
            steps[2]["decision"] = json!("accepted");
        } else {
            if result != "invalid-reply"
                || !cb["status"]["Failure"].is_object()
                || g["failures"] != json!([cb["id"]])
                || !list(cb, "logs")?.contains(&json!("peer result malformed"))
            {
                return Err(bad("No failed A handler"));
            }
            steps[3]["decision"] = json!("uncommitted");
        }
        graphs[name] = g;
        graphs[release] = resumed;
    }
    for i in [5, 6] {
        let name = format!("recovery-{i}");
        let g = graph(files, &name, &a, 2, None)?;
        let root = action(&g, "confirm_refusal", &a["P"], None, json!({"id":1}))?;
        let call = action(
            &g,
            "recover_refusal",
            &a["vault"],
            Some(&root["id"]),
            json!({"id":1,"peer":a["P"],"evidence_version":1}),
        )?;
        if root["status"]["SuccessReceiptId"] != call["id"]
            || call["status"]["SuccessValue"] != ""
            || !list(&g, "failures")?.is_empty()
        {
            return Err(bad("Recovery was not committed"));
        }
        let duplicate = list(&steps[i - 2], "consumed")?.contains(&json!("A"));
        steps[i - 1]["decision"] = json!(if duplicate { "duplicate" } else { "accepted" });
        graphs[name] = g;
    }
    Ok(
        json!({"schema":"wc/observations/1","case":"interleaved","origin":"near-sandbox","steps":steps,
        "actors":a,"receipts":graphs,"coverage":"recorded-schedule","inclusion":"unchecked"}),
    )
}
