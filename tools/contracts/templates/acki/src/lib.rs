#![forbid(unsafe_code)]

//! AVM reservation guest. The SDK supplies caller admission and state mode;
//! business state transitions are delegated to the shared domain module.
use avm_contract_sdk::{
    owner_key, AccountAddress, Caller, Contract, MessageInput, MessageOutput, OutboundIntent,
    StateOutputMode, StateUpdate,
};
mod domain;
mod generated {
    include!(env!("AVM_CONTRACT_BINDINGS"));
}

const MAGIC: &[u8; 4] = b"RLED";
const FORMAT: u32 = 1;
const OWNER_OFFSET: u32 = 8;
const OWNER_LEN: usize = 32;
const PEER_BYTES: usize = 64;
const FAIL: u32 = 1500;
const WRONG_CALLER: u32 = 1501;
const REQUEST_METHOD_ID: u64 = 0x7265_7365_7276_6501;
const REQUEST_FUEL_RESERVE: u128 = 1;

struct Reservation;
impl Contract for Reservation {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        if input.required_state_output_mode != StateOutputMode::FullReplace {
            return MessageOutput::failure(FAIL);
        }
        let Caller::External(owner) = input.caller else {
            return MessageOutput::failure(WRONG_CALLER);
        };
        let ledger = domain::Ledger::new(10, 1, FORMAT, 10);

        let Ok(deploy) = input.deploy() else {
            return MessageOutput::failure(FAIL);
        };
        let peer_bytes = deploy.init_data();
        if peer_bytes.len() != PEER_BYTES {
            return MessageOutput::failure(FAIL);
        };
        let mut data = Vec::new();
        data.extend_from_slice(MAGIC);
        data.extend_from_slice(&FORMAT.to_le_bytes());
        data.extend_from_slice(&owner);
        data.extend_from_slice(peer_bytes);
        encode_ledger(&mut data, &ledger);
        MessageOutput::success(StateUpdate::FullReplace(data))
    }

    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        if input.message.method_id() != generated::methods::VAULT_RESERVE
            || input.required_state_output_mode != StateOutputMode::FullReplace
        {
            return MessageOutput::failure(FAIL);
        }
        let Some(ledger) = decode(input.state) else {
            return MessageOutput::failure(FAIL);
        };
        // This init template accepts externally authorized owner operations only.
        let Caller::External(key) = input.caller else {
            return MessageOutput::failure(WRONG_CALLER);
        };
        if owner_key(input.state, OWNER_OFFSET) != Some(key) {
            return MessageOutput::failure(WRONG_CALLER);
        }
        let body = input.message.body();
        if body.len() != 1 + 8 + 16 + 8 + 8 + 4 || body[0] != 1 {
            return MessageOutput::failure(FAIL);
        }
        let command = domain::Command::Reserve {
            sender: ledger.authorized_sender,
            id: u64::from_le_bytes(body[1..9].try_into().unwrap()),
            amount: u128::from_le_bytes(body[9..25].try_into().unwrap()),
            beneficiary: u64::from_le_bytes(body[25..33].try_into().unwrap()),
            peer: u64::from_le_bytes(body[33..41].try_into().unwrap()),
            expected_version: u32::from_le_bytes(body[41..45].try_into().unwrap()),
        };
        let Ok((next, effects)) = domain::transition(&ledger, command) else {
            return MessageOutput::failure(FAIL);
        };
        if effects.len() != 1 {
            return MessageOutput::failure(FAIL);
        }
        let domain::Effect::Request {
            id,
            amount,
            beneficiary,
            peer,
        } = &effects[0];
        let mut data = Vec::new();
        data.extend_from_slice(MAGIC);
        data.extend_from_slice(&FORMAT.to_le_bytes());
        data.extend_from_slice(
            &input.state[OWNER_OFFSET as usize..OWNER_OFFSET as usize + OWNER_LEN + 64],
        );
        encode_ledger(&mut data, &next);
        let mut body = Vec::with_capacity(32);
        body.extend_from_slice(&id.to_le_bytes());
        body.extend_from_slice(&amount.to_le_bytes());
        body.extend_from_slice(&beneficiary.to_le_bytes());
        body.extend_from_slice(&peer.to_le_bytes());
        let destination = AccountAddress {
            dapp_id: input.state[40..72].try_into().unwrap(),
            account_id: input.state[72..104].try_into().unwrap(),
        };
        let mut output = MessageOutput::success(StateUpdate::FullReplace(data));
        output.outbound_intents.push(OutboundIntent {
            input_index: 0,
            destination,
            fuel_fee_shells: REQUEST_FUEL_RESERVE,
            extra: Vec::new(),
            method_id: REQUEST_METHOD_ID,
            body,
        });
        output
    }
}

