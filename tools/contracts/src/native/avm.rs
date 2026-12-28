//! Reconstruct the reference ledger from the local stand's ordered execution.
//! SHELL accounting stays in the journal and never enters the credits projection.
use super::*;
use std::collections::BTreeSet;
mod frame;
pub(crate) mod settlement;
use frame::{Action, Cursor, Frame};

const CALLS: [&str; 6] = [
    "reserve-a",
    "reserve-b",
    "stale",
    "resolve",
    "repeat",
    "duplicate",
];
const CUTS: [(usize, usize); 7] = [(0, 5), (1, 8), (3, 11), (4, 14), (5, 16), (6, 18), (7, 19)];
const RESERVE: u64 = 0x2dd2fe357cd293ac;
const NOTIFY: u64 = 0x76f7a606d4c32931;
const REQUEST: u64 = 0x7265736572766501;
const HANDLER: u64 = 0x7265736572766600;

pub(super) fn paths() -> Vec<String> {
    let mut names = ["init", "replay", "key", "value", "bind-p", "bind-q"]
        .map(|s| format!("{s}.json"))
        .to_vec();
    for a in ["vault", "p", "q"] {
        names.extend(["quote", "deploy"].map(|k| format!("{a}-{k}.json")));
    }
    for a in ["vault", "worker"] {
        names.extend(["wasm", "acab", "descriptor"].map(|k| format!("{a}/contract.{k}")));
    }
    for (n, _) in CUTS {
        names.extend(["cut", "p", "q", "journal"].map(|k| format!("{k}-{n}.json")));
    }
    for tx in CALLS {
        names.extend(["json", "tsv", "exit"].map(|k| format!("{tx}.{k}")));
    }
    names
}
fn check(ok: bool, reason: &str) -> Result<()> {
    if !ok {
        return Err(bad(reason));
    }
    Ok(())
}
fn unhex(s: &str) -> Result<Vec<u8>> {
    hex::decode(s).map_err(|_| incomplete("Invalid AVM hex"))
}
fn array<'a>(v: &'a Value, k: &str) -> Result<&'a [Value]> {
    v[k].as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| incomplete(format!("Missing {k}")))
}
fn journal(files: &Files, i: usize) -> Result<Value> {
    wire::provider(raw(files, &format!("journal-{i}.json"))?)
}
struct Actor {
    name: &'static str,
    address: Vec<u8>,
    selection: Vec<u8>,
    code: String,
    abi: String,
}
impl Actor {
    fn bind(files: &Files, name: &'static str, j: &Value) -> Result<Self> {
        let kind = if name == "vault" { "vault" } else { "worker" };
        let artifact = |ext: &str| raw(files, &format!("{kind}/contract.{ext}"));
        let (wasm, acab, desc) = (
            artifact("wasm")?,
            artifact("acab")?,
            artifact("descriptor")?,
        );
        let triple = crate::binding::avm(wasm, acab, desc)?;
        let quote = read(files, &format!("{name}-quote.json"))?;
        let addr = text(&quote, "address")?;
        let id = text(&quote, "selected_code_id")?;
        let package = text(&quote, "package_id")?;
        let code = text(&triple, "wasmBlake3")?;
        let abi = text(&triple, "acabAvmAbiBlake3")?;
        let dh = text(&triple, "descriptorBlake3")?;
        let address = unhex(&addr.replace(':', ""))?;
        let selection = unhex(id)?;
        check(
            quote["quoted"] == true
                && addr.as_bytes().get(64) == Some(&b':')
                && address.len() == 64
                && selection.len() == 32
                && unhex(package)?.len() == 32,
            "Malformed quote",
        )?;
        let rows = array(j, "registry_entries")?;
        let binding = format!("{id}{package}{code}{dh}{}00", hex::encode(desc));
        let mut selected = rows.iter().filter(|r| r["key"] == format!("02{id}"));
        check(
            selected.next().is_some_and(|r| r["value"] == binding) && selected.next().is_none(),
            "Selected code and descriptor differ",
        )?;
        for (k, h, n) in [
            ("code_blobs", code, wasm.len()),
            ("abi_blobs", abi, acab.len()),
        ] {
            check(
                array(j, k)?
                    .iter()
                    .any(|r| r["hash"] == h && r["byte_length"] == n),
                "Missing deployed artifact",
            )?;
        }
        Ok(Self {
            name: if name == "vault" { "cut" } else { name },
            address,
            selection,
            code: code.into(),
            abi: abi.into(),
        })
    }
    fn inspect(&self, files: &Files, n: usize, j: &Value) -> Result<Vec<u8>> {
        let cut = read(files, &format!("{}-{n}.json", self.name))?;
        let address = text(&cut, "address")?;
        check(
            cut["status"] == "ok"
                && cut["selected_code_id"] == hex::encode(&self.selection)
                && cut["abi_hash"] == self.abi
                && address
                    == format!(
                        "{}:{}",
                        hex::encode(&self.address[..32]),
                        hex::encode(&self.address[32..])
                    )
                && array(j, "accounts")?.iter().any(|a| {
                    a["address"] == address
                        && a["account_hash"] == cut["account_hash"]
                        && a["account_hash"].is_string()
                }),
            "Account cut disagrees with stand",
        )?;
        unhex(text(&cut, "raw_state")?)
    }
}

