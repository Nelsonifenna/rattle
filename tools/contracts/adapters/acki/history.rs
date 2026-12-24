//! Extra checks compiled beside the pinned SDK's real_blocks tests in a temporary tree.
use super::*;
use avm_event_binary_codec::{EventKind, OwnedEventValue as Field};
use serde_json::json;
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

#[test]
fn wc_event_membership() {
    let source = json("review/events.json");
    let rows = source.as_array().unwrap();
    assert!(!rows.is_empty());
    let mut evidence = vec![];
    let ids = rows
        .iter()
        .map(|row| row["block_id"].as_str().unwrap())
        .collect::<std::collections::BTreeSet<_>>();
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
        let mut config = network(
            "../../../profiles/wasmtime-release-profile.v1",
            "shellnet/system-minters.txt",
        );
        // Shellnet does not provide an independently derived config for these blocks.
        config.config_hash = part[8..40].try_into().unwrap();
        let verified = verify(part, leaf, &config);
        let parsed = avm_block::parse_avm_block_part(part, &config).unwrap();
        let delta = parsed.apply_segment.message_queue_delta();
        for row in rows.iter().filter(|r| r["block_id"] == id) {
            assert!(included(row, &verified), "event missing from block {id}");
            let message = verified
                .message_hashes
                .contains(&h32(row["tx_hash"].as_str().unwrap()));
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
    assert_eq!(evidence.len(), rows.len());
    let missing = evidence
        .iter()
        .filter(|item| item["messageMatched"] != true)
        .count();
    let report = json!({"checked":evidence,"missingMessageLinks":missing,"inclusion":"relative-to-supplied-block-id",
        "networkConfig":"hash-from-block-part","chainOrder":"provider","state":"unknown",
        "anchor":"unverified","attestation":"unverified","finality":"unverified",
        "settlement":"unknown","historicalEligible":false});
    std::fs::write(
        std::env::var_os("WC_REPORT").unwrap(),
        serde_json::to_vec_pretty(&report).unwrap(),
    )
    .unwrap();
}
