//! One local same-DApp call in SDK 0.7.7. Rent precedes admission and reserve credit.
use super::{bad, bytes, need};
use crate::{Result, wire};
use serde_json::{Value, json};

#[cfg(test)]
mod tests;

const FREEZE: u64 = 3;
const REJECTION: u128 = 3; // 3,000,000 FUEL at 1,000,000 FUEL per SHELL
const LOCAL_CAP: u128 = 1_031_871_955;
const DELIVERY_FEE: u128 = 1;

fn fields(row: &Value, keys: &[&str]) -> Result<()> {
    if !row
        .as_object()
        .is_some_and(|o| o.len() == keys.len() && keys.iter().all(|k| o.contains_key(*k)))
    {
        return Err(need("complete stand rent fields"));
    }
    Ok(())
}

fn amount(row: &Value, key: &str) -> Result<u128> {
    wire::decimal(&row[key]).ok_or_else(|| need(key))
}

fn sum(a: u128, b: u128) -> Result<u128> {
    a.checked_add(b)
        .ok_or_else(|| need("representable SHELL sum"))
}

struct Account {
    address: [u8; 64],
    before: u128,
    after: u128,
    charged: u128,
}

fn account(v: &Value) -> Result<Account> {
    fields(v, &["address", "before", "after", "charged"])?;
    let address = bytes::<64>(v, "address")?;
    if address[..32] == [0; 32] || address[32..] == [0; 32] {
        return Err(need("nonzero DApp and account IDs"));
    }
    Ok(Account {
        address,
        before: amount(v, "before")?,
        after: amount(v, "after")?,
        charged: amount(v, "charged")?,
    })
}

struct Rent {
    due: u128,
    prior: u128,
    unpaid: u64,
}

fn accrued(storage: &Value) -> Result<u128> {
    let size = amount(storage, "billableBytes")?;
    let elapsed = amount(storage, "elapsedSeconds")?;
    if size == 0 || size > u64::MAX.into() || elapsed > u32::MAX.into() {
        return Err(need("billable bytes and elapsed seconds"));
    }
    // Both factors fit u64. This stand charges one SHELL per byte-second.
    Ok(size * elapsed)
}

fn rent(storage: &Value) -> Result<Rent> {
    fields(
        storage,
        &[
            "billableBytes",
            "elapsedSeconds",
            "debtBefore",
            "debtAfter",
            "unpaidBefore",
            "unpaidAfter",
        ],
    )?;
    let prior = amount(storage, "debtBefore")?;
    let unpaid = storage["unpaidBefore"]
        .as_u64()
        .filter(|n| *n <= FREEZE)
        .ok_or_else(|| need("unpaidBefore"))?;
    if (prior == 0) != (unpaid == 0) {
        return Err(bad("prior storage debt and unpaid count disagree"));
    }
    Ok(Rent {
        due: sum(prior, accrued(storage)?)?,
        prior,
        unpaid,
    })
}

struct Outcome {
    status: u64,
    debt: u128,
    unpaid: u64,
    rent_paid: u128,
    rejection: u128,
    burned: u128,
    returned: u128,
    receiver_after: u128,
    charge: u128,
}

impl Rent {
    fn apply(&self, before: u128, value: u128, reserve: u128, handler: bool) -> Result<Outcome> {
        let funds = sum(before, value)?;
        if funds >= self.due {
            return Ok(Outcome {
                status: 0,
                debt: 0,
                unpaid: 0,
                rent_paid: self.due,
                rejection: 0,
                burned: 0,
                returned: 0,
                receiver_after: sum(funds - self.due, reserve)?,
                charge: self.due,
            });
        }
        if self.unpaid < FREEZE {
            // The delivery receipt records rent only, even when the unused
            // reserve burns on the third miss. A later frozen refusal differs.
            let unpaid = self.unpaid + 1;
            return Ok(Outcome {
                status: if unpaid == FREEZE { 12 } else { 56 },
                debt: self.due - funds,
                unpaid,
                rent_paid: funds,
                rejection: 0,
                burned: if handler { 0 } else { reserve },
                returned: if handler { reserve } else { 0 },
                receiver_after: 0,
                charge: funds,
            });
        }
        // A frozen account keeps its state and debt. A return without a
        // handler can carry value, but cannot carry unused reserve.
        let reserved = reserve.min(REJECTION);
        let taken = value.min(REJECTION - reserved);
        let rejection = reserved + taken;
        let unused = reserve - reserved;
        let burned = if handler { 0 } else { unused };
        Ok(Outcome {
            status: 12,
            debt: self.prior,
            unpaid: FREEZE,
            rent_paid: 0,
            rejection,
            burned,
            returned: sum(value - taken, unused - burned)?,
            receiver_after: before,
            charge: sum(rejection, burned)?,
        })
    }
}