fn ledger(bytes: &[u8], prefix: &[u8]) -> Result<Value> {
    let mut m = Cursor(bytes);
    m.expect(prefix)?;
    let free = m.amount()?.to_string();
    check(
        m.id()? == 1 && m.int()? == 1 && m.amount()? == 10,
        "Ledger domain changed",
    )?;
    let mut pending = json!({});
    let mut done = json!({});
    let mut consumed = vec![];
    let mut prior = 0;
    for _ in 0..m.int()? {
        let id = m.id()?;
        pending[ticket(id)?] = json!(m.amount()?.to_string());
        check(
            id > prior && m.id()? == id && m.id()? == id,
            "Ticket beneficiary or peer changed",
        )?;
        prior = id;
    }
    prior = 0;
    for _ in 0..m.int()? {
        let id = m.id()?;
        check(id > prior, "Duplicate or unordered balance")?;
        done[peer(id)?] = json!(m.amount()?.to_string());
        prior = id;
    }
    for _ in 0..m.int()? {
        let id = ticket(m.id()?)?;
        check(!consumed.contains(&id), "Duplicate consumed ID")?;
        consumed.push(id);
    }
    m.end()?;
    consumed.sort();
    Ok(
        json!({"free":free,"pending":pending,"done":done,"consumed":consumed,"effects":[],"decision":"accepted"}),
    )
}

fn history(files: &Files) -> Result<Vec<Value>> {
    let last = journal(files, 7)?;
    let receipts = array(&last, "receipts")?;
    check(receipts.len() == 19, "Unexpected stand history length")?;
    let mut ids = BTreeSet::new();
    let mut total = 0u128;
    for (i, r) in receipts.iter().enumerate() {
        let id = text(r, "message_id")?;
        let charge =
            wire::decimal(&r["charged_shells"]).ok_or_else(|| incomplete("Missing stand fee"))?;
        total = total
            .checked_add(charge)
            .ok_or_else(|| bad("Fee overflow"))?;
        check(
            r["height"] == i + 1
                && unhex(id)?.len() == 32
                && ids.insert(id)
                && r["cumulative_fee_shells"] == total.to_string(),
            "Receipt sequence, fee or message identity",
        )?;
    }
    for (i, label) in ["p-deploy", "q-deploy", "vault-deploy", "bind-p", "bind-q"]
        .iter()
        .enumerate()
    {
        let v = read(files, &format!("{label}.json"))?;
        check(
            v["status"] == "ok" && v["receipt"] == receipts[i],
            "Wrong deployment or peer binding",
        )?;
    }
    for (i, h) in CUTS {
        let j = journal(files, i)?;
        check(
            j["status"] == "ok"
                && j["height"] == h
                && j["accepted_input_count"] == h
                && j["queue"] == json!({"byte_count":0,"message_count":0})
                && array(&j, "receipts")? == &receipts[..h]
                && j["counters"]["init_executor_calls"] == 3
                && j["counters"]["message_executor_calls"] == h - 3 - usize::from(i >= 4)
                && [
                    "config_hash",
                    "registry_entries",
                    "registry_root",
                    "identities",
                    "code_blobs",
                    "abi_blobs",
                ]
                .iter()
                .all(|k| j[k] == last[k] && !j[k].is_null())
                && [
                    "account_state_root",
                    "registry_root",
                    "cumulative_fee_shells",
                ]
                .iter()
                .all(|k| j[k] == receipts[h - 1][k] && j[k].is_string()),
            "Lost receipt, changed registry or uncommitted root",
        )?;
    }
    let replay = read(files, "replay.json")?;
    check(
        replay["status"] == "ok"
            && replay["receipt_count"] == 19
            && [
                "account_state_root",
                "registry_root",
                "cumulative_fee_shells",
                "accepted_input_count",
            ]
            .iter()
            .all(|k| last[k] == replay[k]),
        "Stand replay differs",
    )?;
    for (name, reason) in [
        ("key", "AccountKeyNotAllowed"),
        ("value", "ExternalValueNotAllowed"),
    ] {
        let v = read(files, &format!("{name}.json"))?;
        check(
            v["status"] == "error" && text(&v, "error")?.contains(reason) && v["receipt"].is_null(),
            "Ingress unexpectedly admitted",
        )?;
    }
    Ok(receipts.to_vec())
}

