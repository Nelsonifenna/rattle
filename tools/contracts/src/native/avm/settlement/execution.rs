//! Decode the SDK's captured ACMI/ACMO bytes. The local fixture has one output
//! followed by a callback and no event reads, patches or further sends.
use super::*;

pub(super) struct Run {
    pub frame: Frame,
    pub pages: u64,
}

fn stream<'a>(files: &'a Files, name: &str) -> Result<std::str::Lines<'a>> {
    std::str::from_utf8(raw(files, name)?)
        .map(str::lines)
        .map_err(|_| incomplete("Expected an SDK execution stream"))
}

fn vector(frame: &Frame) -> Value {
    json!({"code_hash":frame.hash,"entrypoint":"process_message","input":hex::encode(&frame.input),
        "output":hex::encode(&frame.output),"output_cap":1048576,"result":"ok","trap_class":"none",
        "vm_status":0,"fuel_budget":frame.budget})
}

pub(super) fn replay(files: &Files) -> Result<()> {
    let summary = read(files, "tests.json")?;
    check(
        summary["passed"] == true
            && summary["test_calls"] == 23
            && summary["failed"] == 0
            && summary["failures"] == json!([])
            && summary["rejected_growths"] == 0
            && summary["initial_memory_bytes"] == 65536
            && summary["peak_memory_bytes"] == 131072
            && stream(files, "tests.tsv")?.count() == 23
            && stream(files, "vectors.jsonl")?.count() == 23,
        "Expected all 23 guest executions on replay",
    )
}

pub(super) fn runs(files: &Files, n: usize, code: &str) -> Result<Vec<Run>> {
    let rows = stream(files, &format!("call-{n}.tsv"))?;
    let memory = read(files, &format!("mem-{n}.jsonl"))?;
    let runs = array(&memory, "runs")?;
    // The last four deliveries stop before the receiver enters Wasm.
    let offset = 2 * (n - 1) + (n - 1).min(5);
    let mut repeated = stream(files, "tests.tsv")?.skip(offset);
    let mut inputs = stream(files, "vectors.jsonl")?.skip(offset);
    check(
        memory["complete"] == true
            && runs.len() == rows.clone().count()
            && runs.len() == if n <= 5 { 3 } else { 2 },
        "Execution and memory records differ",
    )?;
    rows.zip(runs)
        .map(|(line, mem)| {
            let frame = Frame::decode(line)?;
            let input = inputs
                .next()
                .ok_or_else(|| incomplete("Missing replay vector"))?;
            check(
                repeated.next() == Some(line) && wire::parse(input.as_bytes())? == vector(&frame),
                "Guest replay, meter or vector differs from the original execution",
            )?;
            let bytes = mem["peak_bytes"]
                .as_u64()
                .ok_or_else(|| incomplete("Missing memory size"))?;
            check(
                frame.hash == code
                    && mem["code_hash"] == code
                    && mem["entrypoint"] == "process_message"
                    && mem["rejected_growths"] == 0
                    && mem["initial_bytes"] == 65536
                    && mem["declared_max_bytes"] == 524288
                    && bytes == 131072,
                "Wrong code, execution mode or memory record",
            )?;
            Ok(Run {
                frame,
                pages: bytes / 65536,
            })
        })
        .collect()
}

impl Run {
    pub fn required(&self) -> Result<u128> {
        resources::required_shells(self.frame.used.into(), self.pages.into(), PAGE, SCALE)
    }

    pub fn guest(&self, id: &str, status: u32) -> Value {
        json!({"message_id":id,"input":hex::encode(&self.frame.input),"output":hex::encode(&self.frame.output),
            "fuel_budget":self.frame.budget,"fuel_used":self.frame.used,"status":status,"pages":self.pages,
            "memory_units":u128::from(self.pages)*PAGE})
    }

