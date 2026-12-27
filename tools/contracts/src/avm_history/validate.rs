//! Cross-check the SDK projection against staged provider data and the raw economics section.
use super::{address, amount, array, currency, hex_id, text};
use crate::{Result, incomplete, project::Files, wire};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

fn require(ok: bool, detail: &'static str) -> Result<()> {
    if ok { Ok(()) } else { Err(incomplete(detail)) }
}

fn id<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    text(v, k).and_then(|s| {
        if hex_id(s) {
            Ok(s)
        } else {
            Err(incomplete(format!("Invalid {k}")))
        }
    })
}

fn actor<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    let s = text(v, k)?;
    require(
        s.split_once(':')
            .is_some_and(|(a, b)| hex_id(a) && hex_id(b)),
        "Invalid AVM address",
    )?;
    Ok(s)
}

fn coins(entries: &[Value]) -> Result<()> {
    let mut previous = None;
    for coin in entries {
        let c = currency(coin)?;
        require(previous.is_none_or(|p| p < c), "Unordered ECC entries")?;
        amount(coin, "amount")?;
        previous = Some(c);
    }
    Ok(())
}

fn economics(b: &Value) -> Result<()> {
    let rows = array(b, "economicsRecords")?;
    let mut raw = Vec::new();
    if !rows.is_empty() {
        raw.extend_from_slice(&(rows.len() as u32).to_le_bytes());
    }
    let mut last = None;
    for (i, r) in rows.iter().enumerate() {
        let who = address(r)?;
        let cur = currency(r)?;
        let reason = r["reason"]
            .as_u64()
            .filter(|n| (1..=16).contains(n))
            .ok_or_else(|| incomplete("Unknown economics reason"))? as u16;
        let key = (who, cur, reason);
        require(
            last.as_ref().is_none_or(|p| p < &key) && r["ordinal"] == i,
            "Unordered economics records",
        )?;
        last = Some(key);
        for k in ["dappId", "accountId"] {
            raw.extend(
                hex::decode(id(r, k)?).map_err(|_| incomplete("Invalid economics address"))?,
            );
        }
        raw.extend(cur.to_le_bytes());
        for k in ["debitAmount", "creditAmount", "burnAmount"] {
            raw.extend(amount(r, k)?.to_le_bytes());
        }
        raw.extend(reason.to_le_bytes());
        raw.extend([0, 0]);
    }
    require(
        b["economicsHex"] == hex::encode(raw),
        "Economics section differs",
    )
}

fn ordinal(v: &Value, k: &str) -> Result<u32> {
    v[k].as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| incomplete(format!("Invalid {k} ordinal")))
}

fn decimal64(v: &Value, k: &str) -> Result<u64> {
    u64::try_from(amount(v, k)?).map_err(|_| incomplete("Expected a decimal u64"))
}

fn position(row: &Value) -> Result<String> {
    let p = &row["position"];
    let arity = p.as_object().map_or(0, |m| m.len());
    match text(row, "location")? {
        "consumed" if arity == 1 => Ok(format!(
            "in-{}-{}",
            actor(row, "destination")?,
            decimal64(p, "queueSeq")?
        )),
        "same-block" if arity == 3 => {
            let producer = ordinal(p, "producer")?;
            require(producer < ordinal(p, "consumer")?, "Local order differs")?;
            Ok(format!("local-{producer}-{}", ordinal(p, "output")?))
        }
        "produced" if arity == 4 => {
            let thread = text(p, "sourceThread")?;
            id(p, "sourceBlockId")?;
            let slot = ordinal(p, "destinationSlot")?;
            require(
                thread.len() == 68
                    && thread
                        .bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                    && u16::try_from(slot).is_ok(),
                "Invalid produced message position",
            )?;
            Ok(format!("out-{slot}-{}", ordinal(p, "index")?))
        }
        _ => Err(incomplete("Unknown queue position")),
    }
}