struct Session<'a> {
    vault: Actor,
    workers: [Actor; 2],
    owner: Vec<u8>,
    prefix: Vec<u8>,
    steps: Vec<Value>,
    state: Vec<u8>,
    peers: [Vec<u8>; 2],
    receipts: Vec<Value>,
    files: &'a Files,
    meters: Vec<Value>,
}
fn request(id: u64) -> Vec<u8> {
    let mut b = id.to_le_bytes().to_vec();
    b.extend((5u128 - u128::from(id)).to_le_bytes());
    b.extend(id.to_le_bytes());
    b.extend(id.to_le_bytes());
    b
}
fn reply(id: u64, version: u32, result: u8) -> Vec<u8> {
    let mut b = id.to_le_bytes().to_vec();
    b.extend(version.to_le_bytes());
    b.push(result);
    b
}
fn reserve_body(id: u64) -> Vec<u8> {
    let mut b = vec![1];
    b.extend(request(id));
    b.extend(1u32.to_le_bytes());
    b
}
impl Session<'_> {
    fn reserve(&mut self, slot: usize, r: &[Value], frames: &[Frame]) -> Result<()> {
        let id = slot as u64 + 1;
        let peer_actor = &self.workers[slot];
        let handler = HANDLER + id;
        let external = Action {
            sender: None,
            dest: &self.vault,
            method: RESERVE,
            body: &reserve_body(id),
            callback: None,
            cause: None,
        };
        let delivery = Action {
            sender: Some(&self.vault),
            dest: peer_actor,
            method: REQUEST,
            body: &request(id),
            callback: Some(handler),
            cause: None,
        };
        let callback = Action {
            sender: Some(peer_actor),
            dest: &self.vault,
            method: handler,
            body: &reply(id, 1, slot as u8),
            callback: None,
            cause: Some(&r[1]),
        };
        frames[0].verify(&self.owner, &r[0], &self.state, &external)?;
        let intermediate = frames[0].committed(&[], Some(&delivery))?;
        let mut step = ledger(&intermediate, &self.prefix)?;
        step["effects"] = json!([format!("send:{}:{}:{}", ticket(id)?, peer(id)?, 5 - id)]);
        self.steps.push(step);
        frames[1].verify(&self.owner, &r[1], &self.peers[slot], &delivery)?;
        self.peers[slot][97] = 1;
        check(
            frames[1].committed(callback.body, None)? == self.peers[slot],
            "Peer did not record the request",
        )?;
        // The call command returns the post-drain state. The callback preimage
        // independently confirms the earlier intermediate commit.
        frames[2].verify(&self.owner, &r[2], &intermediate, &callback)?;
        self.state = frames[2].committed(&[], None)?;
        if slot == 0 {
            check(
                self.state == intermediate,
                "Deferred reply altered the vault",
            )?;
        } else {
            self.steps.push(ledger(&self.state, &self.prefix)?);
        }
        Ok(())
    }
    fn notify(&mut self, n: usize, r: &[Value], frames: &[Frame]) -> Result<()> {
        let p = &self.workers[0];
        let version = u8::from(n != 4);
        let external = Action {
            sender: None,
            dest: p,
            method: NOTIFY,
            body: &[version],
            callback: None,
            cause: None,
        };
        let notice = Action {
            sender: Some(p),
            dest: &self.vault,
            method: REQUEST + 1,
            body: &reply(1, u32::from(version), 2),
            callback: None,
            cause: None,
        };
        frames[0].verify(&self.owner, &r[0], &self.peers[0], &external)?;
        check(
            frames[0].committed(&[], Some(&notice))? == self.peers[0],
            "Peer notification changed state",
        )?;
        frames[1].verify(&self.owner, &r[1], &self.state, &notice)?;
        if n == 4 {
            frames[1].rejected()?;
            check(
                r[2]["charged_shells"] == "0",
                "Unexpected charge for the system return",
            )?;
        } else {
            let next = frames[1].committed(&[], None)?;
            check(
                n != 6 || next == self.state,
                "Duplicate notification changed state",
            )?;
            self.state = next;
        }
        let mut step = ledger(&self.state, &self.prefix)?;
        if n == 4 {
            step["decision"] = json!("uncommitted");
        }
        if n == 6 {
            step["decision"] = json!("duplicate");
        }
        self.steps.push(step);
        Ok(())
    }
    fn run(&mut self, i: usize, label: &str) -> Result<()> {
        let (n, end) = CUTS[i + 1];
        let r = self.receipts[CUTS[i].1..end].to_vec();
        let data = raw(self.files, &format!("{label}.tsv"))?;
        let mut rows = std::str::from_utf8(data)
            .map_err(|_| incomplete("Invalid executor row"))?
            .lines();
        let mut frames = vec![];
        for receipt in r.iter().take(r.len() - usize::from(n == 4)) {
            let frame = Frame::decode(
                rows.next()
                    .ok_or_else(|| incomplete("Missing combined execution"))?,
            )?;
            self.meters
                .push(json!({"height":receipt["height"],"fuel":frame.used}));
            frames.push(frame);
        }
        check(rows.next().is_none(), "Unaccounted execution")?;
        let v = read(self.files, &format!("{label}.json"))?;
        let exit = raw(self.files, &format!("{label}.exit"))?;
        check(
            v["receipt"] == r[0] && wire::decimal(&r[0]["charged_shells"]).is_some_and(|x| x > 0),
            "Missing paid ingress",
        )?;
        if n == 7 {
            let ext = Action {
                sender: None,
                dest: &self.vault,
                method: RESERVE,
                body: &reserve_body(1),
                callback: None,
                cause: None,
            };
            frames[0].verify(&self.owner, &r[0], &self.state, &ext)?;
            frames[0].rejected()?;
            check(
                exit == b"2\n"
                    && v["status"] == "error"
                    && v["status_code"] == 1500
                    && v["state_committed"] == true,
                "Duplicate reserve was not charged and rejected",
            )?;
        } else {
            if i < 2 {
                self.reserve(i, &r, &frames)?;
            } else {
                self.notify(n, &r, &frames)?;
            }
            let (actor, state, method) = if i < 2 {
                (&self.vault, &self.state, RESERVE)
            } else {
                (&self.workers[0], &self.peers[0], NOTIFY)
            };
            check(
                exit == b"0\n"
                    && v["status"] == "ok"
                    && v["raw_executor_output"] == hex::encode(&frames[0].output)
                    && v["selected_code_id"] == hex::encode(&actor.selection)
                    && v["abi_hash"] == actor.abi
                    && v["method_id"] == format!("0x{method:016x}")
                    && v["raw_state"] == hex::encode(state),
                "Call result differs from the execution stream",
            )?;
        }
        let j = journal(self.files, n)?;
        check(
            self.vault.inspect(self.files, n, &j)? == self.state,
            "Vault cut differs from committed bytes",
        )?;
        for (actor, bytes) in self.workers.iter().zip(&self.peers) {
            check(
                actor.inspect(self.files, n, &j)? == *bytes,
                "Peer cut differs from committed bytes",
            )?;
        }
        Ok(())
    }
}

