//! Extra checks compiled beside the pinned SDK's real_blocks tests in a temporary tree.
use super::*;
use avm_event_binary_codec::{EventKind, OwnedEventValue as Field};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::io::Read;

fn image(data: &str) -> Vec<u8> {
    const LIMIT: u64 = 16 * 1024 * 1024;
    let mut bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .unwrap();
    if bytes.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) {
        let mut raw = vec![];
        ruzstd::decoding::StreamingDecoder::new(bytes.as_slice())
            .unwrap()
            .take(LIMIT + 1)
            .read_to_end(&mut raw)
            .unwrap();
        bytes = raw;
    }
    assert!(bytes.len() as u64 <= LIMIT);
    let mut rest = bytes.as_slice();
    assert_eq!(take_u64_le(&mut rest), rest.len() as u64);
    rest.to_vec()
}

fn decode(row: &avm_event_capnp_codec::DecodedCapnpEvent) -> Value {
    let e = &row.event;
    let fields = e
        .fields
        .iter()
        .map(|f| {
            let (ty, value) = match &f.value {
                Field::Address(a) => (
                    "address",
                    format!("{}:{}", hex(&a.dapp_id), hex(&a.account_id)),
                ),
                Field::Data(bytes) => ("data", hex(bytes)),
                Field::U64(n) => ("u64", n.to_string()),
                Field::U128(n) => ("u128", n.to_string()),
                Field::I64(n) => ("i64", n.to_string()),
                Field::I128(n) => ("i128", n.to_string()),
                Field::Bool(b) => ("bool", b.to_string()),
                Field::Text(t) => ("text", t.clone()),
                Field::Null => panic!("No reviewed GraphQL mapping for null"),
            };
            json!({"name":f.name, "type":ty, "value":value})
        })
        .collect::<Vec<_>>();
    let kind = match row.kind {
        EventKind::ExternalEvent => "EXTERNAL",
        EventKind::InternalEvent => "INTERNAL",
    };
    json!({"src_dapp_id":hex(&row.src.dapp_id),"src_account":hex(&row.src.account_id),
        "tx_hash":hex(&e.tx_hash),"lt":e.lt.to_string(),"seq":e.seq,"time":e.time,
        "event_name":e.event_name,"event_class":e.event_class.to_string(),"kind":kind,
        "topics":e.topics.iter().map(|t|hex(t)).collect::<Vec<_>>(), "fields":fields})
}

fn included(row: &Value, verified: &Verified) -> bool {
    let mut wanted = row.clone();
    // chain_order is assigned by the indexer. The caller selected the block by ID.
    let fields = wanted.as_object_mut().unwrap();
    fields.remove("chain_order");
    fields.remove("block_id");
    verified
        .events
        .iter()
        .filter(|e| decode(e) == wanted)
        .count()
        == 1
}

// A base must match both halves of the address and the old image hash.
// Indexed events can arrive out of order or skip a required predecessor.
type ImageKey = ([u8; 32], [u8; 32], [u8; 32]);

#[derive(Default)]
struct Images {
    known: std::collections::BTreeMap<ImageKey, Vec<u8>>,
    pending: Vec<(ImageKey, ImageKey, u32, Vec<u8>)>,
}

impl Images {
    fn insert(&mut self, key: ImageKey, bytes: Vec<u8>) {
        avm_account_codec::verify_account_image(key.2, &bytes).unwrap();
        let mut wrong = key.2;
        wrong[0] ^= 1;
        assert!(avm_account_codec::verify_account_image(wrong, &bytes).is_err());
        self.known.insert(key, bytes);
    }

