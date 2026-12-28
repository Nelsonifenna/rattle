//! Decode the pinned stand's combined execution stream. Treat every length as untrusted.
use super::*;
use std::collections::BTreeMap;

pub(super) struct Cursor<'a>(pub &'a [u8]);
impl<'a> Cursor<'a> {
    pub fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (head, rest) = self
            .0
            .split_at_checked(n)
            .ok_or_else(|| incomplete("Truncated AVM frame"))?;
        self.0 = rest;
        Ok(head)
    }
    pub fn expect(&mut self, bytes: &[u8]) -> Result<()> {
        check(self.take(bytes.len())? == bytes, "AVM frame field differs")
    }
    pub fn end(self) -> Result<()> {
        check(self.0.is_empty(), "Unexpected AVM frame suffix")
    }
    pub fn word<const N: usize>(&mut self) -> Result<[u8; N]> {
        self.take(N)?
            .try_into()
            .map_err(|_| incomplete("Short AVM word"))
    }
    pub fn int(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.word()?))
    }
    pub fn id(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.word()?))
    }
    pub fn amount(&mut self) -> Result<u128> {
        Ok(u128::from_le_bytes(self.word()?))
    }
    pub fn chunk(&mut self) -> Result<&'a [u8]> {
        let n = self.int()?;
        self.take(n as usize)
    }
}

pub(super) struct Action<'a> {
    pub sender: Option<&'a Actor>,
    pub dest: &'a Actor,
    pub method: u64,
    pub body: &'a [u8],
    pub callback: Option<u64>,
    pub cause: Option<&'a Value>,
}
impl Action<'_> {
    fn budget(&self) -> u64 {
        if self.sender.is_none() {
            1_000_000_000
        } else if self.cause.is_some() {
            1_000_000
        } else {
            8_000_000
        }
    }
    fn message(&self, bytes: &[u8], owner: &[u8], receipt: &Value) -> Result<()> {
        let mut m = Cursor(bytes);
        let mut h = blake3::Hasher::new();
        if self.sender.is_none() {
            h.update(b"AVM_EXTERNAL_MESSAGE_ID");
        }
        check(
            h.update(bytes).finalize().to_hex().as_str() == text(receipt, "message_id")?,
            "Message ID differs from canonical bytes",
        )?;
        let flags = match (self.sender.is_some(), self.callback, self.cause) {
            (false, None, None) => [1, 1, 0, 0],
            (true, Some(_), None) => [0, 4, 0, 0],
            (true, None, Some(_)) => [0, 1, 0, 0],
            (true, None, None) => [0; 4],
            _ => return Err(bad("Invalid message kind")),
        };
        m.expect(&flags)?;
        check(
            m.int()? as usize == self.body.len()
                && m.id()? == self.method
                && m.amount()? == u128::from(self.budget() / 1_000_000),
            "Body length, method or fee",
        )?;
        check(
            m.id()? != 0 && m.int()? == 1800000000,
            "Missing nonce or creation time",
        )?;
        if let Some(sender) = self.sender {
            m.expect(&[0; 4])?;
            m.expect(&sender.address)?;
            m.expect(&self.dest.address)?;
            if let Some(handler) = self.callback {
                m.expect(&handler.to_le_bytes())?;
            }
            if let Some(cause) = self.cause {
                m.expect(&unhex(text(cause, "message_id")?)?)?;
                m.expect(&self.dest.address)?;
                m.expect(&[0; 4])?;
            }
            m.expect(self.body)?;
        } else {
            m.expect(&1800003600u32.to_le_bytes())?;
            m.expect(&self.dest.address)?;
            m.expect(owner)?;
            m.expect(&64u16.to_le_bytes())?;
            m.expect(&[0; 46])?;
            m.expect(self.body)?;
            m.take(64)?;
        }
        m.end()
    }
    fn outbound(&self, m: &mut Cursor<'_>) -> Result<()> {
        m.expect(&1u32.to_le_bytes())?;
        m.expect(&[0; 4])?;
        m.expect(&self.dest.address)?;
        m.expect(&8u128.to_le_bytes())?;
        m.expect(&[0; 2])?;
        m.expect(&self.method.to_le_bytes())?;
        check(m.chunk()? == self.body, "Wrong outbound payload")?;
        if let Some(handler) = self.callback {
            m.expect(&1u32.to_le_bytes())?;
            m.expect(&[0; 4])?;
            m.expect(&handler.to_le_bytes())?;
        } else {
            m.expect(&[0; 4])?;
        }
        Ok(())
    }
}

