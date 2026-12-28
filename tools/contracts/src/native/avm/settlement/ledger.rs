//! The pinned fixture fixes the initial funds, eight-unit reserve and 5/11
//! transfer. All later balances come from those inputs, never from a saved verdict.
use super::*;

fn bind(files: &Files, first: &Value) -> Result<([Account; 3], String)> {
    check(
        digest(raw(files, "SHA256SUMS")?) == SDK_SUMS
            && digest(raw(files, "wasmtime-release-profile.v1")?) == PROFILE,
        "Unexpected SDK manifest or Wasmtime profile",
    )?;
    let provenance = std::str::from_utf8(raw(files, "avm-build-provenance.txt")?)
        .map_err(|_| incomplete("Malformed build provenance"))?;
    check(
        provenance.starts_with("rustc 1.99.1 ")
            && [
                "target: wasm32-unknown-unknown",
                "locked: true",
                "artifact_purpose: deployment",
                "memory_maximum_bytes: 524288",
                "initial_memory_bytes: 65536",
            ]
            .iter()
            .all(|line| provenance.lines().any(|s| s == *line)),
        "Expected the locked routing guest build",
    )?;
    let (wasm, acab, desc) = (
        raw(files, "contract.wasm")?,
        raw(files, "contract.acab")?,
        raw(files, "contract.descriptor")?,
    );
    let triple = binding::avm(wasm, acab, desc)?;
    check(
        digest(wasm) == WASM
            && triple["acabAvmAbiBlake3"] == ABI
            && triple["descriptorBlake3"]
                == "ddf3cb7d0401293e9a2ba989fab14ecb2f93645602c03d56e7ae84e3485c4c82",
        "Expected the SDK 0.7.7 routing fixture",
    )?;
    let code = text(&triple, "wasmBlake3")?;
    let quote = read(files, "quote.json")?;
    let peer = read(files, "remote-quote.json")?;
    let package = text(&quote, "package_id")?;
    let selection = format!(
        "{SELECTION}{package}{code}{}{}00",
        text(&triple, "descriptorBlake3")?,
        hex::encode(desc)
    );
    check(
        array(first, "registry_entries")?
            .iter()
            .filter(|r| r["key"] == format!("02{SELECTION}"))
            .map(|r| &r["value"])
            .eq([&json!(selection)])
            && first["code_blobs"] == json!([{"hash":code,"byte_length":wasm.len()}])
            && first["abi_blobs"] == json!([{"hash":ABI,"byte_length":acab.len()}]),
        "Registry selection does not bind the supplied triple",
    )?;
    let root = |q: &Value| -> Result<String> {
        let (d, a) = text(q, "address")?
            .split_once(':')
            .ok_or_else(|| incomplete("Incomplete address"))?;
        check(
            d == a
                && d.len() == 64
                && unhex(d)? != [0; 32]
                && q["quoted"] == true
                && q["selected_code_id"] == SELECTION
                && q["package_id"] == package,
            "Wrong deploy quote",
        )?;
        Ok(d.to_owned())
    };
    let a = root(&quote)?;
    let b = root(&peer)?;
    check(a != b, "Expected different DApps")?;
    let owner = unhex(text(&first["identities"], "developer")?)?;
    check(owner.len() == 32, "Wrong developer ID")?;
    let mut state = [0; 48];
    state[..32].copy_from_slice(&owner);
    let make = |address, shells, ecc, lt| Account {
        address,
        state,
        shells,
        ecc,
        lt,
        last_paid: TIME,
        debt: 0,
        unpaid: 0,
    };
    Ok((
        [
            make(format!("{a}{a}"), 1_996_988, Some(200), 6),
            make(format!("{a}{b}"), 19_990, None, 7),
            make(format!("{b}{b}"), 18_989, None, 4),
        ],
        code.into(),
    ))
}

