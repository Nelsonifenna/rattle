//! Block totals are not per-message fees. Keep reserve, attached SHELL and burns distinct.
use super::{address, amount, array, currency, ordinary, text};
use crate::{Problem, Result, incomplete};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const SHELL: u32 = 2;
fn add(total: &mut u128, n: u128) -> Result<()> {
    *total = total
        .checked_add(n)
        .ok_or_else(|| incomplete("SHELL total exceeds u128"))?;
    Ok(())
}

fn shells(coins: &[Value]) -> Result<Option<u128>> {
    for coin in coins {
        if currency(coin)? == SHELL {
            return amount(coin, "amount").map(Some);
        }
    }
    Ok(None)
}

// Each field fits u128. A side of the balance equation can need 130 bits.
fn sum(a: u128, b: u128, c: u128) -> (u8, u128) {
    let (ab, first) = a.overflowing_add(b);
    let (low, second) = ab.overflowing_add(c);
    (u8::from(first) + u8::from(second), low)
}

#[derive(Default)]
struct Flow {
    shells: u128,
    queue: Vec<usize>,
}

impl Flow {
    fn include(&mut self, index: usize, value: u128) -> Result<()> {
        add(&mut self.shells, value)?;
        self.queue.push(index);
        Ok(())
    }
}

#[derive(Default)]
struct Account<'a> {
    body: Option<&'a Value>,
    records: Vec<&'a Value>,
    other_inputs: usize,
    deliveries: Vec<&'a Value>,
    incoming: Flow,
    outgoing: Flow,
    unresolved_value: bool,
}
impl Account<'_> {
    fn balance(&self, which: &str) -> Result<Option<u128>> {
        match self.body.and_then(|body| body[which].as_array()) {
            Some(coins) => Ok(Some(shells(coins)?.unwrap_or(0))),
            None => Ok(None),
        }
    }

    fn reconcile(
        &self,
        block: &str,
        who: &str,
        gaps: &mut Vec<Value>,
        keep_differences: bool,
    ) -> Result<Value> {
        let before = self.balance("previousBalances")?;
        let after = self.balance("nextBalances")?;
        let (mut debits, mut credits, mut burns) = (0, 0, 0);
        let mut supported = true;
        for r in &self.records {
            let debit = amount(r, "debitAmount")?;
            let credit = amount(r, "creditAmount")?;
            let burn = amount(r, "burnAmount")?;
            add(&mut debits, debit)?;
            add(&mut credits, credit)?;
            add(&mut burns, burn)?;
            supported &= matches!(r["reason"].as_u64(), Some(1 | 4))
                || (r["reason"] == 2 && credit == 0 && debit > 0 && debit == burn);
        }
        // Burn is a separate counter. A debit can already include the burned amount.
        let received = self.incoming.shells;
        let sent = self.outgoing.shells;
        let gap = match (before, after) {
            (None, _) | (_, None) => Some("ACCOUNT_IMAGE_UNAVAILABLE"),
            _ if self.records.is_empty() => Some("SHELL_RECORDS_UNAVAILABLE"),
            _ if !supported => Some("OTHER_ECONOMICS_REASONS"),
            _ if self.unresolved_value => Some("UNRESOLVED_SHELL_TRANSFER"),
            (Some(old), Some(new)) if sum(old, credits, received) == sum(new, debits, sent) => None,
            _ if keep_differences => Some("UNEXPLAINED_BALANCE"),
            (Some(old), Some(new)) => {
                return Err(Problem(
                    4,
                    "OBSERVATION_CONTRADICTION",
                    format!(
                        "Block {block} account {who} changed from {old} to {new} SHELL with {credits} credited, {debits} debited, {received} incoming and {sent} outgoing"
                    ),
                ));
            }
        };
        if let Some(code) = gap {
            gaps.push(json!({"code":code,"block":block,"account":who}));
        }
        let mut row = json!({"account":who,"block":block,"before":before.map(|n|n.to_string()),
            "after":after.map(|n|n.to_string()),"debit":debits.to_string(),"credit":credits.to_string(),
            "burn":burns.to_string(),"netChecked":gap.is_none(),
            "records":self.records.iter().map(|r|&r["ordinal"]).collect::<Vec<_>>()});
        // Show the terms alongside the two images. Without a balance delta
        // the queue still records the value, including any explicit zero.
        if before.is_some()
            && after.is_some()
            && (!self.incoming.queue.is_empty() || !self.outgoing.queue.is_empty())
        {
            row["transfers"] = json!({"incoming":received.to_string(),"outgoing":sent.to_string(),
                "incomingQueue":self.incoming.queue,"outgoingQueue":self.outgoing.queue});
        }
        Ok(row)
    }

    fn credits(&self, block: &str, receiver: &str, gaps: &mut Vec<Value>) -> Result<Value> {
        let (mut reserve, mut attached) = (0, 0);
        for m in &self.deliveries {
            add(&mut reserve, amount(m, "reserveShells")?)?;
            add(&mut attached, shells(array(m, "value")?)?.unwrap_or(0))?;
        }
        let row = self.records.iter().find(|r| r["reason"] == 1);
        let credit = row.map(|r| amount(r, "creditAmount")).transpose()?;
        let burn = row.map(|r| amount(r, "burnAmount")).transpose()?;
        let comparison = match (credit, burn) {
            _ if self.other_inputs > 0 || attached != 0 => "mixed-inputs",
            (None, _) => "unobserved",
            (Some(n), Some(0)) if n == reserve => "equal",
            _ => "different",
        };
        if comparison != "equal" {
            gaps.push(
                json!({"code":"RESERVE_ATTRIBUTION_UNKNOWN","block":block,"account":receiver}),
            );
        }
        Ok(
            json!({"block":block,"receiver":receiver,"messages":self.deliveries.iter()
            .map(|m|&m["messageId"]).collect::<Vec<_>>(),"otherInputs":self.other_inputs,
            "reserveShells":reserve.to_string(),"attachedShells":attached.to_string(),
            "reason1Credit":credit.map(|n|n.to_string()),"reason1Burn":burn.map(|n|n.to_string()),
            "comparison":comparison}),
        )
    }
}