pub(super) struct Frame {
    pub output: Vec<u8>,
    pub(super) input: Vec<u8>,
    pub(super) hash: String,
    pub(super) budget: u64,
    pub used: u64,
}
impl Frame {
    pub fn decode(line: &str) -> Result<Self> {
        let mut fields = BTreeMap::new();
        for field in line.split('\t') {
            let (k, v) = field
                .split_once('=')
                .ok_or_else(|| incomplete("Malformed executor row"))?;
            check(fields.insert(k, v).is_none(), "Duplicate executor field")?;
        }
        let get = |key: &str| {
            fields
                .get(key)
                .copied()
                .ok_or_else(|| incomplete(format!("Missing {key}")))
        };
        let number = |key: &str| -> Result<u64> {
            get(key)?.parse().map_err(|_| bad("Invalid executor meter"))
        };
        check(
            fields.len() == 10
                && get("result")? == "ok"
                && get("vm_status")? == "0"
                && get("trap_class")? == "none"
                && get("entrypoint")? == "process_message"
                && number("output_cap")? == 1048576,
            "Executor failed or changed",
        )?;
        Ok(Self {
            output: unhex(get("output")?)?,
            input: unhex(get("input")?)?,
            hash: get("code_hash")?.into(),
            budget: number("fuel_budget")?,
            used: number("fuel_used")?,
        })
    }
    pub fn verify(
        &self,
        owner: &[u8],
        receipt: &Value,
        prior: &[u8],
        action: &Action,
    ) -> Result<()> {
        let mut i = Cursor(&self.input);
        i.expect(b"ACMI")?;
        let height = i.id()?;
        check(
            height == receipt["height"] && i.int()? == 1800000000 && u64::from(i.int()?) == height,
            "ACMI clock or height",
        )?;
        i.expect(&[0x42; 32])?;
        if let Some(src) = action.sender {
            i.expect(&[0; 8])?;
            i.expect(&src.address)?;
            i.expect(&[0; 32])?;
        } else {
            i.expect(&[1])?;
            i.expect(&[0; 71])?;
            i.expect(owner)?;
        }
        i.expect(&action.dest.address)?;
        i.expect(&action.dest.selection)?;
        i.expect(&[0; 8])?;
        i.expect(&[1, 0, 2, 0, 0, 0])?;
        check(
            i.amount()? > 0 && i.chunk()? == prior,
            "Wrong prestate or missing SHELL balance",
        )?;
        action.message(i.chunk()?, owner, receipt)?;
        i.expect(&[4, 0, 0, 0, 0, 0, 0, 0])?;
        i.end()?;
        check(
            action.dest.code == self.hash
                && self.budget == action.budget()
                && (1..=self.budget).contains(&self.used),
            "Wrong code or meter",
        )
    }
    pub fn committed(&self, reply: &[u8], outbound: Option<&Action>) -> Result<Vec<u8>> {
        let mut o = Cursor(&self.output);
        o.expect(b"ACMO")?;
        o.expect(&[0, 0, 0, 0, 1, 0, 0, 0, 0])?;
        let state = o.chunk()?.to_vec();
        check(o.chunk()? == reply, "Unexpected callback result")?;
        if let Some(action) = outbound {
            action.outbound(&mut o)?
        } else {
            o.expect(&[0; 8])?;
        }
        o.expect(&[0; 4])?;
        o.end()?;
        Ok(state)
    }
    pub fn rejected(&self) -> Result<()> {
        let mut o = Cursor(&self.output);
        o.expect(b"ACMO")?;
        o.expect(&1500u32.to_le_bytes())?;
        o.expect(&[0; 17])?;
        o.end()
    }
}