fn snapshots(files: &Files, cmp: &mut Comparison, j: &Value, actors: &[Account; 3]) -> Result<()> {
    let n = cmp.step;
    let path = format!("journal-{n}.json");
    let mut metadata = vec![];
    for (role, account) in ROLES.iter().zip(actors) {
        let file = format!("{role}-{n}.json");
        cmp.same(&file, "", &account.cut()?, &read(files, &file)?);
        metadata.push(account.meta()?);
    }
    metadata.sort_by(|x, y| x["address"].as_str().cmp(&y["address"].as_str()));
    cmp.same(&path, "/accounts", &json!(metadata), &j["accounts"]);
    let receipts = array(j, "receipts")?;
    let tail = receipts
        .last()
        .ok_or_else(|| incomplete("Empty stand journal"))?;
    for (i, receipt) in receipts
        .iter()
        .enumerate()
        .skip(if n == 0 { 0 } else { 4 + (n - 1) * 3 })
    {
        for field in ["message_id", "account_state_root", "registry_root"] {
            let value = text(receipt, field)?;
            check(
                value.len() == 64
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
                "Expected SDK message and root hashes",
            )?;
        }
        if n == 0 {
            let fees = [3011, 1011, 1001, 10];
            let charge = fees.get(i).ok_or_else(|| bad("Extra opening receipt"))?;
            let total: u32 = fees[..=i].iter().sum();
            check(
                receipt["height"] == i + 1
                    && wire::decimal(&receipt["charged_shells"]) == Some(u128::from(*charge))
                    && wire::decimal(&receipt["cumulative_fee_shells"]) == Some(u128::from(total)),
                "Opening SDK fees differ",
            )?;
        }
    }
    for k in [
        "account_state_root",
        "registry_root",
        "height",
        "cumulative_fee_shells",
    ] {
        cmp.same(&path, &format!("/{k}"), &tail[k], &j[k]);
    }
    check(
        j["status"] == "ok"
            && j["command"] == "inspect"
            && j["config_hash"] == CONFIG
            && j["local_config"]["fuel_per_shell"] == 1_000_000
            && j["local_config"]["max_message_execution_fuel"] == CAP
            && j["local_config"]["storage_price_per_byte_second"] == "1"
            && j["local_config"]["storage_unpaid_tx_freeze_threshold"] == 3
            && j["local_config"]["storage_unfreeze_requires_full_due_payment"] == true
            && j["queue"] == json!({"message_count":0,"byte_count":0})
            && receipts.len() == 4 + n * 3
            && j["height"] == receipts.len()
            && j["accepted_input_count"] == receipts.len(),
        "Expected complete SDK journal and empty queue",
    )
}

fn rent(account: &Account, now: u32) -> Result<u128> {
    let bytes = account.image()?["bytes"]
        .as_u64()
        .ok_or_else(|| incomplete("Missing account size"))?;
    Ok(u128::from(bytes) * u128::from(now - account.last_paid) + account.debt)
}

struct Delivery {
    status: u32,
    rent: u128,
    rejection: u128,
    transfer: u128,
}

fn storage(dst: &mut Account, now: u32, lt: u64) -> Result<Delivery> {
    let due = rent(dst, now)?;
    let funds = dst.shells + 5;
    if dst.unpaid >= 3 {
        check(funds < due, "Unexpected unfreeze")?;
        return Ok(Delivery {
            status: 12,
            rent: 0,
            rejection: 3,
            transfer: 5,
        });
    }
    dst.lt = lt + 4;
    dst.last_paid = now;
    if funds < due {
        dst.debt = due - funds;
        dst.shells = 0;
        dst.unpaid += 1;
        return Ok(Delivery {
            status: if dst.unpaid == 3 { 12 } else { 56 },
            rent: funds,
            rejection: 0,
            transfer: 0,
        });
    }
    check(due == 0, "Unexpected rent in an admitted fixture call")?;
    Ok(Delivery {
        status: 0,
        rent: 0,
        rejection: 0,
        transfer: 5,
    })
}

fn receipts(
    previous: &Value,
    j: &Value,
    ids: [&str; 3],
    charges: [u128; 3],
    cmp: &mut Comparison,
) -> Result<()> {
    let n = cmp.step;
    let path = format!("journal-{n}.json");
    let before = array(previous, "receipts")?;
    let next = array(j, "receipts")?;
    check(next.len() == before.len() + 3, "Missing stand receipt")?;
    check(
        &next[..before.len()] == before,
        "SDK receipt prefix changed",
    )?;
    let mut total = wire::decimal(&previous["cumulative_fee_shells"])
        .ok_or_else(|| incomplete("Missing fees"))?;
    for (i, (id, charge)) in ids.into_iter().zip(charges).enumerate() {
        let k = before.len() + i;
        let receipt = &next[k];
        total = total
            .checked_add(charge)
            .ok_or_else(|| incomplete("SDK fee overflow"))?;
        for (field, want) in [
            ("height", json!(k + 1)),
            ("message_id", json!(id)),
            ("charged_shells", json!(charge.to_string())),
            ("cumulative_fee_shells", json!(total.to_string())),
        ] {
            cmp.same(
                &path,
                &format!("/receipts/{k}/{field}"),
                &want,
                &receipt[field],
            );
        }
    }
    Ok(())
}

