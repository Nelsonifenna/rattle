//! Arithmetic on validated block observations, independent of fee attribution.
//! Values and economics records are separate terms. Burns are counters, not a second debit.
use super::*;

#[derive(Default)]
struct Terms {
    before: Option<u128>,
    after: Option<u128>,
    credit: u128,
    reason11_credit: u128,
    debit: u128,
    burn: u128,
    incoming: u128,
    unresolved: bool,
    outgoing: u128,
    records: Vec<Value>,
    transfers: Vec<Value>,
}

fn add(total: &mut u128, n: u128) -> Result<()> {
    *total = total
        .checked_add(n)
        .ok_or_else(|| incomplete("Currency flow exceeds u128"))?;
    Ok(())
}

// The difference of two sums of three u128 terms can need 130 bits.
// Split into decimal limbs before adding so neither side wraps.
fn residual(left: [u128; 3], right: [u128; 3]) -> String {
    const BASE: u128 = 10u128.pow(37);
    let limbs = |terms: [u128; 3]| {
        let low = terms.iter().map(|n| n % BASE).sum::<u128>();
        (
            terms.iter().map(|n| n / BASE).sum::<u128>() + low / BASE,
            low % BASE,
        )
    };
    let (a, b) = (limbs(left), limbs(right));
    let (hi, lo, sign) = if a < b { (b, a, "-") } else { (a, b, "") };
    let upper = hi.0 - lo.0 - u128::from(hi.1 < lo.1);
    let lower = (BASE + hi.1 - lo.1) % BASE;
    if upper == 0 {
        format!("{sign}{lower}")
    } else {
        format!("{sign}{upper}{lower:037}")
    }
}

#[derive(Default)]
struct Account {
    previous: bool,
    next: bool,
    currencies: BTreeMap<u32, Terms>,
}

impl Account {
    fn image(&mut self, body: &Value) -> Result<()> {
        for (key, before) in [("previousBalances", true), ("nextBalances", false)] {
            if body[key].is_null() {
                continue;
            }
            if before {
                self.previous = true;
            } else {
                self.next = true;
            }
            for c in array(body, key)? {
                let t = self.currencies.entry(currency(c)?).or_default();
                let slot = if before { &mut t.before } else { &mut t.after };
                if slot.replace(amount(c, "amount")?).is_some() {
                    return Err(incomplete("Duplicate balance currency"));
                }
            }
        }
        Ok(())
    }

    fn record(&mut self, row: &Value) -> Result<()> {
        let t = self.currencies.entry(currency(row)?).or_default();
        let credit = amount(row, "creditAmount")?;
        add(&mut t.credit, credit)?;
        if row["reason"] == 11 {
            add(&mut t.reason11_credit, credit)?;
        }
        add(&mut t.debit, amount(row, "debitAmount")?)?;
        add(&mut t.burn, amount(row, "burnAmount")?)?;
        t.records
            .push(json!({"ordinal":row["ordinal"],"reason":row["reason"],
            "credit":row["creditAmount"],"debit":row["debitAmount"],"burn":row["burnAmount"]}));
        Ok(())
    }

    fn transfer(&mut self, m: &Value, index: usize, incoming: bool, failed: bool) -> Result<()> {
        for coin in array(m, "value")? {
            let t = self.currencies.entry(currency(coin)?).or_default();
            let bucket = if incoming {
                &mut t.incoming
            } else {
                &mut t.outgoing
            };
            let value = amount(coin, "amount")?;
            add(bucket, value)?;
            t.unresolved |= incoming && failed && value != 0;
            t.transfers
                .push(json!({"messageId":m["messageId"],"queueIndex":index,
                "direction":if incoming{"in"}else{"out"},"amount":coin["amount"]}));
        }
        Ok(())
    }
}

