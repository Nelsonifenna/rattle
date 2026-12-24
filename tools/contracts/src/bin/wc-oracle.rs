//! Independent, finite reservation reference for the synthetic WC/1 corpus.
//! There is no dependency on the SDK ledger or on captured observations.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Read};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    schema: String,
    profile: String,
    model_state: State,
    command: Operation,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Operation {
    kind: String,
    ticket: String,
    amount: String,
    peer: String,
    sender: String,
    version: String,
}
#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
struct State {
    free: String,
    pending: BTreeMap<String, String>,
    done: BTreeMap<String, String>,
    consumed: BTreeSet<String>,
}
fn amount(s: &str) -> Option<u128> {
    s.parse::<u128>().ok().filter(|x| x.to_string() == s)
}
fn total(state: &State) -> Option<u128> {
    state
        .pending
        .values()
        .chain(state.done.values())
        .try_fold(amount(&state.free)?, |sum, s| sum.checked_add(amount(s)?))
}
fn predict(input: Request) -> Option<Value> {
    let Request {
        schema,
        profile,
        model_state: mut next,
        command: c,
    } = input;
    if schema != "wc/step/1"
        || !matches!(profile.as_str(), "near-wasm-v1" | "acki-avm-v2")
        || total(&next) != Some(10)
    {
        return None;
    }
    let bound = match c.ticket.as_str() {
        "A" => "P",
        "B" => "Q",
        _ => return None,
    };
    let n = amount(&c.amount)?;
    let free = amount(&next.free)?;
    let mut effects = vec![];
    let sender = if c.kind == "reserve" { "owner" } else { bound };
    let valid = c.peer == bound && c.sender == sender && c.version == "1";
    let terminal = next.consumed.contains(&c.ticket);
    let pending = next.pending.get(&c.ticket);
    let decision = match c.kind.as_str() {
        "reserve" if valid && !terminal && pending.is_none() && n > 0 && n <= free => {
            next.free = (free - n).to_string();
            next.pending.insert(c.ticket.clone(), c.amount.clone());
            effects.push(format!("send:{}:{}:{}", c.ticket, bound, n));
            "accepted"
        }
        "handler_failed" if pending == Some(&c.amount) && valid => "uncommitted",
        "commit" | "resolve_refusal" if valid && terminal => "duplicate",
        "commit" | "resolve_refusal" if valid && pending == Some(&c.amount) => {
            next.pending.remove(&c.ticket)?;
            next.consumed.insert(c.ticket);
            if c.kind == "commit" {
                let prior = next.done.get(bound).map_or(Some(0), |s| amount(s))?;
                next.done
                    .insert(bound.into(), prior.checked_add(n)?.to_string());
            } else {
                next.free = free.checked_add(n)?.to_string();
            }
            "accepted"
        }
        "reserve" | "commit" | "resolve_refusal" | "handler_failed" => "refused",
        _ => return None,
    };
    if total(&next) != Some(10) {
        return None;
    }
    Some(
        json!({"schema":"wc/step/1","decision":decision,"orderedEffects":effects,
        "projectedAfter":{"free":next.free,"pending":next.pending,"done":next.done,"consumed":next.consumed},
        "commitments":next.pending,"nextState":next}),
    )
}
fn main() -> Result<(), &'static str> {
    let mut raw = Vec::new();
    io::stdin()
        .take(16385)
        .read_to_end(&mut raw)
        .map_err(|_| "stdin")?;
    if raw.len() > 16384 {
        return Err("step too large");
    }
    let request = serde_json::from_slice(&raw).map_err(|_| "bad step")?;
    let result = predict(request).ok_or("outside reviewed domain")?;
    println!("{result}");
    Ok(())
}