// A refusal is produced in the delivery block. A callback consumed here
// may refer to another block and cannot establish a local failure.
pub(super) fn failed_deliveries(queue: &[Value]) -> Result<BTreeSet<usize>> {
    let mut refused = BTreeSet::new();
    for m in queue {
        if m["location"] != "consumed" && !m["callback"].is_null() && m["callback"]["status"] != 0 {
            refused.insert((
                text(&m["callback"], "cause")?,
                text(m, "destination")?,
                text(m, "source")?,
                text(m, "method")?,
            ));
        }
    }
    let mut failed = BTreeSet::new();
    for (index, m) in queue.iter().enumerate() {
        if m["location"] != "produced"
            && let Some(handler) = m["handler"].as_str()
            && refused.contains(&(
                text(m, "messageId")?,
                text(m, "source")?,
                text(m, "destination")?,
                handler,
            ))
        {
            failed.insert(index);
        }
    }
    Ok(failed)
}

// Each image covers a whole block, including calls to peers outside the selection.
// A produced message changes the sender here. A consumed one arrived from elsewhere.
fn transfers(
    queue: &[Value],
    actors: &BTreeSet<&str>,
    accounts: &mut BTreeMap<String, Account<'_>>,
) -> Result<()> {
    if actors.is_empty() {
        return Ok(());
    }
    let failures = failed_deliveries(queue)?;
    for (index, m) in queue.iter().enumerate() {
        let Some(value) = shells(array(m, "value")?)? else {
            continue;
        };
        let src = text(m, "source")?;
        let dst = text(m, "destination")?;
        if m["location"] != "consumed" && actors.contains(src) {
            let a = accounts.entry(src.to_owned()).or_default();
            a.outgoing.include(index, value)?;
            a.unresolved_value |= value != 0 && !ordinary(m);
        }
        if m["location"] != "produced" && actors.contains(dst) {
            let a = accounts.entry(dst.to_owned()).or_default();
            a.incoming.include(index, value)?;
            // A failed call can return value without crediting its receiver.
            a.unresolved_value |= value != 0 && (!ordinary(m) || failures.contains(&index));
        }
    }
    Ok(())
}