    // A latest-only read supplies bytes, never a time or a common state cut.
    // An upgrade can invalidate the selected code recorded at initialization.
    fn add_base(&mut self, base: &Value, data: Vec<u8>, config: &avm_config::AvmExecutionConfig) {
        use avm_account_codec::{AvmAccountData, AvmAccountRecord, encode_account};
        let (dapp, account) = base["receiver"].as_str().unwrap().split_once(':').unwrap();
        let hash = h32(base["accountHash"].as_str().unwrap());
        let record = AvmAccountRecord {
            flags: 0,
            selected_code_id: h32(base["selectedCode"].as_str().unwrap()),
            rent: Default::default(),
            extra: base["balances"]
                .as_array()
                .unwrap()
                .iter()
                .map(|coin| {
                    let id = u32::try_from(coin["currencyId"].as_u64().unwrap()).unwrap();
                    let amount = coin["amount"].as_str().unwrap().parse::<u128>().unwrap();
                    (id, amount)
                })
                .collect(),
            data: AvmAccountData { data },
        };
        let mut bytes = vec![];
        encode_account(&record, &mut bytes, config).unwrap();
        assert_eq!(
            bytes.len().to_string(),
            base["storageBytes"],
            "Base size differs"
        );
        self.insert((h32(dapp), h32(account), hash), bytes);
    }

    // Re-encode the SDK wallet from its init event and decoded fields, then
    // compare the entire image with the one carried in the original block.
    fn check_wallet_base(&self, rows: &[Value], config: &avm_config::AvmExecutionConfig) {
        let init = rows
            .iter()
            .find(|row| row["event_name"] == "avm.account.init")
            .unwrap();
        let selected = init["fields"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["name"] == "selected_code")
            .unwrap();
        let address = format!(
            "{}:{}",
            init["src_dapp_id"].as_str().unwrap(),
            init["src_account"].as_str().unwrap()
        );
        assert_eq!(self.known.len(), 1);
        let (key, bytes) = self.known.first_key_value().unwrap();
        let record = avm_account_codec::load_account(key.2, bytes, config)
            .unwrap()
            .record;
        let extra = record
            .extra
            .into_iter()
            .map(|(currency, amount)| json!({"currencyId":currency,"amount":amount.to_string()}))
            .collect::<Vec<_>>();
        let base = json!({"receiver":address, "accountHash":hex(&key.2), "selectedCode":selected["value"],
                          "balances":extra, "storageBytes":bytes.len().to_string()});
        let mut replay = Images::default();
        replay.add_base(&base, record.data.to_vec(), config);
        assert_eq!(replay.known.get(key), Some(bytes));
    }

    fn resolve(&mut self, blocks: &mut [Value], config: &avm_config::AvmExecutionConfig) {
        loop {
            let count = self.pending.len();
            for (base, next, len, ranges) in std::mem::take(&mut self.pending) {
                if let Some(previous) = self.known.get(&base) {
                    let mut image = Vec::new();
                    avm_block::rebuild_image_ranges(previous, len, &ranges, true, &mut image)
                        .unwrap();
                    self.insert(next, image);
                } else {
                    self.pending.push((base, next, len, ranges));
                }
            }
            if self.pending.len() == count {
                break;
            }
        }
        for block in blocks {
            for update in block["accountUpdates"].as_array_mut().unwrap() {
                let dapp = h32(update["dappId"].as_str().unwrap());
                let account = h32(update["accountId"].as_str().unwrap());
                let body = &mut update["body"];
                if body.is_null() {
                    continue;
                }
                for (field, output) in
                    [("oldHash", "previousBalances"), ("newHash", "nextBalances")]
                {
                    let hash = h32(body[field].as_str().unwrap());
                    let balances = self.known.get(&(dapp, account, hash)).map(|image| {
                        let decoded = avm_account_codec::load_account(hash, image, config).unwrap();
                        decoded.record.extra.into_iter().map(|(currency, amount)| {
                            json!({"currencyId":currency,"amount":amount.to_string()})
                        }).collect::<Vec<_>>()
                    });
                    body[output] = json!(balances);
                }
            }
        }
    }
}

// Leaf 1 commits to the common section. Only its first reference is checked.
// A provider thread label and the remaining references stay unauthenticated.
fn parent_id(image: &[u8], leaf: [u8; 32]) -> String {
    let mut rest = image;
    let size = take_u64_be(&mut rest) as usize;
    let common = take(&mut rest, size);
    assert_eq!(<[u8; 32]>::from(Sha256::digest(common)), leaf);
    let mut fields = common;
    assert_eq!(take_u64_le(&mut fields), 32);
    hex(take(&mut fields, 32))
}

