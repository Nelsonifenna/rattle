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

fn shells(coins: &[Value]) -> Result<u128> {
    for coin in coins {
        if currency(coin)? == SHELL {
            return amount(coin, "amount");
        }
    }
    Ok(0)
}

#[derive(Default)]
struct Account<'a> {
    body: Option<&'a Value>,
    records: Vec<&'a Value>,
    other_inputs: usize,
    deliveries: Vec<&'a Value>,
}
impl Account<'_> {
    fn balance(&self, which: &str) -> Result<Option<u128>> {
        match self.body.and_then(|body| body[which].as_array()) {
            Some(coins) => Ok(Some(shells(coins)?)),
            None => Ok(None),
        }
    }

    fn reconcile(&self, block: &str, who: &str, gaps: &mut Vec<Value>) -> Result<Value> {
        let before = self.balance("previousBalances")?;
        let after = self.balance("nextBalances")?;
        let (mut debits, mut credits, mut burns) = (0, 0, 0);
        let mut supported = true;
        for r in &self.records {
            add(&mut debits, amount(r, "debitAmount")?)?;
            add(&mut credits, amount(r, "creditAmount")?)?;
            add(&mut burns, amount(r, "burnAmount")?)?;
            supported &= matches!(r["reason"].as_u64(), Some(1 | 4));
        }
        // Compare deltas without adding a debit to a possibly maximal balance.
        // Burn is an independent counter and may already be included in debits.
        let gap = match (before, after) {
            (None, _) | (_, None) => Some("ACCOUNT_IMAGE_UNAVAILABLE"),
            _ if self.records.is_empty() => Some("SHELL_RECORDS_UNAVAILABLE"),
            _ if !supported => Some("OTHER_ECONOMICS_REASONS"),
            (Some(old), Some(new)) => {
                if new.cmp(&old) != credits.cmp(&debits)
                    || new.abs_diff(old) != credits.abs_diff(debits)
                {
                    return Err(Problem(
                        4,
                        "OBSERVATION_CONTRADICTION",
                        format!(
                            "Block {block} account {who} changed from {old} to {new} SHELL with {credits} credited and {debits} debited"
                        ),
                    ));
                }
                None
            }
        };
        if let Some(code) = gap {
            gaps.push(json!({"code":code,"block":block,"account":who}));
        }
        Ok(
            json!({"account":who,"block":block,"before":before.map(|n|n.to_string()),
            "after":after.map(|n|n.to_string()),"debit":debits.to_string(),"credit":credits.to_string(),
            "burn":burns.to_string(),"netChecked":gap.is_none(),
            "records":self.records.iter().map(|r|&r["ordinal"]).collect::<Vec<_>>()}),
        )
    }

    fn credits(&self, block: &str, receiver: &str, gaps: &mut Vec<Value>) -> Result<Value> {
        let (mut reserve, mut attached) = (0, 0);
        for m in &self.deliveries {
            add(&mut reserve, amount(m, "reserveShells")?)?;
            add(&mut attached, shells(array(m, "value")?)?)?;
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

pub(super) fn analyze(history: &Value) -> Result<Value> {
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
        for m in array(block, "queueInternal")? {
            if m["location"] == "produced" {
                continue;
            }
            let src = text(m, "source")?;
            let dst = text(m, "destination")?;
            let account = accounts.entry(dst.to_owned()).or_default();
            if ordinary(m)
                && m["sameDapp"] == true
                && src != dst
                && (participants.contains(&m["source"]) || participants.contains(&m["destination"]))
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
        let mut checked = BTreeSet::new();
        for who in actors {
            let a = accounts.entry(who.to_owned()).or_default();
            let balance = a.reconcile(id, who, &mut gaps)?;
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