pub(super) fn analyze(history: &Value) -> Result<Value> {
    scoped(history, None, false)
}

// Inspection selects the accounts that actually executed in each block.
// Keep all their block activity when reconciling, including unrelated calls.
pub(super) fn scoped(
    history: &Value,
    scope: Option<&BTreeMap<&str, BTreeSet<&str>>>,
    keep_differences: bool,
) -> Result<Value> {
    let participants = array(&history["source"], "receivers")?;
    let (mut groups, mut balances, mut gaps) = (vec![], vec![], vec![]);
    let mut paired = vec![];
    let mut deliveries = 0;
    for block in array(history, "blockAssertions")? {
        let id = text(block, "blockId")?;
        let mut accounts = BTreeMap::<String, Account>::new();
        let mut actors = BTreeSet::new();
        for update in array(block, "accountUpdates")? {
            accounts.entry(address(update)?).or_default().body = update.get("body");
        }
        for r in array(block, "economicsRecords")? {
            if currency(r)? == SHELL {
                accounts.entry(address(r)?).or_default().records.push(r);
            }
        }
        for row in array(block, "incoming")?
            .iter()
            .filter(|r| r["kind"] == "external")
        {
            accounts
                .entry(text(row, "destination")?.to_owned())
                .or_default()
                .other_inputs += 1;
        }
        let queue = array(block, "queueInternal")?;
        for m in queue {
            if m["location"] == "produced" {
                continue;
            }
            let src = text(m, "source")?;
            let dst = text(m, "destination")?;
            let account = accounts.entry(dst.to_owned()).or_default();
            if ordinary(m)
                && m["sameDapp"] == true
                && src != dst
                && (history["source"]["source"] == "block-window"
                    || participants.contains(&m["source"])
                    || participants.contains(&m["destination"]))
            {
                deliveries += 1;
                account.deliveries.push(m);
                actors.insert(dst);
                // Only a local edge places both endpoints in this block.
                if m["location"] == "same-block" {
                    actors.insert(src);
                }
            } else {
                account.other_inputs += 1;
            }
        }
        if let Some(scope) = scope {
            let Some(selected) = scope.get(id) else {
                continue;
            };
            actors = selected.clone();
        }
        transfers(queue, &actors, &mut accounts)?;
        let mut checked = BTreeSet::new();
        for who in actors {
            let a = accounts.entry(who.to_owned()).or_default();
            let balance = a.reconcile(id, who, &mut gaps, keep_differences)?;
            if balance["netChecked"] == true {
                checked.insert(who);
            }
            balances.push(balance);
            if !a.deliveries.is_empty() {
                groups.push(a.credits(id, who, &mut gaps)?);
            }
        }
        for who in &checked {
            for m in &accounts[*who].deliveries {
                if m["location"] == "same-block" && checked.contains(text(m, "source")?) {
                    paired.push(
                        json!({"block":id,"messageId":m["messageId"],"position":m["position"]}),
                    );
                }
            }
        }
    }
    Ok(
        json!({"scope":"block-totals","currencyId":SHELL,"settlement":"unknown",
        "counts":{"deliveries":deliveries,"receivers":groups.len(),"paired":paired.len(),
            "equalCredits":groups.iter().filter(|g|g["comparison"]=="equal").count(),
            "checkedBalances":balances.iter().filter(|b|b["netChecked"]==true).count(),
            "gaps":gaps.len()},"groups":groups,"balances":balances,"paired":paired,"gaps":gaps}),
    )
}