// An outbound bundle is evidence of production. It cannot establish delivery.
fn queue_records(
    block: &avm_block::VerifiedAvmBlockPart<'_>,
    config: &avm_config::AvmExecutionConfig,
    keep_wire: bool,
) -> (Vec<Value>, Vec<Value>) {
    use avm_message_codec::{MessageView, extra_currency_at, message_hash, parse_message_view};
    let queue = block.apply_segment.message_queue_delta();
    let address =
        |a: avm_types::AccountAddress| format!("{}:{}", hex(&a.dapp_id), hex(&a.account_id));
    let mut messages = vec![];
    let mut incoming = vec![];
    let mut record = |bytes: &[u8], location: &str, position: Value| {
        let view = parse_message_view(bytes, config).expect("canonical message");
        let id = hex(&message_hash(&view));
        if location != "produced" {
            let (kind, dst) = match &view {
                MessageView::External(m) => ("external", m.dst_account_address()),
                MessageView::Internal(m) => ("internal", m.dst_account_address()),
            };
            incoming.push(
                json!({"messageId":id, "kind":kind, "destination":address(dst),
                "location":location, "position":position}),
            );
        }
        let MessageView::Internal(m) = view else {
            return;
        };
        let from = m.source_account_address();
        let to = m.dst_account_address();
        let (source, destination) = (address(from), address(to));
        let amounts = m.extra_currencies();
        let value = (0..usize::from(amounts.count))
            .map(|i| {
                let coin = extra_currency_at(amounts, i).expect("currency");
                json!({"currencyId":coin.currency_id, "amount":coin.amount.to_string()})
            })
            .collect::<Vec<_>>();
        let callback = m.callback_header().map(|h| json!({
            "cause":hex(&h.header.cause_msg_hash), "account":address(h.header.cause_account_address),
            "status":h.header.status_code
        }));
        let mut row = json!({
            "messageId":id, "location":location, "position":position,
            "source":source, "destination":destination, "sameDapp":from.dapp_id==to.dapp_id,
            "method":m.method_id().to_string(), "deploy":m.is_deploy(), "vmCredit":m.is_vm_credit(),
            "reserveShells":m.fuel_fee_shells().to_string(), "value":value,
            "bodyBytes":m.body().len(), "bodySha256":hex(&Sha256::digest(m.body())),
            "handler":m.callback_request().map(|r| r.request.handler_method_id.to_string()),
            "callback":callback
        });
        if keep_wire {
            row["wireHex"] = json!(hex(bytes));
        }
        messages.push(row);
    };
    for range in &queue.consumed_ranges {
        for (index, item) in range.payload.records.iter().enumerate() {
            let start = item.byte_offset as usize;
            let seq = range.first_queue_seq.checked_add(index as u64).unwrap();
            record(
                &range.payload.message_bytes_blob[start..start + item.byte_len as usize],
                "consumed",
                json!({"queueSeq":seq.to_string()}),
            );
        }
    }
    let local = &queue.same_block_local_messages;
    for item in &local.records {
        let start = item.byte_offset as usize;
        record(
            &local.message_bytes_blob[start..start + item.byte_len as usize],
            "same-block",
            json!({"producer":item.producer_execution_ordinal, "output":item.producer_output_ordinal,
                   "consumer":item.consumer_execution_ordinal}),
        );
    }
    // The parsed delta has no owned bundles. The SDK keeps them in a separate
    // verified directory indexed by destination slot. Occupied slots can be sparse.
    let expected = block
        .section_directory
        .iter()
        .find(|entry| entry.section_kind == avm_block::SectionKind::ProducedInternalMessageBundles)
        .map_or(0, |entry| entry.item_count);
    let mut found = 0;
    for slot in 0..config.limits.max_produced_message_thread_slots {
        let Some(bundle) = avm_block::lookup_produced_internal_message_bundle_by_slot(block, slot)
            .expect("verified produced bundle")
        else {
            continue;
        };
        assert_eq!(bundle.dst_thread_slot, slot);
        found += 1;
        let (offsets, trailing) = bundle.message_offsets_bytes.as_chunks::<4>();
        assert!(trailing.is_empty());
        assert_eq!(offsets.len(), bundle.message_count as usize + 1);
        for (index, span) in offsets.windows(2).enumerate() {
            let start = u32::from_le_bytes(span[0]) as usize;
            let end = u32::from_le_bytes(span[1]) as usize;
            record(
                &bundle.message_bytes_blob[start..end],
                "produced",
                json!({"sourceThread":hex(&bundle.source_thread_id),
                      "sourceBlockId":hex(&bundle.source_block_id),
                      "destinationSlot":bundle.dst_thread_slot, "index":index}),
            );
        }
    }
    assert_eq!(found, expected, "produced bundle coverage");
    (messages, incoming)
}