fn guest_fuel(guest: &Value, admitted: bool) -> Result<u128> {
    if !admitted {
        if !guest.is_null() {
            return Err(bad("receiver ran before full rent payment"));
        }
        return Ok(0);
    }
    fields(guest, &["status", "fuel"])?;
    if guest["status"] != 0 {
        return Err(need("successful local guest or pre-Wasm refusal"));
    }
    let used = amount(guest, "fuel")?;
    if !(1..=LOCAL_CAP).contains(&used) {
        return Err(bad("guest meter outside the free local cap"));
    }
    Ok(used)
}

pub(super) fn audit(v: &Value) -> Result<Value> {
    fields(
        v,
        &[
            "schema",
            "profile",
            "sender",
            "senderFees",
            "receiver",
            "storage",
            "value",
            "prepaid",
            "callbackRequested",
            "guest",
            "callback",
        ],
    )?;
    if v["profile"] != "avm-local-stand-0.7.7" {
        return Err(need("SDK 0.7.7 local stand"));
    }
    let sender = account(&v["sender"])?;
    let receiver = account(&v["receiver"])?;
    if sender.address == receiver.address || sender.address[..32] != receiver.address[..32] {
        return Err(need("two distinct accounts in one DApp"));
    }
    let value = amount(v, "value")?;
    let reserve = amount(v, "prepaid")?;
    let handler = super::b(v, "callbackRequested")?;
    let storage = &v["storage"];
    let rent = rent(storage)?;
    let expected = rent.apply(receiver.before, value, reserve, handler)?;
    // The stand can reject the output even when the VM and contract both succeeded.
    let callback = &v["callback"];
    if expected.status == 0 && handler && callback["status"] != 0 {
        return Err(need("successful delivery confirmed by the callback"));
    }
    let fuel = guest_fuel(&v["guest"], expected.status == 0)?;
    if amount(storage, "debtAfter")? != expected.debt
        || storage["unpaidAfter"]
            .as_u64()
            .ok_or_else(|| need("unpaidAfter"))?
            != expected.unpaid
    {
        return Err(bad("storage debt or unpaid count differs"));
    }
    if receiver.after != expected.receiver_after || receiver.charged != expected.charge {
        return Err(bad("receiver balance or delivery charge differs"));
    }
    // The sender has no prior debt. Check its receipt before using it to infer a return.
    let fees = &v["senderFees"];
    fields(fees, &["external", "billableBytes", "elapsedSeconds"])?;
    let external = amount(fees, "external")?;
    if external == 0 {
        return Err(need("positive external fee"));
    }
    let sender_rent = accrued(fees)?;
    let callback_fee = u128::from(handler);
    let fixed = DELIVERY_FEE + callback_fee;
    if sender.charged != sum(sum(external, sender_rent)?, sum(fixed, reserve)?)? {
        return Err(bad("sender fee, rent and reserve differ from receipt"));
    }
    let remaining = sender
        .before
        .checked_sub(sender.charged)
        .and_then(|n| n.checked_sub(value))
        .ok_or_else(|| bad("sender cannot fund the message"))?;
    if sum(remaining, expected.returned)? != sender.after {
        return Err(bad("sender balance differs after the return"));
    }
    if handler {
        fields(callback, &["status", "shells"])?;
        // A successful delivery has no SHELL entry. A failed one can carry
        // an explicit zero when the rejection fee consumed the entire value.
        let matches = if expected.status == 0 {
            callback["shells"].is_null()
        } else {
            amount(callback, "shells")? == expected.returned
        };
        if callback["status"] != expected.status || !matches {
            return Err(bad("callback status or returned SHELL differs"));
        }
    } else if !callback.is_null() {
        return Err(bad("unsolicited callback"));
    }
    Ok(json!({
        "scope":"stand-rent-arithmetic", "resource_execution":"not-established",
        "senderRent":sender_rent.to_string(), "externalFee":external.to_string(),
        "deliveryFee":DELIVERY_FEE.to_string(), "callbackFee":callback_fee.to_string(),
        "rentDue":rent.due.to_string(), "rentPaid":expected.rent_paid.to_string(),
        "rejectionFee":expected.rejection.to_string(), "burnedReserve":expected.burned.to_string(),
        "returned":expected.returned.to_string(), "receiverFuel":fuel.to_string(),
        "expectedStatus":expected.status, "callbackStatus":callback["status"],
        "frozen":expected.unpaid == FREEZE
    }))
}