pub(super) fn project(history: &Value, graph: &Value, gaps: &mut Vec<Value>) -> Result<Value> {
    let scope = money::scope(graph)?;
    let mut rows = vec![];
    let mut matched = 0;
    let mut differences = 0;
    let mut missing = 0;
    let mut overlaps = 0;
    let mut unresolved = 0;
    for block in array(history, "blockAssertions")? {
        let id = text(block, "blockId")?;
        let Some(actors) = scope.get(id) else {
            continue;
        };
        let mut accounts: BTreeMap<_, _> =
            actors.iter().map(|&a| (a, Account::default())).collect();
        for update in array(block, "accountUpdates")? {
            if let Some(a) = accounts.get_mut(address(update)?.as_str()) {
                a.image(&update["body"])?;
            }
        }
        for r in array(block, "economicsRecords")? {
            if let Some(a) = accounts.get_mut(address(r)?.as_str()) {
                a.record(r)?;
            }
        }
        // Every transfer affecting an image counts, including unrelated calls.
        let queue = array(block, "queueInternal")?;
        let failed = ledger::failed_deliveries(queue)?;
        for (index, m) in queue.iter().enumerate() {
            for (key, exclude, incoming) in [
                ("source", "consumed", false),
                ("destination", "produced", true),
            ] {
                if m["location"] != exclude
                    && let Some(a) = accounts.get_mut(text(m, key)?)
                {
                    a.transfer(m, index, incoming, failed.contains(&index))?;
                }
            }
        }
        for (account, a) in accounts {
            let complete = a.previous && a.next;
            if !complete {
                missing += 1;
                gaps.push(json!({"code":"ACCOUNT_IMAGE_UNAVAILABLE","block":id,"account":account}));
            }
            // Include SHELL even when both known images omit it.
            let mut currencies = a.currencies;
            currencies.entry(2).or_default();
            for (currency, t) in currencies {
                let old = t.before.unwrap_or(0);
                let new = t.after.unwrap_or(0);
                // Reason 11 can coincide with incoming value. Block totals do
                // not link the credit to a particular message or amount.
                let overlap = t.reason11_credit.min(t.incoming);
                let balance = |shared| {
                    residual(
                        [old, t.credit, t.incoming - shared],
                        [new, t.debit, t.outgoing],
                    )
                };
                let delta = if t.unresolved {
                    unresolved += 1;
                    gaps.push(json!({"code":"UNRESOLVED_INCOMING_VALUE","block":id,
                        "account":account,"currencyId":currency}));
                    None
                } else if !complete {
                    None
                } else if overlap > 0 {
                    overlaps += 1;
                    gaps.push(json!({"code":"POSSIBLE_CREDIT_OVERLAP","block":id,
                        "account":account,"currencyId":currency,"maximumOverlap":overlap.to_string(),
                        "minimumResidual":balance(overlap),"maximumResidual":balance(0)}));
                    None
                } else {
                    Some(balance(0))
                };
                if let Some(value) = &delta {
                    if value == "0" {
                        matched += 1;
                    } else {
                        differences += 1;
                        gaps.push(json!({"code":"UNEXPLAINED_BALANCE","block":id,"account":account,"currencyId":currency,"residual":value}));
                    }
                }
                rows.push(json!({"block":id,"account":account,"currencyId":currency,
                    "before":a.previous.then(||old.to_string()),"after":a.next.then(||new.to_string()),
                    "beforePresent":a.previous.then_some(t.before.is_some()),"afterPresent":a.next.then_some(t.after.is_some()),
                    "credit":t.credit.to_string(),"debit":t.debit.to_string(),"burn":t.burn.to_string(),
                    "incoming":t.incoming.to_string(),"outgoing":t.outgoing.to_string(),
                    "records":t.records,"transfers":t.transfers,"residual":delta}));
            }
        }
    }
    Ok(
        json!({"scope":"whole-account-block","matched":matched,"differences":differences,
        "unresolvedTransfers":unresolved,"possibleOverlaps":overlaps,"missingAccountImages":missing,"rows":rows}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_signed_residual_across_carries() {
        let n = 10u128.pow(37);
        assert_eq!(residual([n, 0, 0], [n - 1, 0, 0]), "1");
        assert_eq!(residual([u128::MAX; 3], [u128::MAX; 3]), "0");
        let sum = "1020847100762815390390123822295304634365";
        assert_eq!(residual([u128::MAX; 3], [0; 3]), sum);
        assert_eq!(residual([0; 3], [u128::MAX; 3]), format!("-{sum}"));
        assert!(add(&mut { u128::MAX }, 1).is_err());
    }

    #[test]
    fn bounds_overlapping_credit_without_assuming_a_message_link() {
        let id = "c".repeat(64);
        let who = format!("{id}:{id}");
        let m = json!({"location":"consumed","destination":who,
            "value":[{"currencyId":3,"amount":"5"}]});
        let graph = json!({"observations":[{"block":"x","message":m}]});
        for (credit, after, lower, upper) in [
            ("5", "5", "0", "5"),
            ("2", "7", "-2", "0"),
            ("9", "11", "-2", "3"),
            ("2", "9", "-4", "-2"),
            ("2", "1", "4", "6"),
        ] {
            let history = json!({"blockAssertions":[{"blockId":"x","queueInternal":[m],
                "accountUpdates":[{"dappId":id,"accountId":id,"body":{"previousBalances":[],
                    "nextBalances":[{"currencyId":3,"amount":after}]}}],
                "economicsRecords":[{"dappId":id,"accountId":id,"currencyId":3,"reason":11,
                    "creditAmount":credit,"debitAmount":"0","burnAmount":"0"}]}]});
            let mut gaps = vec![];
            let r = project(&history, &graph, &mut gaps).unwrap();
            assert_eq!(r["matched"], 1); // SHELL only
            assert_eq!(r["possibleOverlaps"], 1);
            assert!(r["rows"][1]["residual"].is_null());
            assert_eq!(gaps.len(), 1);
            assert_eq!(gaps[0]["code"], "POSSIBLE_CREDIT_OVERLAP");
            assert_eq!(gaps[0]["minimumResidual"], lower);
            assert_eq!(gaps[0]["maximumResidual"], upper);
        }
    }

    #[test]
    fn includes_unrelated_flows_once_and_keeps_currencies_separate() {
        let d = "a".repeat(64);
        let id = "b".repeat(64);
        let a = format!("{d}:{id}");
        let other = format!("{id}:{id}");
        let coin = |currency, amount| json!({"currencyId":currency,"amount":amount});
        let msg = |location, source: &str, destination: &str, amount| {
            json!({
            "location":location,"source":source,"destination":destination,
            "value":[coin(7,amount)],"reserveShells":"999"})
        };
        let selected = msg("produced", &a, &other, "9");
        let graph = json!({"observations":[{"block":"x","message":selected}]});
        let mut h = json!({"blockAssertions":[{"blockId":"x","accountUpdates":[
            {"dappId":d,"accountId":id,"body":{"previousBalances":[coin(0,"0"),coin(7,"12")],
                "nextBalances":[coin(7,"6")]}},
            {"dappId":id,"accountId":id,"body":{"nextBalances":[coin(7,"999")]}}
        ],"economicsRecords":[{"dappId":d,"accountId":id,"currencyId":7,
            "creditAmount":"2","debitAmount":"3","burnAmount":"3","ordinal":0,"reason":4}],
          "queueInternal":[selected,msg("consumed",&other,&a,"4"),msg("same-block",&a,&a,"11"),
            msg("produced",&other,&a,"80"),msg("consumed",&a,&other,"90")]}]});
        let mut gaps = vec![];
        let r = project(&h, &graph, &mut gaps).unwrap();
        assert!(gaps.is_empty());
        assert_eq!(r["matched"], 3);
        let rows = &r["rows"];
        assert_eq!(rows[0]["beforePresent"], true);
        assert_eq!(rows[0]["afterPresent"], false);
        assert_eq!(rows[1]["currencyId"], 2);
        assert_eq!(rows[2]["incoming"], "15");
        assert_eq!(rows[2]["outgoing"], "20");
        assert_eq!(rows[2]["burn"], "3");
        assert_eq!(rows[2]["residual"], "0");
        let body = &mut h["blockAssertions"][0]["accountUpdates"][0]["body"];
        body["nextBalances"] = json!([coin(7, "7"), coin(8, "1")]);
        let changed = project(&h, &graph, &mut gaps).unwrap();
        assert_eq!(changed["differences"], 2);
        assert_eq!(gaps[0]["code"], "UNEXPLAINED_BALANCE");
        assert_eq!(gaps[0]["residual"], "-1");
        assert_eq!(gaps[1]["currencyId"], 8);
        h["blockAssertions"][0]["accountUpdates"][0]["body"]["previousBalances"] = Value::Null;
        gaps.clear();
        let unknown = project(&h, &graph, &mut gaps).unwrap();
        assert_eq!(gaps.len(), 1);
        assert_eq!(unknown["missingAccountImages"], 1);
        assert_eq!(unknown["matched"], 0);
        assert!(unknown["rows"][1]["beforePresent"].is_null());
        assert!(unknown["rows"][1]["residual"].is_null());
    }
}