pub(super) fn project(files: &Files) -> Result<Value> {
    let receipts = history(files)?;
    let first = journal(files, 0)?;
    let owner = unhex(text(&read(files, "init.json")?["identities"], "developer")?)?;
    check(
        owner.len() == 32 && first["identities"]["developer"] == hex::encode(&owner),
        "Unbound owner",
    )?;
    let vault = Actor::bind(files, "vault", &first)?;
    let p = Actor::bind(files, "p", &first)?;
    let q = Actor::bind(files, "q", &first)?;
    check(
        p.address != q.address
            && vault.address != p.address
            && vault.address != q.address
            && p.selection == q.selection
            && p.selection != vault.selection,
        "Actor alias or wrong code",
    )?;
    let prefix = [b"RLED\x01\0\0\0".as_slice(), &owner, &p.address, &q.address].concat();
    let state = vault.inspect(files, 0, &first)?;
    check(
        ledger(&state, &prefix)?
            == json!({"free":"10","pending":{},"done":{},"consumed":[],"effects":[],"decision":"accepted"}),
        "Initial ledger differs",
    )?;
    let workers = [p, q];
    let mut peers = [vec![], vec![]];
    for (i, actor) in workers.iter().enumerate() {
        let bytes = [owner.as_slice(), &vault.address, &[i as u8 + 1, 0, 0, 0]].concat();
        let bound = read(files, &format!("bind-{}.json", actor.name))?;
        check(
            actor.inspect(files, 0, &first)? == bytes
                && bound["raw_state"] == hex::encode(&bytes)
                && bound["abi_hash"] == actor.abi,
            "Peer identity differs",
        )?;
        peers[i] = bytes;
    }
    let mut session = Session {
        vault,
        workers,
        owner,
        prefix,
        state,
        peers,
        receipts,
        files,
        steps: vec![],
        meters: vec![],
    };
    for (i, label) in CALLS.iter().enumerate() {
        session
            .run(i, label)
            .map_err(|Problem(c, k, s)| Problem(c, k, format!("{label}: {s}")))?;
    }
    Ok(
        json!({"schema":"wc/observations/1","case":"interleaved","origin":"avm-local-stand",
        "steps":session.steps,"receipts":session.receipts,"meter":session.meters,
        "actors":{"vault":hex::encode(&session.vault.address),"P":hex::encode(&session.workers[0].address),"Q":hex::encode(&session.workers[1].address)}}),
    )
}
