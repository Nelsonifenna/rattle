use super::{Coins, address, guest};
use anyhow::{Result, bail, ensure};
use avm_config::AvmExecutionConfig;
use avm_message_codec::{
    BuiltInternalMessage, CallbackHeader, CallbackRequest, ExtraCurrencyCollectionView,
    InternalEventReadSectionView, InternalMessageBuildContext, OutboundIntentView,
    build_internal_message,
};
use avm_state_index::{AvmRoutingView, resolve_thread};
use avm_types::AccountAddress;
use serde_json::{Value, json};

pub struct Route {
    pub free: bool,
    pub record: Value,
}

pub fn paid_budget(config: &AvmExecutionConfig, reserve: u128) -> Result<u64> {
    let cap = config.limits.max_message_execution_fuel;
    let scale = config.economics.fuel_per_shell;
    ensure!(scale > 0, "missing fuel scale");
    // Apply the cap before multiplying a full-width reserve.
    Ok(if reserve > u128::from(cap / scale) {
        cap
    } else {
        u64::try_from(reserve)? * scale
    })
}

// Ordered rules, including the default, are part of the journal.
pub fn resolve(
    sender: AccountAddress,
    peer: AccountAddress,
    split: Option<(AccountAddress, AccountAddress)>,
) -> Result<Route> {
    let home = [1; 34];
    let mut rules = vec![];
    let epoch = if split.is_some() { 2u64 } else { 1u64 };
    if let Some((origin, selected)) = split {
        let mut mask = [0xff; 64];
        mask[32..].fill(0);
        let Some((i, (a, b))) = origin
            .account_id
            .iter()
            .zip(selected.account_id)
            .enumerate()
            .find(|(_, (a, b))| **a != *b)
        else {
            bail!("split needs distinct accounts")
        };
        mask[32 + i] = 1 << (a ^ b).trailing_zeros();
        let mut target = address(selected);
        for (byte, bits) in target.iter_mut().zip(mask) {
            *byte &= bits;
        }
        rules.push((mask, target, [2; 34]));
    }
    rules.push(([0; 64], [0; 64], home));
    let mut hash = blake3::Hasher::new();
    hash.update(&epoch.to_le_bytes());
    let mut ordered = Vec::new();
    for (mask, value, thread) in &rules {
        hash.update(mask).update(value).update(thread);
        ordered.push(json!({"mask":hex::encode(mask),"value":hex::encode(value),"thread":hex::encode(thread)}));
    }
    let id = *hash.finalize().as_bytes();
    let view = AvmRoutingView::from_address_rules(id, home, epoch, rules);
    let resolve =
        |actor| resolve_thread(&view, actor).map_err(|e| anyhow::anyhow!("routing: {e:?}"));
    let src = resolve(sender)?;
    let dst = resolve(peer)?;
    ensure!(
        src.routing_epoch == epoch && dst.routing_epoch == epoch,
        "stale view"
    );
    let free = sender.dapp_id == peer.dapp_id && src.thread_id == dst.thread_id;
    Ok(Route {
        free,
        record: json!({"view_id":hex::encode(id),"epoch":epoch,"rules":ordered,
        "sender_thread":hex::encode(src.thread_id),"receiver_thread":hex::encode(dst.thread_id)}),
    })
}

pub fn message(
    config: &AvmExecutionConfig,
    from: AccountAddress,
    send: &guest::Intent,
    created_lt: u64,
    now: u32,
    callback: Option<CallbackHeader>,
) -> Result<BuiltInternalMessage> {
    let bytes = guest::amounts(&send.extra);
    let intent = OutboundIntentView {
        input_index: 0,
        is_deploy: false,
        dst_account_address: send.to,
        fuel_fee_shells: send.reserve,
        extra_currencies: ExtraCurrencyCollectionView {
            canonical_bytes: &bytes,
            count: u16::try_from(send.extra.len())?,
            offset: 0,
        },
        internal_event_reads: InternalEventReadSectionView {
            canonical_bytes: &[],
            count: 0,
            offset: None,
        },
        method_id: send.method,
        body: &send.body,
    };
    let context = InternalMessageBuildContext {
        source_account_address: from,
        created_lt,
        created_at: now,
        callback_header: callback,
    };
    ensure!(
        callback.is_none() || send.handler.is_none(),
        "nested callback"
    );
    let request = send
        .handler
        .map(|handler_method_id| CallbackRequest { handler_method_id });
    build_internal_message(&intent, &context, request, config)
        .map_err(|e| anyhow::anyhow!("message: {e:?}"))
}

pub fn credit(balance: &mut Coins, id: u32, value: u128) -> Result<()> {
    let existing = balance.entry(id).or_default();
    *existing = existing
        .checked_add(value)
        .ok_or_else(|| anyhow::anyhow!("balance overflow"))?;
    Ok(())
}