pub(super) fn reconcile(
    files: &Files,
    model: bool,
    cmp: &mut Comparison,
    calls: &mut Vec<Value>,
) -> Result<()> {
    let mut prior = journal(files, 0)?;
    execution::replay(files)?;
    let (mut actors, code) = bind(files, &prior)?;
    snapshots(files, cmp, &prior, &actors)?;
    let mut router = if model {
        Some(router::Pair::load(files, &actors, cmp)?)
    } else {
        None
    };
    for n in 1..=9 {
        cmp.step = n;
        let j = journal(files, n)?;
        let mut row = step(files, &mut actors, &code, &prior, &j, cmp)?;
        snapshots(files, cmp, &j, &actors)?;
        if let Some(pair) = router.as_mut() {
            pair.compare(&mut row, &actors, cmp)?;
        }
        calls.push(row.report);
        prior = j;
    }
    // The opening cut is step 0. A replay-only mismatch follows all nine
    // calls and leaves their checked prefix intact.
    cmp.step = 10;
    let replay = read(files, "replay.json")?;
    for k in [
        "account_state_root",
        "registry_root",
        "cumulative_fee_shells",
        "accepted_input_count",
    ] {
        cmp.same("replay.json", &format!("/{k}"), &prior[k], &replay[k]);
    }
    check(
        replay["status"] == "ok" && replay["command"] == "replay" && replay["receipt_count"] == 31,
        "SDK replay failed",
    )?;
    Ok(())
}

pub(super) struct Step {
    pub report: Value,
    pub model: Value,
    pub external: String,
}

