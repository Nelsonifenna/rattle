use super::Profile;
use crate::wasm::Inventory;
use crate::{Problem, Result};
use serde_json::{Value, json};

pub fn inspect(inv: &Inventory, bytes: &[u8]) -> Profile {
    let mut out = Profile {
        unverified: vec![
            "acab",
            "descriptor",
            "execution-mode",
            "extra-exports",
            "runtime-profile",
        ],
        wasm_blake3: Some(blake3::hash(bytes).to_hex().to_string()),
        ..Profile::default()
    };
    for import in &inv.imports {
        if import.module != Some("avm") || import.name != "precompile" {
            out.reject(
                "UNSUPPORTED_IMPORT",
                format!("{}.{}", import.module.unwrap_or_default(), import.name),
            );
        } else if import.signature.as_deref() != Some("(i32,i32,i32,i32)->(i32)") {
            out.reject("HOST_SIGNATURE", "avm.precompile");
        }
    }
    if !inv
        .exports
        .iter()
        .any(|e| e.kind == "memory" && e.name == "memory")
    {
        out.reject("MISSING_EXPORT", "memory");
    }
    for (name, signature) in [
        ("avm_guest_alloc", "(i32)->(i32)"),
        ("avm_guest_free", "(i32,i32)->()"),
        ("init", "(i32,i32)->(i64)"),
        ("process_message", "(i32,i32)->(i64)"),
        ("process_batch", "(i32,i32)->(i64)"),
    ] {
        match inv.exports.iter().find(|e| e.name == name) {
            None if name == "process_batch" => (),
            None => out.reject("MISSING_EXPORT", name),
            Some(e) if e.signature.as_deref() != Some(signature) => {
                out.reject("EXPORT_SIGNATURE", name)
            }
            Some(_) if !name.starts_with("avm_guest_") => out.entrypoints.push(name.into()),
            _ => (),
        }
    }
    out
}

fn malformed() -> Problem {
    Problem(
        5,
        "malformed",
        "Invalid account framing or inconsistent fields".into(),
    )
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (part, rest) = self.0.split_at_checked(n).ok_or_else(malformed)?;
        self.0 = rest;
        Ok(part)
    }

    fn fixed<const N: usize>(&mut self) -> Result<[u8; N]> {
        self.take(N)?.try_into().map_err(|_| malformed())
    }

    fn len(&mut self) -> Result<usize> {
        usize::try_from(u64::from_le_bytes(self.fixed()?)).map_err(|_| malformed())
    }

    fn optional<const N: usize>(&mut self) -> Result<Option<[u8; N]>> {
        match self.fixed()? {
            [0] => Ok(None),
            [1] => Ok(Some(self.fixed()?)),
            _ => Err(malformed()),
        }
    }

    fn big_endian(&mut self, width: usize) -> Result<usize> {
        self.take(width)?.iter().try_fold(0usize, |n, &b| {
            n.checked_mul(256)
                .and_then(|v| v.checked_add(b as usize))
                .ok_or_else(malformed)
        })
    }

    // Only classify the envelope. Neither cells nor the optional CRC are authenticated here.
    fn native(mut self) -> Result<Value> {
        let [flags, offset] = self.fixed()?;
        let width = (flags & 7) as usize;
        let offset = offset as usize;
        if flags & 0x18 != 0 || !(1..=4).contains(&width) || !(1..=8).contains(&offset) {
            return Err(malformed());
        }
        let cells = self.big_endian(width)?;
        let roots = self.big_endian(width)?;
        let absent = self.big_endian(width)?;
        let bytes = self.big_endian(offset)?;
        let root = self.big_endian(width)?;
        if roots != 1 || absent != 0 || root >= cells || bytes / 2 < cells {
            return Err(malformed());
        }
        if flags & 0x80 != 0 {
            self.take(cells.checked_mul(offset).ok_or_else(malformed)?)?;
        }
        self.take(bytes)?;
        if flags & 0x40 != 0 {
            self.take(4)?;
        }
        if !self.0.is_empty() {
            return Err(malformed());
        }
        Ok(json!({"state": "native", "route": "acki-tvm", "scope": "envelope-only"}))
    }
}

pub fn readback(bytes: &[u8], expected: &str) -> Result<Value> {
    let mut reader = Reader(bytes);
    match reader.fixed()? {
        [0xb5, 0xee, 0x9c, 0x72] => return reader.native(),
        [2, 0, 0, 0] => (),
        _ => return Err(malformed()),
    }
    let account_hash = hex::encode(reader.take(32)?);
    let account_id = hex::encode(reader.take(32)?);
    if account_id != expected {
        return Err(Problem(
            5,
            "ACCOUNT_ID_MISMATCH",
            "Payload belongs to a different account".into(),
        ));
    }
    let storage_bytes = u32::from_le_bytes(reader.fixed()?);
    let last_paid = u32::from_le_bytes(reader.fixed()?);
    let due = reader
        .optional()?
        .map(|n| u128::from_le_bytes(n).to_string());
    let lt = u64::from_le_bytes(reader.fixed()?);
    let count = reader.len()?;
    if count > reader.0.len() / 20 {
        return Err(malformed());
    }
    if count > 4096 {
        return Err(Problem(
            5,
            "BALANCE_LIMIT",
            "More than 4096 ECC balances".into(),
        ));
    }
    let mut balances = vec![];
    let mut previous = None;
    for _ in 0..count {
        let id = u32::from_le_bytes(reader.fixed()?);
        if previous.is_some_and(|last| id <= last) {
            return Err(malformed());
        }
        previous = Some(id);
        let amount = u128::from_le_bytes(reader.fixed()?);
        balances.push(json!({"ecc": id.to_string(), "amount": amount.to_string()}));
    }
    let init_hash = reader.optional::<32>()?;
    let (state, frozen) = match u32::from_le_bytes(reader.fixed()?) {
        0 => ("no_code", None),
        1 => ("active", None),
        2 => ("frozen", Some(hex::encode(reader.take(32)?))),
        _ => return Err(malformed()),
    };
    let code = reader.optional::<32>()?;
    let data_hash = reader.optional::<32>()?.ok_or_else(malformed)?;
    if init_hash != code || (state != "no_code") != code.is_some() || reader.fixed()? != [1] {
        return Err(malformed());
    }
    let size = reader.len()?;
    let data = reader.take(size)?;
    if !reader.0.is_empty() {
        return Err(malformed());
    }
    if blake3::hash(data).as_bytes() != &data_hash {
        return Err(Problem(
            5,
            "data_hash_mismatch",
            "Stored BLAKE3 differs from data".into(),
        ));
    }
    Ok(json!({
        "state": state, "route": "acki-avm-v2", "accountId": account_id, "accountHash": account_hash,
        "storageBytes": storage_bytes.to_string(), "lastPaid": last_paid.to_string(), "storageDue": due,
        "lastTransLt": lt.to_string(), "balances": balances, "frozenHash": frozen,
        "codeHash": code.map(hex::encode), "dataHash": hex::encode(data_hash), "dataBytes": size.to_string(),
    }))
}