    pub fn input(
        &self,
        actor: &Account,
        source: Option<&str>,
        height: u32,
        time: u32,
        budget: u64,
    ) -> Result<&[u8]> {
        let mut i = Cursor(&self.frame.input);
        i.expect(b"ACMI")?;
        check(
            i.id()? == u64::from(height) && i.int()? == time && i.int()? == height,
            "Wrong guest context",
        )?;
        i.expect(&[0x42; 32])?;
        if let Some(src) = source {
            i.expect(&[0; 8])?;
            i.expect(&unhex(src)?)?;
            i.expect(&[0; 32])?;
        } else {
            i.expect(&[1])?;
            i.expect(&[0; 71])?;
            i.expect(&actor.state[..32])?;
        }
        i.expect(&unhex(&actor.address)?)?;
        i.expect(&unhex(SELECTION)?)?;
        i.expect(&[0; 8])?;
        i.expect(&actor.coins())?;
        check(i.chunk()? == actor.state, "Wrong guest prestate")?;
        let wire = i.chunk()?;
        i.expect(&[4, 0, 0, 0, 0, 0, 0, 0])?;
        i.end()?;
        check(
            self.frame.budget == budget && (1..=budget).contains(&self.frame.used),
            "Guest budget or FUEL used",
        )?;
        Ok(wire)
    }

    pub fn output(&self, status: u32, state: &[u8], send: Option<(&str, u8)>) -> Result<()> {
        let mut o = Cursor(&self.frame.output);
        o.expect(b"ACMO")?;
        check(o.int()? == status, "Guest status differs")?;
        if status != 0 {
            o.expect(&[0; 17])?;
        } else {
            o.expect(&[1, 0, 0, 0, 0])?;
            check(
                o.chunk()? == state && o.chunk()?.is_empty(),
                "Guest commit or return differs",
            )?;
            if let Some((dst, op)) = send {
                check(
                    o.int()? == 1 && o.int()? == 0,
                    "Expected one outbound intent",
                )?;
                o.expect(&unhex(dst)?)?;
                check(o.amount()? == 8, "Wrong outbound reserve")?;
                o.expect(&amounts(Some(5)))?;
                check(
                    o.id()? == 1 && o.chunk()? == [op],
                    "Wrong outbound method or operation",
                )?;
                check(
                    o.int()? == 1 && o.int()? == 0 && o.id()? == 2,
                    "Wrong callback request",
                )?;
            } else {
                o.expect(&[0; 8])?;
            }
            o.expect(&[0; 4])?;
        }
        o.end()
    }
}

// This router transfers 5 SHELL and 11 units of ECC 7. A failed delivery
// returns the latter even when its callback handler subsequently fails.
fn amounts(shells: Option<u128>) -> Vec<u8> {
    let Some(value) = shells else {
        return vec![0, 0];
    };
    let mut bytes = 2u16.to_le_bytes().to_vec();
    for (id, amount) in [(2u32, value), (7, 11)] {
        bytes.extend(id.to_le_bytes());
        bytes.extend(amount.to_le_bytes());
    }
    bytes
}

pub(super) fn external(
    bytes: &[u8],
    src: &Account,
    dst: &str,
    op: u8,
    nonce: u64,
    time: u32,
) -> Result<String> {
    let mut m = Cursor(bytes);
    m.expect(&[1, 1, 0, 0])?;
    check(
        m.int()? == 65
            && m.id()? == 0x72a5d456281e371e
            && m.amount()? == 1000
            && m.id()? == nonce
            && m.int()? == time
            && m.int()? == TIME + 3600,
        "Wrong route.send envelope",
    )?;
    m.expect(&unhex(&src.address)?)?;
    m.expect(&src.state[..32])?;
    m.expect(&64u16.to_le_bytes())?;
    m.expect(&[0; 46])?;
    m.expect(&[op])?;
    m.expect(&unhex(dst)?)?;
    m.take(64)?; // The SDK handles signature admission. Only the ID is checked offline.
    m.end()?;
    Ok(blake3::Hasher::new()
        .update(b"AVM_EXTERNAL_MESSAGE_ID")
        .update(bytes)
        .finalize()
        .to_hex()
        .to_string())
}

