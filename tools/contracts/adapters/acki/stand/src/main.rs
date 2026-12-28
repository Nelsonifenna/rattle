//! Offline MessageIsolated experiment for the A06 router.
#![forbid(unsafe_code)]
mod account;
use account::Account;
mod guest;
mod replay;
mod route;

use anyhow::{Context, Result, anyhow, bail, ensure};
use avm_config::{AvmExecutionConfig, network_execution_config};
use avm_external_ingress::{
    Ed25519ExternalVerifier, ExternalIngressBatchState, ExternalNonceRecord,
    ensure_external_carries_no_value, ensure_signed_by_account_owner, external_message_nonce_key,
    validate_external_message,
};
use avm_message_codec::{
    CallbackHeader, MessageInputItem, MessageView, parse_message_batch, parse_message_view,
};
use avm_types::AccountAddress;
use route::credit;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use wasmtime::Module;

const PROFILE: &[u8] = include_bytes!("../../profile");
const ROUTER: &str = "ca68e29d49230a05c6dc4ac3b3b51ed2fc879f2f3960295b0434da8ce17bfce7";
const PAYMENT: &str = "1af7879445556cd8687c71112061f3fbce704ef162ebdc51dd2305dadb5a34f8";
const PROBE: &str = "96e5a638d07ce692a909ae2af30a86ac1c8a5cefcd453609258c43336715ac8e";
const ROUTER_SELECTION: &str = "469bc54e7d5f5abd1f2d90208d5d616a1224078dfbe0b43d473f92b07fea9117";
const PAYMENT_SELECTION: &str = "5ac9166c4d6ddf68858e893450dc62c8c3fe7e8afb1c51767fd3a8a6c1d6e429";
const PROBE_SELECTION: &str = "40efa2dd494893868f2835e95587b2dbc473a3377601a2562b80250b5dd6af3b";
const SHELL: u32 = 2;
type Coins = BTreeMap<u32, u128>;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    time: u32,
    height: u32,
    lt: u64,
    last_nonce: u64,
    selection: String,
    accounts: BTreeMap<String, Account>,
    external: Vec<String>,
}

fn address(a: AccountAddress) -> [u8; 64] {
    let mut bytes = [0; 64];
    bytes[..32].copy_from_slice(&a.dapp_id);
    bytes[32..].copy_from_slice(&a.account_id);
    bytes
}

fn debit(account: &mut Account, id: u32, value: u128) -> Result<()> {
    let balance = account.balances.get_mut(&id).context("unknown currency")?;
    *balance = balance.checked_sub(value).context("insufficient funds")?;
    Ok(())
}

#[derive(Clone)]
struct Stand {
    module: Module,
    config: AvmExecutionConfig,
    case: Case,
    split: Option<(AccountAddress, AccountAddress)>,
}

impl Stand {
    // The stand captures each payment from a copy of the same initial state.
    // Share the compiled module, never the nonce window, the accounts or the view.
    fn payment_pair(&self, wire: &[u8]) -> Result<Value> {
        let unsplit = self.clone().call(wire, false)?;
        let split = (unsplit["settlement"]["free"].as_bool() == Some(true))
            .then(|| self.clone().call(wire, true))
            .transpose()?;
        Ok(json!({"unsplit":unsplit,"split":split}))
    }

    fn images(&self) -> Result<BTreeMap<&str, account::Image>> {
        self.case
            .accounts
            .iter()
            .map(|(key, account)| {
                Ok((
                    key.as_str(),
                    account.image(&self.config, &self.case.selection)?,
                ))
            })
            .collect()
    }

    fn budget(&self, reserve: u128) -> Result<u64> {
        route::paid_budget(&self.config, reserve)
    }

