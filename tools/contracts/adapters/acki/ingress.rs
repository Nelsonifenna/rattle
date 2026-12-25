//! Offline compatibility check using the host crates shipped in AVM SDK 0.7.7.
use avm_config::network_execution_config;
use avm_external_ingress::{
    ensure_external_carries_no_value, ensure_signed_by_account_owner, external_message_nonce_key,
    validate_external_message, Ed25519ExternalVerifier, ExternalIngressBatchState,
    ExternalIngressError, ExternalNonceRecord,
};
use avm_message_codec::{parse_message_batch, MessageInputItem, MessageView};
use std::fs;

fn main() {
    let profile = fs::read("profile").unwrap();
    let config = network_execution_config(*blake3::hash(&profile).as_bytes());
    let owner: [u8; 32] = fs::read("owner").unwrap().try_into().unwrap();
    let mut previous = None;
    for i in 1..=5 {
        let wire = fs::read(format!("message-{i}")).unwrap();
        let item = MessageInputItem {
            bytes: &wire,
            thread_queue_order: None,
        };
        let batch = parse_message_batch(&[item], &config).unwrap();
        let parsed = &batch.messages[0];
        let MessageView::External(msg) = parsed.view else {
            panic!("Expected an external call")
        };
        assert_eq!(
            parsed.message_hash.as_slice(),
            fs::read(format!("id-{i}")).unwrap()
        );
        ensure_external_carries_no_value(&msg).unwrap();
        assert_eq!(
            ensure_signed_by_account_owner(&msg, None),
            Err(ExternalIngressError::AccountKeyNotAllowed)
        );
        ensure_signed_by_account_owner(&msg, Some(owner)).unwrap();
        let key = external_message_nonce_key(&msg);
        let mut state =
            ExternalIngressBatchState::from_nonce_records(1_800_000_000 + i, [(key, previous)])
                .unwrap();
        let accepted =
            validate_external_message(parsed, &Ed25519ExternalVerifier, &mut state, &config)
                .unwrap();
        assert_eq!(accepted.nonce_delta.key, key);
        assert_eq!(accepted.nonce_delta.new_last_accepted_nonce, msg.nonce());
        assert_eq!(state.accepted_nonce_overlay.get(&key), Some(&msg.nonce()));
        let floor = ExternalNonceRecord {
            key,
            last_accepted_nonce: msg.nonce(),
            retain_until: 1_800_003_600,
        };
        let mut next =
            ExternalIngressBatchState::from_nonce_records(1_800_000_001 + i, [(key, Some(floor))])
                .unwrap();
        for view in [&mut state, &mut next] {
            let before = view.accepted_nonce_overlay.clone();
            assert!(matches!(
                validate_external_message(parsed, &Ed25519ExternalVerifier, view, &config),
                Err(ExternalIngressError::NonceReplay)
            ));
            assert_eq!(view.accepted_nonce_overlay, before);
        }
        println!("{i} {} NonceReplay NonceReplay", msg.nonce());
        previous = Some(floor);
    }
}