fn step(
    files: &Files,
    actors: &mut [Account; 3],
    code: &str,
    prior: &Value,
    j: &Value,
    cmp: &mut Comparison,
) -> Result<Step> {
    let n = cmp.step;
    let op = match n {
        3..=5 => (n - 1) as u8,
        _ => 1,
    };
    let now = if n <= 5 { TIME } else { TIME + 1000 + n as u32 };
    let lt = 7 + 5 * (n as u64 - 1);
    let nonce = n as u64 + 2;
    let height = 5 + 3 * (n as u32 - 1);
    let free = n == 1;
    let [src, local, remote] = actors;
    let dst = if free { local } else { remote };
    let src_before = src.clone();
    let dst_before = dst.clone();
    let activity = execution::Message {
        sender: &src_before.address,
        receiver: &dst_before.address,
        lt,
        time: now,
    };
    let frames = execution::runs(files, n, code)?;
    let [origin, middle @ .., handler] = frames.as_slice() else {
        return Err(incomplete("Missing send or callback execution"));
    };
    let sender_rent = rent(src, now)?;
    src.shells -= sender_rent + 1000 + 1;
    src.last_paid = now;
    src.lt = lt + 2;
    let wire = origin.input(src, None, height, now, 1_000_000_000)?;
    let external = execution::external(wire, src, &dst.address, op, nonce, now)?;
    check(
        origin.required()? <= 1000 && handler.required()? <= 1,
        "Sender or callback exceeds its budget",
    )?;
    src.state[32] = op;
    src.state[33] += 1;
    origin.output(0, &src.state, Some((&dst.address, op)))?;
    let request = activity.request(op)?;
    let id = blake3::hash(&request).to_hex().to_string();
    let delivery_fee = u128::from(!free);
    src.shells -= 5 + 8 + 1 + delivery_fee;
    src.ecc = Some(
        src.ecc
            .and_then(|n| n.checked_sub(11))
            .ok_or_else(|| bad("SHELL sender lacks ECC 7"))?,
    );
    let enqueued = src.model();
    let delivery = storage(dst, now, lt)?;
    let mut guests = vec![origin.guest(&external, 0)];
    let (status, charged, meter) = if delivery.status == 0 {
        let [receiver] = middle else {
            return Err(incomplete("Expected one receiver execution"));
        };
        let mut pending = dst.clone();
        pending.shells += 5;
        pending.ecc = Some(pending.ecc.unwrap_or(0) + 11);
        let budget = if free { CAP } else { 8_000_000 };
        check(
            receiver.input(&pending, Some(&src.address), height + 1, now, budget)? == request,
            "Delivery differs from outbound intent",
        )?;
        let status = if matches!(op, 2 | 4) { 1601 } else { 0 };
        pending.state[34] += 1;
        receiver.output(status, &pending.state, None)?;
        let required = receiver.required()?;
        check(required <= 8, "Insufficient paid reserve for this fixture")?;
        let charged = if free { 0 } else { required };
        if free {
            execution::preview(files, receiver, required)?;
        }
        if status == 0 {
            pending.shells += 8 - charged;
            *dst = pending;
        }
        guests.push(receiver.guest(&id, status));
        (
            status,
            charged,
            json!({"budget":budget,"used":receiver.frame.used,"pages":receiver.pages,
            "pageFuel":u128::from(receiver.pages)*PAGE,"paidShells":required.to_string()}),
        )
    } else {
        check(middle.is_empty(), "Pre-Wasm rejection executed a guest")?;
        (delivery.status, 0, Value::Null)
    };
    let unused = 8 - charged;
    // At a frozen recipient the SDK records one fee and one combined return.
    // Only the controlled router assigns the fee to a particular funding source.
    let returned = (status != 0).then_some(delivery.transfer + unused - delivery.rejection);
    let reply = activity.callback(&id, status, returned)?;
    let callback_id = blake3::hash(&reply).to_hex().to_string();
    if let Some(shells) = returned {
        src.shells += shells;
        src.ecc = Some(src.ecc.unwrap_or(0) + 11);
    }
    check(
        handler.input(src, Some(&dst.address), height + 2, now, 1_000_000)? == reply,
        "Callback cause, status or value differs",
    )?;
    let callback_status = if matches!(op, 3 | 4) { 1602u32 } else { 0 };
    if callback_status == 0 {
        src.state[35] += 1;
        src.state[36..40].copy_from_slice(&status.to_le_bytes());
    }
    handler.output(callback_status, &src.state, None)?;
    src.lt = lt + 5;
    guests.push(handler.guest(&callback_id, callback_status));
    let ingress = 1000 + 1 + delivery_fee + 1 + 8 + sender_rent;
    receipts(
        prior,
        j,
        [&external, &id, &callback_id],
        [ingress, delivery.rent + delivery.rejection, 0],
        cmp,
    )?;
    let file = format!("call-{n}.json");
    let call = read(files, &file)?;
    check(
        call["status"] == "ok"
            && call["command"] == "call"
            && call["method"] == "route.send"
            && call["method_id"] == "0x72a5d456281e371e"
            && call["selected_code_id"] == SELECTION
            && call["abi_hash"] == ABI
            && call["queue"] == json!({"before":0,"after":0})
            && call["events"] == json!([])
            && raw(files, &format!("call-{n}.exit"))? == b"0\n"
            && raw(files, &format!("call-{n}.err"))?.is_empty(),
        "Expected a clean SDK invocation",
    )?;
    cmp.same(
        &file,
        "/receipt",
        &j["receipts"][height as usize - 1],
        &call["receipt"],
    );
    cmp.same(
        &file,
        "/raw_executor_output",
        &json!(hex::encode(&origin.frame.output)),
        &call["raw_executor_output"],
    );
    cmp.same(
        &file,
        "/raw_state",
        &json!(hex::encode(src.state)),
        &call["raw_state"],
    );
    cmp.same(
        &file,
        "/state",
        &json!(format!("0x{}", hex::encode(src.state))),
        &call["state"],
    );
    let refund = returned.map_or_else(|| json!({}), |value| json!({"2":value,"7":11}));
    let beneficiary = if status == 0 {
        &dst.address
    } else {
        &src.address
    };
    let model = json!({"nonce":nonce,"sender_rent":sender_rent,
        "enqueue":{"sender":enqueued,"message_id":id,"wire":hex::encode(&request)},
        "callback":{"message_id":callback_id,"wire":hex::encode(&reply)},
        "fixed":{"external_reserve":1000,"ingress":1,"delivery":delivery_fee,"callback":1},
        "storage":{"status":delivery.status,"rent":delivery.rent,"rejection":delivery.rejection},
        "settlement":{"sender":src.address,"receiver":dst.address,"status":status,"callback_status":callback_status,
            "charged":charged,"unused":unused,"free":free,"reserve":8,"beneficiary":beneficiary,"returned":refund},
        "guests":guests});
    let returned_coins =
        returned.map_or_else(|| json!({}), |v| json!({"2":v.to_string(),"7":"11"}));
    let report = json!({"case":n,"origin":external,"messageId":id,"wireSha256":digest(&request),
        "route":if free {"same-dapp-local"}else{"cross-dapp-paid"},
        "payer":src.address()?,"receiver":dst.address()?,"value":{"2":"5","7":"11"},
        "prepaidShells":"8","computeShells":charged.to_string(),
        "unusedShells":(delivery.rejection==0).then(||unused.to_string()),
        "reserveRecipient":if status==0 {dst.address()?} else {src.address()?},"meter":meter,"remoteStatus":status,
        "callback":{"messageId":callback_id,"handlerStatus":callback_status,"returned":returned_coins,
            "fuelUsed":handler.frame.used,"pages":handler.pages,"budget":handler.frame.budget},
        "sender":{"before":src_before.shells.to_string(),"after":src.shells.to_string(),
            "externalReserve":"1000","ingress":"1","callback":"1","delivery":delivery_fee.to_string(),
            "rent":sender_rent.to_string(),"fuelUsed":origin.frame.used,"pages":origin.pages},
        "recipient":{"before":dst_before.shells.to_string(),"after":dst.shells.to_string(),
            "rent":delivery.rent.to_string(),"rejection":delivery.rejection.to_string(),
            "rejectionSource":(delivery.rejection!=0).then_some("unknown"),"frozen":dst.unpaid>=3},
        "journal":format!("native/journal-{n}.json"),"firstReceipt":height-1});
    Ok(Step {
        model,
        external: hex::encode(wire),
        report,
    })
}