    fn call(&mut self, wire: &[u8], activate: bool) -> Result<Value> {
        let c = &self.config;
        let scale = c.economics.fuel_per_shell;
        let item = MessageInputItem {
            bytes: wire,
            thread_queue_order: None,
        };
        let batch = parse_message_batch(&[item], c).map_err(|e| anyhow!("external: {e:?}"))?;
        let parsed = &batch.messages[0];
        let MessageView::External(ext) = parsed.view else {
            bail!("expected external")
        };
        ensure!(!ext.is_deploy(), "deploy unsupported");
        let payment = self.case.selection == PAYMENT_SELECTION;
        let probe = self.case.selection == PROBE_SELECTION;
        if payment || probe {
            ensure!(
                ext.method_id() == 0x03b5a44a0796f22f
                    && ext.body().len() == 97
                    && ext.created_at() == self.case.time
                    && ext.fuel_fee_shells() == 1000,
                "expected funded route.pay"
            );
            if payment {
                ensure!(ext.body()[0] <= 1, "unexpected payment mode");
            } else {
                ensure!((1..=4).contains(&ext.body()[0]), "unexpected probe mode");
            }
        } else {
            ensure!(
                ext.method_id() == 0x72a5d456281e371e && ext.body().len() == 65,
                "expected route.send"
            );
        }
        let from = ext.dst_account_address();
        let source = hex::encode(address(from));

        let mut sender = self
            .case
            .accounts
            .get(&source)
            .context("sender missing")?
            .clone();
        ensure!(sender.unpaid == 0, "inactive sender");
        let owner = hex::decode(&sender.state)?[..32].try_into()?;
        ensure_external_carries_no_value(&ext).map_err(|e| anyhow!("{e:?}"))?;
        ensure_signed_by_account_owner(&ext, Some(owner)).map_err(|e| anyhow!("{e:?}"))?;
        ensure!(ext.created_at() >= self.case.time, "clock moved backwards");
        self.case.time = ext.created_at();
        let key = external_message_nonce_key(&ext);
        let prior = ExternalNonceRecord {
            key,
            last_accepted_nonce: self.case.last_nonce,
            retain_until: ext.expire_at(),
        };
        let mut ingress =
            ExternalIngressBatchState::from_nonce_records(self.case.time, [(key, Some(prior))])
                .map_err(|e| anyhow!("{e:?}"))?;
        validate_external_message(parsed, &Ed25519ExternalVerifier, &mut ingress, c)
            .map_err(|e| anyhow!("admission: {e:?}"))?;

        // The local fixture charges one fixed SHELL on external delivery.
        let sender_rent = sender.due(c, &self.case.selection, self.case.time)?;
        debit(&mut sender, SHELL, sender_rent)?;
        sender.last_paid = self.case.time;
        sender.transaction_lt = self.case.lt + 2;
        let external_fee = ext.fuel_fee_shells();
        let ingress_fee = 1;
        debit(&mut sender, SHELL, external_fee)?;
        debit(&mut sender, SHELL, ingress_fee)?;
        self.case.height += 1;
        let origin = guest::invoke(
            &self.module,
            &self.case,
            &mut sender,
            &parsed.view,
            self.budget(external_fee)?,
            scale,
        )?;
        ensure!(
            origin.required <= external_fee,
            "external reserve exhausted"
        );
        let send = origin.send.context("missing outbound")?;
        let target = hex::encode(address(send.to));
        ensure!(source != target, "self delivery unsupported");
        let mut receiver = self
            .case
            .accounts
            .get(&target)
            .context("receiver missing")?
            .clone();
        let before = route::resolve(from, send.to, self.split)?;
        let requested = send.handler.is_some();
        ensure!(!probe || requested, "probe payment requires a callback");
        ensure!(payment || requested, "router needs a callback");
        let callback_fee = if requested {
            c.economics.callback_fuel_fee_shells
        } else {
            0
        };
        let delivery_fee = if from.dapp_id == send.to.dapp_id {
            0
        } else {
            c.economics.cross_dapp_message_fee_shells
        };
        // The stand rejects a paid send with zero reserve during materialization.
        // Only the external fee and ingress survive. No request enters the queue.
        if !before.free && send.reserve == 0 {
            ensure!(payment && !activate, "expected cross-DApp payment");
            sender.state.clone_from(&self.case.accounts[&source].state);
            sender.transaction_lt = self.case.lt + 1;
            self.case.accounts.insert(source.clone(), sender);
            return Ok(json!({
                "sender": source, "receiver": target, "sender_status": 58, "view": before.record,
                "guests": [origin.receipt], "accounts": self.case.accounts, "images": self.images()?,
                "fixed": {"external_reserve": external_fee, "ingress": ingress_fee, "delivery": 0, "callback": 0},
                "sender_rent": sender_rent, "nonce": ext.nonce(), "enqueue": null,
                "delivery": null, "settlement": null, "callback": null
            }));
        }
        for amount in [send.reserve, callback_fee, delivery_fee] {
            debit(&mut sender, SHELL, amount)?;
        }
        for (&id, &amount) in &send.extra {
            debit(&mut sender, id, amount)?;
        }
        let request = route::message(c, from, &send, self.case.lt + 2, self.case.time, None)?;
        let enqueued = json!({
            "view": before.record, "sender": sender,
            "message_id": hex::encode(request.message_hash), "wire": hex::encode(&request.bytes)
        });

        // Change only the active view. Deliver the bytes already committed by the sender.
        if activate {
            ensure!(before.free, "split requires a local request");
            self.split = Some((from, send.to));
        }
        let decoded =
            parse_message_view(&request.bytes, c).map_err(|e| anyhow!("request: {e:?}"))?;
        let MessageView::Internal(msg) = decoded else {
            bail!("expected request")
        };
        let active = route::resolve(
            msg.source_account_address(),
            msg.dst_account_address(),
            self.split,
        )?;
        let free = active.free && msg.callback_header().is_none();
        let reserve = msg.fuel_fee_shells();
        let budget = if free {
            c.limits.max_message_execution_fuel
        } else {
            self.budget(reserve)?
        };
        let fixed = json!({"external_reserve":external_fee,"ingress":ingress_fee,
                           "delivery":delivery_fee,"callback":callback_fee});
        if !free && budget < guest::PAGE_PRICE {
            ensure!(
                payment && activate && reserve == 0,
                "insufficient initial memory reserve"
            );
            // The profile predicts rejection before Wasm. There is no target
            // receipt for a return or burn after a split, so stop at this edge.
            return Ok(json!({
                "enqueue":enqueued, "delivery":active.record, "guests":[origin.receipt],
                "fixed":fixed,"sender_rent":sender_rent,"nonce":ext.nonce(),
                "pre_wasm":{"status":56,"fuel_budget":budget,"charged":0},
                "settlement":null, "callback":null
            }));
        }
        let mut transferable = send.extra.clone();
        let storage = receiver.storage(c, &self.case, &mut transferable, requested)?;
        let mut pending = receiver.clone();
        let mut guests = vec![origin.receipt];
        self.case.height += 1;
        let (charged, status) = if storage.status != 0 {
            (0, storage.status)
        } else {
            for (&id, &amount) in &transferable {
                credit(&mut pending.balances, id, amount)?;
            }
            let run = guest::invoke(
                &self.module,
                &self.case,
                &mut pending,
                &decoded,
                budget,
                scale,
            )?;
            let charge = if free { 0 } else { run.required.min(reserve) };
            let code = if !free && run.required > reserve && run.status == 0 {
                56
            } else {
                run.status
            };
            guests.push(run.receipt);
            (charge, code)
        };
        let unused = reserve - charged;
        let mut returned = Coins::new();
        if status == 0 {
            credit(&mut pending.balances, SHELL, unused)?;
            receiver = pending;
        } else {
            returned = transferable;
            if unused != 0 {
                credit(&mut returned, SHELL, unused)?;
            }
        }

        let (callback, callback_status) = if requested {
            let header = CallbackHeader {
                cause_msg_hash: request.message_hash,
                cause_account_address: from,
                status_code: status,
            };
            let reply = guest::Intent {
                to: from,
                reserve: callback_fee,
                method: msg
                    .callback_request()
                    .context("missing handler")?
                    .request
                    .handler_method_id,
                extra: returned.clone(),
                body: vec![],
                handler: None,
            };
            let callback = route::message(
                c,
                send.to,
                &reply,
                self.case.lt + 4,
                self.case.time,
                Some(header),
            )?;
            let reply_view =
                parse_message_view(&callback.bytes, c).map_err(|e| anyhow!("callback: {e:?}"))?;
            for (&id, &amount) in &reply.extra {
                credit(&mut sender.balances, id, amount)?;
            }
            self.case.height += 1;
            let handler = guest::invoke(
                &self.module,
                &self.case,
                &mut sender,
                &reply_view,
                self.budget(callback_fee)?,
                scale,
            )?;
            ensure!(
                handler.required <= callback_fee,
                "callback reserve exhausted"
            );
            guests.push(handler.receipt);
            self.case.lt += 5;
            sender.transaction_lt = self.case.lt;
            (
                Some(
                    json!({"wire":hex::encode(&callback.bytes),"message_id":hex::encode(callback.message_hash)}),
                ),
                Some(handler.status),
            )
        } else {
            ensure!(status == 0, "unobserved return without a callback");
            self.case.lt += 3;
            (None, None)
        };
        self.case.last_nonce = ext.nonce();
        self.case.accounts.insert(source.clone(), sender);
        self.case.accounts.insert(target.clone(), receiver);
        Ok(json!({
            "enqueue":enqueued,"delivery":active.record,
            "callback":callback,
            "guests":guests,"images":self.images()?,"storage":storage,"sender_rent":sender_rent,
            "fixed":fixed,
            "settlement":{"sender":source,"receiver":target,"free":free,"status":status,"callback_status":callback_status,
                "reserve":reserve,"charged":charged,"unused":unused,"beneficiary":if status==0{&target}else{&source},"returned":returned},
            "accounts":self.case.accounts,"nonce":self.case.last_nonce
        }))
    }
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args == ["routes"] {
        return replay::run();
    }
    ensure!(
        (3..=4).contains(&args.len()),
        "usage: rattle-avm-stand WASM CASE local|split|reserves|probe [JOURNAL]"
    );
    let wasm = std::fs::read(&args[0])?;
    let wasm_sha256 = hex::encode(Sha256::digest(&wasm));
    let case_bytes = std::fs::read(&args[1])?;
    ensure!(case_bytes.len() <= 131072, "fixture too large");
    let case: Case = serde_json::from_slice(&case_bytes)?;
    let mode = args[2].as_str();
    ensure!(
        matches!(mode, "local" | "split" | "reserves" | "probe"),
        "unexpected mode"
    );
    ensure!(
        case.lt <= u64::MAX - 320 && case.height <= u32::MAX - 192,
        "invalid fixture bounds"
    );
    ensure!(
        (mode == "probe") == (case.selection == PROBE_SELECTION),
        "unexpected probe selection"
    );
    match case.selection.as_str() {
        ROUTER_SELECTION => {
            ensure!(wasm_sha256 == ROUTER, "expected SDK 0.7.7 routing guest");
            ensure!(
                mode != "reserves" && (1..=64).contains(&case.external.len()),
                "invalid routing case"
            );
        }
        PAYMENT_SELECTION => {
            ensure!(wasm_sha256 == PAYMENT, "expected SDK 0.7.7 payment guest");
            ensure!(
                case.external.len() == (if mode == "reserves" { 72 } else { 1 })
                    && case
                        .accounts
                        .values()
                        .all(|actor| actor.last_paid == case.time),
                "expected independent payments without accrued rent"
            );
        }
        PROBE_SELECTION => {
            ensure!(
                wasm_sha256 == PROBE,
                "expected SDK 0.7.7 payment probe guest"
            );
            ensure!(
                mode == "probe" && case.external.len() == 8,
                "probe needs eight ordered signed payments"
            );
        }
        _ => bail!("unexpected selection"),
    }
    for account in case.accounts.values() {
        ensure!(
            hex::decode(&account.state)?.len() == 48
                && account.balances.contains_key(&SHELL)
                && account.unpaid == 0
                && account.debt == 0
                && account
                    .balances
                    .values()
                    .all(|v| *v <= u128::from(u64::MAX) / 2),
            "invalid account"
        );
    }
    let config = network_execution_config(*blake3::hash(PROFILE).as_bytes());
    let mut stand = Stand {
        module: guest::compile(&wasm)?,
        config,
        case,
        split: None,
    };
    let mut calls = Vec::new();
    for (i, wire) in std::mem::take(&mut stand.case.external)
        .into_iter()
        .enumerate()
    {
        let wire = hex::decode(wire)?;
        let result = if mode == "reserves" {
            stand.payment_pair(&wire)
        } else {
            stand.call(&wire, mode == "split" && i == 0)
        };
        calls.push(result.with_context(|| format!("call {}", i + 1))?);
    }
    let report = json!({"runtime":"rattle-avm-stand","canonical":false,"mode":args[2],
        "wasm_sha256":wasm_sha256,"profile_sha256":hex::encode(Sha256::digest(PROFILE)),
        "case_sha256":hex::encode(Sha256::digest(&case_bytes)),"calls":calls});
    let journal = serde_json::to_string_pretty(&report)? + "\n";
    if let Some(path) = args.get(3) {
        ensure!(
            std::fs::read(path)? == journal.as_bytes(),
            "replay mismatch"
        );
    }
    print!("{journal}");
    Ok(())
}
