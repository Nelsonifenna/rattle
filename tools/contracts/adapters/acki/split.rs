//! Exercise the SDK routing index with the stand's exact same-DApp message.
use avm_state_index::{resolve_thread, AvmRoutingView};
use avm_types::AccountAddress;
use std::fs;

fn address(bytes: &[u8]) -> AccountAddress {
    AccountAddress {
        dapp_id: bytes[..32].try_into().unwrap(),
        account_id: bytes[32..].try_into().unwrap(),
    }
}

fn main() {
    let wire = fs::read("request.bin").unwrap();
    let sender = address(&wire[48..112]);
    let receiver = address(&wire[112..176]);
    assert_eq!(sender.dapp_id, receiver.dapp_id);
    assert_ne!(sender.account_id, receiver.account_id);
    let home = [1; 34];
    let other = [2; 34];
    let local = AvmRoutingView::from(([1; 32], home, 1, vec![(sender.dapp_id, home)]));
    let before = resolve_thread(&local, sender).unwrap();
    let peer = resolve_thread(&local, receiver).unwrap();
    assert_eq!(before, peer);
    assert_eq!(before.routing_epoch, 1);

    // Select a real bit on which the two account IDs differ, keeping the DApp
    // fixed. The receiver rule must win over the catch-all rule.
    let mut mask = [0; 64];
    mask[..32].fill(255);
    let bit = sender
        .account_id
        .iter()
        .zip(receiver.account_id)
        .position(|(a, b)| *a != b)
        .unwrap();
    mask[32 + bit] = 1 << (sender.account_id[bit] ^ receiver.account_id[bit]).trailing_zeros();
    let target: [u8; 64] = wire[112..176].try_into().unwrap();
    let select = (mask, target, other);
    let default = ([0; 64], [0; 64], home);
    let split = AvmRoutingView::from_address_rules([2; 32], home, 2, vec![select, default]);
    let src = resolve_thread(&split, sender).unwrap();
    let dst = resolve_thread(&split, receiver).unwrap();
    assert_eq!(src.routing_epoch, 2);
    assert_eq!(dst.routing_epoch, 2);
    assert_eq!(src.thread_id, home);
    assert_eq!(dst.thread_id, other);
    let reversed = AvmRoutingView::from_address_rules([3; 32], home, 3, vec![default, select]);
    assert_eq!(resolve_thread(&reversed, receiver).unwrap().thread_id, home);
    let missing = AvmRoutingView::from_address_rules([4; 32], home, 4, vec![select]);
    assert!(resolve_thread(&missing, sender).is_err());
    let mut views = Vec::new();
    for (view, from, to) in [(&local, before, peer), (&split, src, dst)] {
        assert_eq!(from.routing_epoch, view.routing_epoch);
        assert_eq!(to.routing_epoch, view.routing_epoch);
        views.extend_from_slice(&view.view_id);
        views.extend_from_slice(&view.routing_epoch.to_le_bytes());
        views.extend_from_slice(&from.thread_id);
        views.extend_from_slice(&to.thread_id);
    }
    fs::write("views.bin", views).unwrap();
    fs::write("mask.bin", mask).unwrap();
    println!(
        "{} {} {} {}",
        before.thread_id[0], src.thread_id[0], dst.thread_id[0], bit
    );
}
