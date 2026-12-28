use super::*;

#[derive(Clone)]
pub(super) struct Account {
    pub address: String,
    pub state: [u8; 48],
    pub shells: u128,
    pub ecc: Option<u128>,
    pub lt: u64,
    pub last_paid: u32,
    pub debt: u128,
    pub unpaid: u8,
}

impl Account {
    pub(super) fn address(&self) -> Result<String> {
        check(
            self.address.len() == 128
                && self
                    .address
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
            "Invalid account address",
        )?;
        Ok(format!("{}:{}", &self.address[..64], &self.address[64..]))
    }

    fn extra(&self) -> Vec<(u32, u128)> {
        let mut entries = vec![(2, self.shells)];
        if let Some(ecc) = self.ecc {
            entries.push((7, ecc));
        }
        entries
    }

    fn canonical(&self) -> Result<Vec<u8>> {
        let selection = unhex(SELECTION)?;
        let selected: [u8; 32] = selection
            .as_slice()
            .try_into()
            .map_err(|_| bad("Invalid selected code id"))?;
        let entries = self.extra();
        let mut out = Vec::with_capacity(1 + 32 + 2 + entries.len() * 20 + 24 + self.state.len());
        let has_rent_debt = self.unpaid != 0 || self.debt != 0;
        let frozen = u8::from(self.unpaid >= 3);
        out.push(frozen | if has_rent_debt { 0x04 } else { 0 });
        out.extend_from_slice(&selected);
        out.extend_from_slice(&self.coins());
        if has_rent_debt {
            out.push(self.unpaid);
            let mut debt = self.debt;
            loop {
                let mut byte = (debt & 0x7f) as u8;
                debt >>= 7;
                if debt != 0 {
                    byte |= 0x80;
                }
                out.push(byte);
                if debt == 0 {
                    break;
                }
            }
        }
        out.extend_from_slice(&(self.state.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.state);
        Ok(out)
    }

    pub fn coins(&self) -> Vec<u8> {
        let entries = self.extra();
        let mut out = Vec::with_capacity(2 + entries.len() * 20);
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        for (id, amount) in entries {
            out.extend_from_slice(&id.to_le_bytes());
            out.extend_from_slice(&amount.to_le_bytes());
        }
        out
    }

    pub fn image(&self) -> Result<Value> {
        let bytes = self.canonical()?;
        Ok(json!({
            "bytes": bytes.len(),
            "account_hash": blake3::hash(&bytes).to_hex().to_string(),
        }))
    }

    pub fn model(&self) -> Value {
        let mut balances = serde_json::Map::new();
        balances.insert("2".into(), json!(self.shells));
        if let Some(ecc) = self.ecc {
            balances.insert("7".into(), json!(ecc));
        }
        json!({
            "balances": Value::Object(balances),
            "debt": self.debt,
            "last_paid": self.last_paid,
            "state": hex::encode(self.state),
            "transaction_lt": self.lt,
            "unpaid": self.unpaid,
        })
    }

    pub fn meta(&self) -> Result<Value> {
        let image = self.image()?;
        Ok(json!({
            "account_hash": image["account_hash"],
            "address": self.address()?,
            "canonical_byte_length": image["bytes"],
            "storage_due_payment": self.debt.to_string(),
            "storage_last_paid": self.last_paid,
            "storage_unpaid_tx_count": self.unpaid,
            "transaction_lt": self.lt,
        }))
    }

    pub fn cut(&self) -> Result<Value> {
        let image = self.image()?;
        let raw_state = hex::encode(self.state);
        let mut balances = serde_json::Map::new();
        balances.insert("2".into(), json!(self.shells.to_string()));
        if let Some(ecc) = self.ecc {
            balances.insert("7".into(), json!(ecc.to_string()));
        }
        Ok(json!({
            "abi_hash": ABI,
            "account_hash": image["account_hash"],
            "address": self.address()?,
            "balances": Value::Object(balances),
            "command": "inspect",
            "raw_state": raw_state.clone(),
            "selected_code_id": SELECTION,
            "state": format!("0x{raw_state}"),
            "state_decode_error": Value::Null,
            "status": "ok",
        }))
    }
}