fn related_messages(messages: &[Value], actors: &std::collections::BTreeSet<String>) -> Vec<Value> {
    messages
        .iter()
        .filter(|m| {
            ["source", "destination"]
                .iter()
                .any(|key| actors.contains(m[key].as_str().unwrap()))
        })
        .cloned()
        .collect()
}

// The three SDK blocks have no events. Check the consumed positions against the
// original ranges and the two outbound bundles in sparse slot 11.
#[test]
fn wc_consumed_positions() {
    let c = network(
        "next-node-stand/wasmtime-release-profile.v1",
        "next-node-stand/system-minters.txt",
    );
    let ids = String::from_utf8(fixture("next-node-stand/blocks.txt")).unwrap();
    let mut total = 0;
    let mut produced = 0;
    for id in ids.lines() {
        let bytes = stored_image(&fixture(&format!("next-node-stand/{id}")));
        let (commitment, part) = avm_part(&bytes);
        let verified = verify(part, commitment, &c);
        let parsed = avm_block::parse_avm_block_part(part, &c).unwrap();
        let queue = parsed.apply_segment.message_queue_delta();
        let mut actors = std::collections::BTreeSet::new();
        let mut positions = std::collections::BTreeMap::new();
        for range in &queue.consumed_ranges {
            let a = range.account_address;
            let dst = format!("{}:{}", hex(&a.dapp_id), hex(&a.account_id));
            actors.insert(dst.clone());
            for (seq, item) in (range.first_queue_seq..).zip(&range.payload.records) {
                let at = item.byte_offset as usize;
                let raw = &range.payload.message_bytes_blob[at..at + item.byte_len as usize];
                let view = avm_message_codec::parse_message_view(raw, &c.config).unwrap();
                if matches!(view, avm_message_codec::MessageView::Internal(_)) {
                    let hash = avm_message_codec::message_hash(&view);
                    assert!(verified.message_hashes.contains(&hash));
                    assert!(positions.insert((dst.clone(), seq), hex(&hash)).is_none());
                }
            }
        }
        let (messages, incoming) = queue_records(&parsed, &c.config, false);
        assert_eq!(incoming.len(), verified.message_hashes.len());
        for (index, msg) in messages
            .iter()
            .filter(|m| m["location"] == "produced")
            .enumerate()
        {
            assert_eq!(msg["position"]["destinationSlot"], 11);
            assert_eq!(msg["position"]["index"], index);
            produced += 1;
        }
        for msg in related_messages(&messages, &actors) {
            if msg["location"] == "produced" {
                continue;
            }
            assert_eq!(msg["location"], "consumed");
            let dst = msg["destination"].as_str().unwrap().to_owned();
            let seq = msg["position"]["queueSeq"]
                .as_str()
                .unwrap()
                .parse::<u64>()
                .unwrap();
            assert_eq!(msg["messageId"], positions.remove(&(dst, seq)).unwrap());
            total += 1;
        }
        assert!(positions.is_empty());
    }
    assert_eq!(total, 60);
    assert_eq!(produced, 24);
}