// Use both ID and destination for event coverage. Outbound messages cannot witness consumption.
type Incoming<'a> = BTreeMap<(&'a str, &'a str), usize>;
fn messages<'a>(b: &'a Value, actors: &BTreeSet<String>) -> Result<Incoming<'a>> {
    let mut positions = BTreeSet::new();
    let mut incoming = BTreeMap::new();
    let mut expected = Vec::new();
    for row in array(b, "incoming")? {
        require(
            row["location"] != "produced" && positions.insert(position(row)?),
            "Duplicate or outbound input position",
        )?;
        *incoming
            .entry((id(row, "messageId")?, actor(row, "destination")?))
            .or_insert(0) += 1;
        match text(row, "kind")? {
            "internal" => expected.push(row),
            "external" if row["location"] == "consumed" => {}
            _ => return Err(incomplete("Invalid incoming message kind")),
        }
    }
    let mut internal = expected.into_iter();
    let mut related = array(b, "internalMessages")?.iter();
    positions.clear();
    for row in array(b, "queueInternal")? {
        id(row, "messageId")?;
        let src = actor(row, "source")?;
        let dst = actor(row, "destination")?;
        require(
            positions.insert(position(row)?) && row["sameDapp"] == (src[..64] == dst[..64]),
            "Duplicate position or wrong DApp",
        )?;
        require(
            row["deploy"].is_boolean()
                && row["vmCredit"].is_boolean()
                && row.get("callback").is_some()
                && row.get("handler").is_some(),
            "Missing message flags",
        )?;
        decimal64(row, "method")?;
        id(row, "bodySha256")?;
        ordinal(row, "bodyBytes")?;
        amount(row, "reserveShells")?;
        coins(array(row, "value")?)?;
        if !row["handler"].is_null() {
            decimal64(row, "handler")?;
        }
        if !row["callback"].is_null() {
            let callback = &row["callback"];
            id(callback, "cause")?;
            ordinal(callback, "status")?;
            require(callback["account"] == dst, "Wrong callback account")?;
        }
        if row["location"] != "produced" {
            require(
                internal.next().is_some_and(|r| {
                    ["messageId", "destination", "location", "position"]
                        .iter()
                        .all(|k| r[k] == row[k])
                }),
                "Internal delivery differs",
            )?;
        }
        if actors.contains(src) || actors.contains(dst) {
            require(related.next() == Some(row), "Actor message subset differs")?;
        }
    }
    require(
        internal.next().is_none() && related.next().is_none(),
        "Extra internal messages",
    )?;
    Ok(incoming)
}