pub(super) struct Message<'a> {
    pub sender: &'a str,
    pub receiver: &'a str,
    pub lt: u64,
    pub time: u32,
}

impl Message<'_> {
    pub fn request(&self, op: u8) -> Result<Vec<u8>> {
        let mut bytes = self.header(None)?;
        bytes.extend(2u64.to_le_bytes());
        bytes.extend(&amounts(Some(5))[2..]);
        bytes.push(op);
        Ok(bytes)
    }
    pub fn callback(&self, id: &str, status: u32, returned: Option<u128>) -> Result<Vec<u8>> {
        let mut bytes = self.header(Some(returned.is_some()))?;
        bytes.extend(unhex(id)?);
        bytes.extend(unhex(self.sender)?);
        bytes.extend(status.to_le_bytes());
        bytes.extend(&amounts(returned)[2..]);
        Ok(bytes)
    }
    fn header(&self, reply: Option<bool>) -> Result<Vec<u8>> {
        let (kind, count, body, method, reserve, lt, src, dst) = match reply {
            None => (
                4,
                2,
                1u32,
                1u64,
                8u128,
                self.lt + 2,
                self.sender,
                self.receiver,
            ),
            Some(value) => (
                1,
                if value { 2 } else { 0 },
                0,
                2,
                1,
                self.lt + 4,
                self.receiver,
                self.sender,
            ),
        };
        let mut bytes = vec![0, kind, count, 0];
        bytes.extend(body.to_le_bytes());
        bytes.extend(method.to_le_bytes());
        bytes.extend(reserve.to_le_bytes());
        bytes.extend(lt.to_le_bytes());
        bytes.extend(self.time.to_le_bytes());
        bytes.extend([0; 4]);
        bytes.extend(unhex(src)?);
        bytes.extend(unhex(dst)?);
        Ok(bytes)
    }
}

pub(super) fn preview(files: &Files, run: &Run, required: u128) -> Result<()> {
    let mut paid = vector(&run.frame);
    paid["fuel_budget"] = json!(8_000_000);
    paid["fuel_used"] = json!(run.frame.used.to_string());
    paid["memory_payment"] = json!({"reserve_shells":"8","route":"paid","remainder":"callback"});
    let data = read(files, "paid.json")?;
    let preview = &data["memory_payment_preview"];
    let receipts = array(preview, "receipts")?;
    check(
        read(files, "paid.jsonl")? == paid
            && raw(files, "paid.err")?.is_empty()
            && data["passed"] == true
            && data["test_calls"] == 1
            && data["failed"] == 0
            && preview["canonical_effects_committed"] == false
            && preview["payment_failed"] == 0
            && preview["schema"] == "avm.local.memory-payment-preview.v2"
            && preview["wasmtime_profile_hash"]
                == "45879efb998de56e97c7597be3e2589961218f2782429b6daa437f2e457fcd90"
            && receipts.len() == 1
            && receipts[0]["compute_fuel_budget"] == 8_000_000,
        "Expected an uncommitted preview of the same guest input",
    )?;
    let p = &receipts[0]["memory_payment"];
    check(
        p["compute_fuel_used"] == run.frame.used
            && p["pages_at_end"] == run.pages
            && p["memory_page_price"] == 1753
            && p["fuel_per_shell"] == 1_000_000
            && p["page_bytes"] == 65536
            && p["preflight_passed"] == true
            && p["payment_sufficient"] == true
            && p["guest_effects_allowed"] == true
            && p["vm_status"] == 0
            && p["guest_vm_status"] == 0
            && p["route"] == "paid"
            && p["reserve_shells"] == "8"
            && p["remaining_reserve_to"] == "callback"
            && p["memory_fee_units"] == (u128::from(run.pages) * PAGE).to_string()
            && p["total_required_shells"] == required.to_string()
            && p["total_charged_shells"] == required.to_string()
            && p["remaining_reserve_shells"] == (8 - required).to_string(),
        "SDK paid preview and meter disagree",
    )
}