// Persist the complete shared ledger representation; pending entries and used
// operation IDs are retained so replays cannot reserve a previously used ID.
fn encode_ledger(out: &mut Vec<u8>, l: &domain::Ledger) {
    out.extend_from_slice(&l.free.to_le_bytes());
    out.extend_from_slice(&l.authorized_sender.to_le_bytes());
    out.extend_from_slice(&l.version.to_le_bytes());
    out.extend_from_slice(&l.max_amount.to_le_bytes());
    out.extend_from_slice(&(l.pending.len() as u32).to_le_bytes());
    for (id, t) in &l.pending {
        out.extend_from_slice(&id.to_le_bytes());
        out.extend_from_slice(&t.amount.to_le_bytes());
        out.extend_from_slice(&t.beneficiary.to_le_bytes());
        out.extend_from_slice(&t.peer.to_le_bytes());
    }
    out.extend_from_slice(&(l.completed.len() as u32).to_le_bytes());
    for (id, a) in &l.completed {
        out.extend_from_slice(&id.to_le_bytes());
        out.extend_from_slice(&a.to_le_bytes());
    }
    out.extend_from_slice(&(l.consumed.len() as u32).to_le_bytes());
    for id in &l.consumed {
        out.extend_from_slice(&id.to_le_bytes());
    }
}
fn decode(data: &[u8]) -> Option<domain::Ledger> {
    if data.get(..4)? != MAGIC || u32::from_le_bytes(data.get(4..8)?.try_into().ok()?) != FORMAT {
        return None;
    }
    let mut i = 8 + OWNER_LEN + PEER_BYTES;
    let free = u128::from_le_bytes(data.get(i..i + 16)?.try_into().ok()?);
    i += 16;
    let sender = u64::from_le_bytes(data.get(i..i + 8)?.try_into().ok()?);
    i += 8;
    let version = u32::from_le_bytes(data.get(i..i + 4)?.try_into().ok()?);
    i += 4;
    let max = u128::from_le_bytes(data.get(i..i + 16)?.try_into().ok()?);
    i += 16;
    let mut l = domain::Ledger::new(free, sender, version, max);
    let np = u32::from_le_bytes(data.get(i..i + 4)?.try_into().ok()?) as usize;
    i += 4;
    for _ in 0..np {
        let id = u64::from_le_bytes(data.get(i..i + 8)?.try_into().ok()?);
        i += 8;
        let amount = u128::from_le_bytes(data.get(i..i + 16)?.try_into().ok()?);
        i += 16;
        let beneficiary = u64::from_le_bytes(data.get(i..i + 8)?.try_into().ok()?);
        i += 8;
        let peer = u64::from_le_bytes(data.get(i..i + 8)?.try_into().ok()?);
        i += 8;
        l.pending.insert(
            id,
            domain::Ticket {
                amount,
                beneficiary,
                peer,
            },
        );
    }
    let nc = u32::from_le_bytes(data.get(i..i + 4)?.try_into().ok()?) as usize;
    i += 4;
    for _ in 0..nc {
        let id = u64::from_le_bytes(data.get(i..i + 8)?.try_into().ok()?);
        i += 8;
        let amount = u128::from_le_bytes(data.get(i..i + 16)?.try_into().ok()?);
        i += 16;
        l.completed.insert(id, amount);
    }
    let nd = u32::from_le_bytes(data.get(i..i + 4)?.try_into().ok()?) as usize;
    i += 4;
    for _ in 0..nd {
        l.consumed
            .push(u64::from_le_bytes(data.get(i..i + 8)?.try_into().ok()?));
        i += 8;
    }
    if i != data.len() {
        return None;
    }
    Some(l)
}
avm_contract_sdk::export_message_contract!(Reservation);
