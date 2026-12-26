use super::{Coins, SHELL, debit};
use anyhow::{Context, Result, anyhow, ensure};
use avm_account_codec::{AvmAccountData, AvmAccountRecord, AvmAccountRent, encode_and_hash};
use avm_config::AvmExecutionConfig;
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Account {
    pub balances: Coins,
    pub state: String,
    pub last_paid: u32,
    pub transaction_lt: u64,
    #[serde(default)]
    pub debt: u128,
    #[serde(default)]
    pub unpaid: u8,
}

#[derive(Serialize)]
pub struct Image {
    pub bytes: usize,
    pub account_hash: String,
}

impl Account {
    pub fn image(&self, c: &AvmExecutionConfig, selection: &str) -> Result<Image> {
        let record = AvmAccountRecord {
            flags: u8::from(self.unpaid >= c.economics.storage_unpaid_tx_freeze_threshold),
            selected_code_id: hex::decode(selection)?.as_slice().try_into()?,
            extra: self.balances.iter().map(|(&id, &v)| (id, v)).collect(),
            rent: AvmAccountRent {
                storage_unpaid_tx_count: self.unpaid,
                storage_due_payment: self.debt,
                storage_last_paid: None,
            },
            data: AvmAccountData {
                data: hex::decode(&self.state)?,
            },
        };
        let mut bytes = Vec::new();
        let image =
            encode_and_hash(&record, &mut bytes, c).map_err(|e| anyhow!("account: {e:?}"))?;
        Ok(Image {
            bytes: image.canonical_bytes.len(),
            account_hash: hex::encode(image.account_hash),
        })
    }

    pub fn due(&self, c: &AvmExecutionConfig, selection: &str, time: u32) -> Result<u128> {
        let elapsed = time
            .checked_sub(self.last_paid)
            .context("clock moved backwards")?;
        (self.image(c, selection)?.bytes as u128)
            .checked_mul(c.economics.storage_price_per_byte_second)
            .and_then(|v| v.checked_mul(u128::from(elapsed)))
            .and_then(|v| v.checked_add(self.debt))
            .context("rent overflow")
    }

    // Both guests transfer SHELL. Only the router exercises rent shortfalls.
    pub fn storage(
        &mut self,
        c: &AvmExecutionConfig,
        case: &super::Case,
        extra: &mut Coins,
        handler: bool,
    ) -> Result<Storage> {
        let due = self.due(c, &case.selection, case.time)?;
        let limit = c.economics.storage_unpaid_tx_freeze_threshold;
        let transfer = extra.get_mut(&SHELL).context("missing SHELL transfer")?;
        let available = self.balances[&SHELL]
            .checked_add(*transfer)
            .context("balance overflow")?;
        if self.unpaid >= limit {
            ensure!(available < due, "unfreeze unsupported");
            let fee = c
                .economics
                .pre_wasm_rejection_fee_fuel
                .context("missing rejection fee")?
                .get();
            let rejection = u128::from(fee.div_ceil(c.economics.fuel_per_shell));
            *transfer = transfer
                .checked_sub(rejection)
                .context("rejection exceeds transfer")?;
            return Ok(Storage {
                rent: 0,
                rejection,
                status: 12,
            });
        }
        self.transaction_lt = case.lt + 3 + u64::from(handler);
        self.last_paid = case.time;
        if available < due {
            self.balances.insert(SHELL, 0);
            *transfer = 0;
            self.debt = due - available;
            self.unpaid += 1;
            return Ok(Storage {
                rent: available,
                rejection: 0,
                status: if self.unpaid == limit { 12 } else { 56 },
            });
        }
        ensure!(
            due <= self.balances[&SHELL],
            "partial transfer payment unsupported"
        );
        debit(self, SHELL, due)?;
        self.debt = 0;
        self.unpaid = 0;
        Ok(Storage {
            rent: due,
            rejection: 0,
            status: 0,
        })
    }
}

#[derive(Serialize)]
pub struct Storage {
    rent: u128,
    rejection: u128,
    pub status: u32,
}