// Resolve each image at its full address and hash. A later update may supply an earlier base.
#[derive(Default)]
struct Images<'a> {
    known: BTreeMap<(String, &'a str), &'a Value>,
    old: BTreeSet<(String, &'a str)>,
}
impl<'a> Images<'a> {
    fn observe(&mut self, b: &'a Value) -> Result<()> {
        let mut accounts = BTreeSet::new();
        for update in array(b, "accountUpdates")? {
            let who = address(update)?;
            require(accounts.insert(who.clone()), "Duplicate account update")?;
            let body = update
                .get("body")
                .ok_or_else(|| incomplete("Missing account update body"))?;
            if body.is_null() {
                continue;
            }
            for (hash, balances) in [("oldHash", "previousBalances"), ("newHash", "nextBalances")] {
                let key = (who.clone(), id(body, hash)?);
                if hash == "oldHash" {
                    self.old.insert(key.clone());
                }
                let entries = body
                    .get(balances)
                    .ok_or_else(|| incomplete("Missing balance observation"))?;
                require(
                    self.known.insert(key, entries).is_none_or(|v| v == entries),
                    "Conflicting account images",
                )?;
                if !entries.is_null() {
                    coins(array(body, balances)?)?;
                }
            }
            require(
                body["encoding"] != "FullImage" || !body["nextBalances"].is_null(),
                "Missing full image",
            )?;
        }
        Ok(())
    }

    fn bases(&self, source: &Value) -> Result<()> {
        let mut seen = BTreeSet::new();
        if source.get("baseImages").is_some() {
            for base in array(source, "baseImages")? {
                let key = (
                    actor(base, "receiver")?.to_owned(),
                    id(base, "accountHash")?,
                );
                require(
                    base["anchor"] == "latest-only"
                        && seen.insert(key.clone())
                        && self.old.contains(&key)
                        && self.known.get(&key) == Some(&&base["balances"]),
                    "Expected one matching old image at the base address",
                )?;
            }
        }
        Ok(())
    }
}

pub(super) fn validate(staged: &Files, h: &Value) -> Result<()> {
    let read = |path: &str| {
        wire::parse(
            staged
                .get(path)
                .ok_or_else(|| incomplete(format!("Missing {path}")))?,
        )
    };
    let source = read("review/source.json")?;
    let events = read("review/events.json")?;
    let rows = events
        .as_array()
        .ok_or_else(|| incomplete("Missing indexed rows"))?;
    require(
        h["source"] == source && source["indexed"] == rows.len() && source["withoutBlock"] == 0,
        "SDK history source differs",
    )?;
    require(
        h["historicalEligible"] == false
            && h["settlement"] == "unknown"
            && ["finality", "anchor", "attestation"]
                .iter()
                .all(|k| h[k] == "unverified")
            && h["inclusion"] == "relative-to-supplied-block-id"
            && h["networkConfig"] == "hash-from-block-part"
            && h["chainOrder"] == "provider"
            && h["state"] == "unknown",
        "Unsupported history claim",
    )?;
    let sdk = id(h, "sdkConfigHash")?;
    let mut groups: BTreeMap<&str, Vec<&Value>> = BTreeMap::new();
    for row in rows {
        groups.entry(id(row, "block_id")?).or_default().push(row);
    }
    for block in array(&source, "includeBlocks")? {
        let key = block
            .as_str()
            .filter(|s| hex_id(s))
            .ok_or_else(|| incomplete("Missing requested block ID"))?;
        groups.entry(key).or_default();
    }
    require(!groups.is_empty(), "Empty AVM history")?;
    let mut checked = array(h, "checked")?.iter();
    let mut images = Images::default();
    let mut missing = 0;
    for block in array(h, "blockAssertions")? {
        let key = id(block, "blockId")?;
        let rows = groups
            .remove(key)
            .ok_or_else(|| incomplete("Unknown or repeated block"))?;
        let file = read(&format!("review/block-{key}.json"))?;
        let raw = &file["data"]["blockchain"]["block"];
        require(
            raw["block_id"] == key
                && raw["thread_id"] == block["providerThread"]
                && raw["block_merkle_tree_leaves"][9] == id(block, "leaf9")?
                && block["matchesSdkConfig"] == (id(block, "configHash")? == sdk),
            "Block commitment or configuration differs",
        )?;
        if source["exportRoutes"] == true {
            let parent = id(block, "parentId")?;
            require(
                raw["seq_no"] == block["providerSeqNo"]
                    && (source["source"] != "block-window"
                        || (raw["proof_block_refs"][0] == parent
                            && raw["chain_order"] == text(block, "chainOrder")?)),
                "Parent or block cursor differs",
            )?;
            for row in array(block, "queueInternal")? {
                let bytes = hex::decode(text(row, "wireHex")?)
                    .map_err(|_| incomplete("Invalid internal message bytes"))?;
                require(
                    blake3::hash(&bytes).to_hex().as_str() == id(row, "messageId")?,
                    "Internal message ID differs from canonical bytes",
                )?;
            }
        }
        id(block, "routingViewId")?;
        for roots in ["previousStateRoots", "nextStateRoots"] {
            for field in [
                "accountStateRoot",
                "codeRegistryRoot",
                "internalEventRingRoot",
            ] {
                id(&block[roots], field)?;
            }
        }
        economics(block)?;
        images.observe(block)?;
        let actors = rows
            .iter()
            .map(|e| {
                Ok(format!(
                    "{}:{}",
                    id(e, "src_dapp_id")?,
                    id(e, "src_account")?
                ))
            })
            .collect::<Result<BTreeSet<_>>>()?;
        let incoming = messages(block, &actors)?;
        for row in rows {
            let event = checked
                .next()
                .ok_or_else(|| incomplete("Missing checked event"))?;
            let actor = format!("{}:{}", id(row, "src_dapp_id")?, id(row, "src_account")?);
            let matched = incoming.get(&(id(row, "tx_hash")?, actor.as_str())) == Some(&1);
            if !matched {
                missing += 1;
            }
            require(
                event["block"] == key
                    && event["source"] == json!([row["src_dapp_id"], row["src_account"]])
                    && event["lt"] == row["lt"]
                    && event["seq"] == row["seq"]
                    && event["event"] == row["event_name"]
                    && event["eventTxHash"] == row["tx_hash"]
                    && event["messageMatched"] == matched
                    && event["queueMessages"] == array(block, "incoming")?.len()
                    && event["leaf9"] == block["leaf9"]
                    && event["routingView"] == block["routingViewId"]
                    && event["configHash"] == block["configHash"],
                "Event or message differs from captured block",
            )?;
        }
    }
    require(
        groups.is_empty() && checked.next().is_none() && h["missingMessageLinks"] == missing,
        "Block or event coverage differs",
    )?;
    images.bases(&source)
}