#[test]
fn wc_event_membership() {
    let source = json("review/source.json");
    let export = source["exportRoutes"] == true;
    let events = json("review/events.json");
    let rows = events.as_array().unwrap();
    let mut evidence = vec![];
    // One entry per supplied block part, even when several indexed events
    // reference that same block. Account images are checked separately.
    let mut block_assertions = vec![];
    let mut images = Images::default();
    let mut config = network(
        "../../../profiles/wasmtime-release-profile.v1",
        "review/system-minters.txt",
    );
    let sdk_config_hash = config.config_hash;
    let ids = rows
        .iter()
        .map(|row| row["block_id"].as_str().unwrap())
        .chain(
            source["includeBlocks"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|id| id.as_str().unwrap()),
        )
        .collect::<std::collections::BTreeSet<_>>();
    assert!(!ids.is_empty());
    for id in ids {
        let block_id = h32(id);
        let document = json(&format!("review/block-{id}.json"));
        let block = &document["data"]["blockchain"]["block"];
        assert_eq!(block["block_id"], id);
        let leaves = block["block_merkle_tree_leaves"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| h32(v.as_str().unwrap()))
            .collect::<Vec<_>>();
        assert_eq!(leaves.len(), 16);
        assert_eq!(proof_data::merkle::merkle_root(&leaves), block_id);
        let bytes = image(block["data"].as_str().unwrap());
        let (carried, part) = avm_part(&bytes);
        let leaf = AvmBlockCommitment(leaves[9]);
        assert_eq!(carried, leaf);
        // Verify the wire data under its declared hash. Keep the local derivation separate.
        config.config_hash = part[8..40].try_into().unwrap();
        let verified = verify(part, leaf, &config);
        let parsed = avm_block::parse_avm_block_part(part, &config).unwrap();
        let delta = parsed.apply_segment.message_queue_delta();
        assert_eq!(parsed.header.routing_view_id, delta.routing_view_id);
        let actors = rows
            .iter()
            .filter(|r| r["block_id"] == id)
            .map(|row| {
                format!(
                    "{}:{}",
                    row["src_dapp_id"].as_str().unwrap(),
                    row["src_account"].as_str().unwrap()
                )
            })
            .collect();
        let (queue, incoming) = queue_records(&parsed, &config.config, export);
        assert_eq!(
            incoming
                .iter()
                .map(|m| h32(m["messageId"].as_str().unwrap()))
                .collect::<Vec<_>>(),
            verified.message_hashes
        );
        let messages = related_messages(&queue, &actors);
        let segment = &parsed.apply_segment;
        let mut updates = Vec::new();
        for update in segment.account_updates() {
            let body = update.body_delta_index.map(|index| {
                let body = segment.account_body_deltas()[index as usize];
                let key = |hash| (update.address.dapp_id, update.address.account_id, hash);
                match body.payload {
                    avm_block::AccountBodyDeltaPayload::FullImage { canonical_bytes } => {
                        images.insert(key(body.new_account_hash), canonical_bytes.to_vec());
                    }
                    avm_block::AccountBodyDeltaPayload::ImageRanges {
                        new_image_len,
                        ranges,
                    } => {
                        images.pending.push((
                            key(body.old_account_hash),
                            key(body.new_account_hash),
                            new_image_len,
                            ranges.to_vec(),
                        ));
                    }
                    avm_block::AccountBodyDeltaPayload::ChunkDelta { .. } => {}
                }
                json!({
                    "index":index, "encoding":format!("{:?}",body.representation),
                    "oldHash":hex(&body.old_account_hash),"newHash":hex(&body.new_account_hash)
                })
            });
            updates.push(json!({
                "dappId":hex(&update.address.dapp_id),"accountId":hex(&update.address.account_id),
                "operation":format!("{:?}",update.op),"lastLt":update.last_trans_lt.to_string(),
                "body":body
            }));
        }
        let mut economics = Vec::new();
        for (ordinal, record) in segment.economics_delta().records.iter().enumerate() {
            economics.push(json!({
                "ordinal":ordinal, "currencyId":record.currency_id, "reason":record.reason,
                "dappId":hex(&record.account_address.dapp_id),
                "accountId":hex(&record.account_address.account_id),
                "debitAmount":record.debit_amount.to_string(),
                "creditAmount":record.credit_amount.to_string(),
                "burnAmount":record.burn_amount.to_string()
            }));
        }
        let header = parsed.header;
        let before = header.previous_state_commitment;
        let after = header.next_state_commitment;
        let section = segment
            .section_bytes(avm_block::SectionKind::EconomicsDelta)
            .unwrap_or_default();
        let mut assertion = json!({
            "blockId":id, "leaf9":hex(carried.as_ref()), "routingViewId":hex(&header.routing_view_id),
            "configHash":hex(&config.config_hash), "matchesSdkConfig":config.config_hash == sdk_config_hash,
            "providerThread":block["thread_id"], "internalMessages":messages,
            "queueInternal":queue, "incoming":incoming,
            "previousStateRoots":{
                "accountStateRoot":hex(&before.account_state_root),
                "codeRegistryRoot":hex(&before.code_registry_root),
                "internalEventRingRoot":hex(&before.internal_event_ring_root)
            },
            "nextStateRoots":{
                "accountStateRoot":hex(&after.account_state_root),
                "codeRegistryRoot":hex(&after.code_registry_root),
                "internalEventRingRoot":hex(&after.internal_event_ring_root)
            },
            "accountUpdates":updates, "economicsRecords":economics, "economicsHex":hex(section)
        });
        if export {
            let parent = parent_id(&bytes, leaves[1]);
            if source["source"] == "block-window" {
                assert_eq!(block["proof_block_refs"][0], parent);
                assertion["chainOrder"] = block["chain_order"].clone();
            }
            assertion["parentId"] = json!(parent);
            assertion["providerSeqNo"] = block["seq_no"].clone();
        }
        block_assertions.push(assertion);
        for row in rows.iter().filter(|r| r["block_id"] == id) {
            assert!(included(row, &verified), "event missing from block {id}");
            let actor = format!(
                "{}:{}",
                row["src_dapp_id"].as_str().unwrap(),
                row["src_account"].as_str().unwrap()
            );
            let message = incoming
                .iter()
                .filter(|m| m["messageId"] == row["tx_hash"] && m["destination"] == actor)
                .count()
                == 1;
            let deployments = parsed
                .code_deploy_records
                .iter()
                .filter(|r| {
                    hex(&r.dst_account_address.dapp_id) == row["src_dapp_id"]
                        && hex(&r.dst_account_address.account_id) == row["src_account"]
                })
                .map(|r| {
                    json!({"kind":r.record_kind,"codeHash":hex(&r.code_hash),"codeBytes":r.code_len,
                    "producer":hex(&r.producer_id)})
                })
                .collect::<Vec<_>>();
            for key in [
                "tx_hash",
                "seq",
                "src_account",
                "src_dapp_id",
                "lt",
                "fields",
                "topics",
                "event_class",
                "kind",
                "time",
                "event_name",
            ] {
                let mut changed = row.clone();
                changed[key] = Value::Null;
                assert!(!included(&changed, &verified));
            }
            evidence.push(
                json!({"block":id,"leaf9":hex(&leaves[9]),"configHash":hex(&config.config_hash),
                "event":row["event_name"],"seq":row["seq"],"lt":row["lt"],"eventTxHash":row["tx_hash"],
                "messageMatched":message,"queueMessages":verified.message_hashes.len(),
                "routingView":hex(&delta.routing_view_id),"destinationDeployments":deployments,
                "source":[row["src_dapp_id"].clone(),row["src_account"].clone()]}),
            );
        }
    }
    if source["source"] == "SDK Shellnet fixtures" {
        images.check_wallet_base(rows, &config.config);
    }
    if let Some(bases) = source.get("baseImages") {
        for (i, base) in bases.as_array().unwrap().iter().enumerate() {
            images.add_base(
                base,
                fixture(&format!("review/base-{i}.bin")),
                &config.config,
            );
        }
    }
    images.resolve(&mut block_assertions, &config.config);
    assert_eq!(evidence.len(), rows.len());
    let missing = evidence
        .iter()
        .filter(|item| item["messageMatched"] != true)
        .count();
    let mut report = json!({"source":source,"checked":evidence,"blockAssertions":block_assertions,"missingMessageLinks":missing,"inclusion":"relative-to-supplied-block-id",
        "networkConfig":"hash-from-block-part","sdkConfigHash":hex(&sdk_config_hash),
        "chainOrder":"provider","state":"unknown",
        "anchor":"unverified","attestation":"unverified","finality":"unverified",
        "settlement":"unknown","historicalEligible":false});
    if let Some(hash) = option_env!("WC_HISTORY_SOURCE_SHA256") {
        report["reader"] = json!({"sourceSha256": hash,
            "builderSha256":option_env!("WC_HISTORY_BUILDER_SHA256")});
    }
    std::fs::write(
        std::env::var_os("WC_REPORT").unwrap(),
        serde_json::to_vec_pretty(&report).unwrap(),
    )
    .unwrap();
}
