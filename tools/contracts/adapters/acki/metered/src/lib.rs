#![forbid(unsafe_code)]
//! Four prepaid jobs settled on an isolated AVM stand.
//! The customer pays in ECC 7. The service reports usage. Both pay their own host fees.
use avm_contract_sdk::{
    owner_key, set_owner_key, AccountAddress, CallbackIntent, Caller, CanonicalMessage, Contract,
    CurrencyAmount, InternalMessage, MessageInput, MessageOutput, OutboundIntent, StateUpdate,
};

mod generated {
    include!(env!("AVM_CONTRACT_BINDINGS"));
}
mod price;

const ACTION: u64 = 201;
const ACK: u64 = 202;
const PAY: u64 = 203;
const INVALID: u32 = 1900;
const DENIED: u32 = 1901;
const REFUSED: u32 = 1902;

const OPEN: u8 = 1;
const INVOICE: u8 = 2;
const DECLINE: u8 = 3;
const SEAL: u8 = 4;
const CLAIM: u8 = 5;
const LINK: u8 = 6;
const PAUSE: u8 = 7;

const CUSTOMER: usize = 0;
const SERVICE: usize = 1;
const PENDING: u8 = 1;
const SENT: u8 = 2;

// Fixed offsets keep guest state directly comparable with the independent decoder.
const LEDGER: usize = 32;
const SEALED_OR_PAUSED: usize = 33;
const RECEIVED: usize = 34;
const PHASE: usize = 35; // One byte per party
const ATTEMPT: usize = 40; // One u32 per party
const PARTIES: usize = 64;
const JOBS: usize = 192;
const SLOT: usize = 13; // status, rate, deposit, billed amount
const SIZE: usize = JOBS + 4 * SLOT;
type State = [u8; SIZE];

fn address(bytes: &[u8]) -> AccountAddress {
    AccountAddress {
        dapp_id: bytes[..32].try_into().unwrap(),
        account_id: bytes[32..64].try_into().unwrap(),
    }
}

fn party(state: &State, side: usize) -> AccountAddress {
    address(&state[PARTIES + side * 64..])
}

fn word(bytes: &[u8]) -> u32 {
    u32::from_le_bytes(bytes[..4].try_into().unwrap())
}

fn save(state: State) -> MessageOutput {
    MessageOutput::success(StateUpdate::FullReplace(state.to_vec()))
}

fn send(
    state: State,
    destination: AccountAddress,
    method_id: u64,
    body: Vec<u8>,
    amount: u64,
    handler_method_id: u64,
) -> MessageOutput {
    let mut out = save(state);
    out.outbound_intents.push(OutboundIntent {
        input_index: 0,
        destination,
        fuel_fee_shells: 8,
        extra: if amount == 0 {
            vec![]
        } else {
            vec![CurrencyAmount {
                currency_id: 7,
                amount: amount.into(),
            }]
        },
        method_id,
        body,
    });
    out.callback_intents.push(CallbackIntent {
        outbound_index: 0,
        handler_method_id,
    });
    out
}

// A wallet binds to one ledger. Owner commands use a separate ingress method.
fn command(mut state: State, body: &[u8], me: AccountAddress) -> Result<MessageOutput, u32> {
    if body.len() != 74 {
        return Err(INVALID);
    }
    let linked = state[PARTIES..PARTIES + 64] != [0; 64];
    if body[0] == LINK
        && body[1..10] == [0; 9]
        && !linked
        && body[10..] != [0; 64]
        && address(&body[10..]) != me
    {
        state[PARTIES..PARTIES + 64].copy_from_slice(&body[10..]);
        return Ok(save(state));
    }
    if !linked || body[10..] != [0; 64] {
        return Err(DENIED);
    }
    if body[0] == PAUSE && body[1] <= 1 && body[2..10] == [0; 8] {
        state[SEALED_OR_PAUSED] = body[1];
        return Ok(save(state));
    }
    let amount = if body[0] == OPEN { word(&body[6..]) } else { 0 };
    Ok(send(
        state,
        party(&state, CUSTOMER),
        ACTION,
        body[..10].to_vec(),
        amount.into(),
        ACK,
    ))
}

// Every job owns its deposit until invoice or refusal. No job consumes another's credit.
fn record(state: &mut State, side: usize, body: &[u8], value: Option<u128>) -> Result<(), u32> {
    let index = usize::from(body[1]);
    let x = word(&body[2..]);
    let limit = word(&body[6..]);
    let sealed = state[SEALED_OR_PAUSED] != 0;
    let slot = state[JOBS..]
        .chunks_exact_mut(SLOT)
        .nth(index)
        .ok_or(INVALID)?;
    match body[0] {
        OPEN if side == CUSTOMER
            && !sealed
            && slot[0] == 0
            && x > 0
            && limit > 0
            && value == Some(limit.into()) =>
        {
            slot[1..9].copy_from_slice(&body[2..10]);
        }
        INVOICE | DECLINE
            if side == SERVICE && slot[0] == OPEN && limit == 0 && value.is_none() =>
        {
            if body[0] == INVOICE {
                let charge = price::charge(x, word(&slot[1..]), word(&slot[5..]));
                slot[9..].copy_from_slice(&charge.to_le_bytes());
            } else if x != 0 {
                return Err(INVALID);
            }
        }
        _ => return Err(DENIED),
    }
    slot[0] = body[0];
    Ok(())
}

fn due(state: &State, side: usize) -> Result<u64, u32> {
    if state[SEALED_OR_PAUSED] == 0 {
        return Err(DENIED);
    }
    let mut total = 0;
    for slot in state[JOBS..].chunks_exact(SLOT) {
        if slot[0] == OPEN {
            return Err(DENIED);
        }
        let cost = word(&slot[9..]);
        let amount = if side == SERVICE {
            cost
        } else {
            word(&slot[5..]).checked_sub(cost).ok_or(INVALID)?
        };
        total += u64::from(amount);
    }
    if total == 0 {
        Err(DENIED)
    } else {
        Ok(total)
    }
}

fn handler(state: &State, side: usize) -> u64 {
    1000 + 2 * u64::from(word(&state[ATTEMPT + 4 * side..])) + side as u64
}

fn receipt(side: usize, amount: u64) -> Vec<u8> {
    let mut bytes = vec![side as u8];
    bytes.extend_from_slice(&amount.to_le_bytes());
    bytes
}

fn ledger(mut state: State, msg: InternalMessage<'_>, side: usize) -> Result<MessageOutput, u32> {
    let body = msg.body;
    if msg.method_id != ACTION || msg.callback_handler_method_id != Some(ACK) || body.len() != 10 {
        return Err(INVALID);
    }
    let mut extra = msg.extra.iter();
    let value = match (extra.next(), extra.next()) {
        (None, None) => None,
        (Some(c), None) if c.currency_id == 7 => Some(c.amount),
        _ => return Err(INVALID),
    };
    match body[0] {
        OPEN | INVOICE | DECLINE => record(&mut state, side, body, value)?,
        SEAL if side == CUSTOMER
            && state[SEALED_OR_PAUSED] == 0
            && value.is_none()
            && body[1..] == [0; 9] =>
        {
            state[SEALED_OR_PAUSED] = 1;
        }
        CLAIM if state[PHASE + side] == 0 && value.is_none() && body[1..] == [0; 9] => {
            let amount = due(&state, side)?;
            let pos = ATTEMPT + 4 * side;
            let next = word(&state[pos..]).checked_add(1).ok_or(INVALID)?;
            state[pos..pos + 4].copy_from_slice(&next.to_le_bytes());
            state[PHASE + side] = PENDING;
            return Ok(send(
                state,
                msg.source,
                PAY,
                receipt(side, amount),
                amount,
                handler(&state, side),
            ));
        }
        _ => return Err(DENIED),
    }
    Ok(save(state))
}

fn settle(
    mut state: State,
    msg: InternalMessage<'_>,
    side: usize,
    code: u32,
) -> Result<MessageOutput, u32> {
    if state[PHASE + side] != PENDING || msg.method_id != handler(&state, side) {
        return Err(DENIED);
    }
    let amount = due(&state, side)?;
    // A successful delivery can return unused SHELL here or credit it to the
    // recipient. Only returned service credit can authorize another attempt.
    let mut extra = msg.extra.iter().peekable();
    if extra
        .peek()
        .is_some_and(|c| c.currency_id == 2 && c.amount <= 8)
    {
        extra.next();
    }
    state[PHASE + side] = match code {
        0 if extra.len() == 0 && msg.body == receipt(side, amount) => SENT,
        REFUSED
            if msg.body.is_empty()
                && extra.eq([CurrencyAmount {
                    currency_id: 7,
                    amount: amount.into(),
                }]) =>
        {
            0
        }
        _ => return Err(INVALID),
    };
    Ok(save(state))
}

fn receive(mut state: State, msg: InternalMessage<'_>) -> Result<MessageOutput, u32> {
    if msg.method_id != PAY
        || !msg.has_callback_request()
        || msg.body.len() != 9
        || msg.body[0] > 1
        || state[RECEIVED] != 0
    {
        return Err(DENIED);
    }
    let amount = u64::from_le_bytes(msg.body[1..].try_into().unwrap());
    if amount == 0
        || !msg.extra.iter().eq([CurrencyAmount {
            currency_id: 7,
            amount: amount.into(),
        }])
    {
        return Err(INVALID);
    }
    if state[SEALED_OR_PAUSED] != 0 {
        return Err(REFUSED);
    }
    state[RECEIVED] = 1;
    let mut out = save(state);
    out.callback_result_body = msg.body.to_vec();
    Ok(out)
}

fn dispatch(input: MessageInput<'_>) -> Result<MessageOutput, u32> {
    let state: State = input.state.try_into().map_err(|_| INVALID)?;
    let wallet = state[LEDGER] == 0;
    if let Caller::External(key) = input.caller {
        if !wallet
            || owner_key(&state, 0) != Some(key)
            || input.message.method_id() != generated::methods::METER_COMMAND
        {
            return Err(DENIED);
        }
        return command(state, input.message.body(), input.destination);
    }
    let CanonicalMessage::Internal(msg) = input.message else {
        return Err(INVALID);
    };
    if input.caller != Caller::Internal(msg.source) || msg.destination != input.destination {
        return Err(DENIED);
    }
    let side = if msg.source == party(&state, CUSTOMER) {
        CUSTOMER
    } else if !wallet && msg.source == party(&state, SERVICE) {
        SERVICE
    } else {
        return Err(DENIED);
    };
    if let Some(cb) = msg.callback {
        if msg.has_callback_request()
            || cb.cause_address != input.destination
            || cb.cause_msg_hash == [0; 32]
        {
            return Err(INVALID);
        }
        if wallet {
            return if msg.method_id == ACK {
                Ok(save(state))
            } else {
                Err(DENIED)
            };
        }
        return settle(state, msg, side, cb.status_code);
    }
    if wallet {
        receive(state, msg)
    } else {
        ledger(state, msg, side)
    }
}

struct Meter;
impl Contract for Meter {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let Ok(deploy) = input.deploy() else {
            return MessageOutput::failure(INVALID);
        };
        let parties = deploy.init_data();
        if parties.len() != 128 || input.caller != Caller::External(deploy.owner_id()) {
            return MessageOutput::failure(INVALID);
        }
        let mut state = [0; SIZE];
        set_owner_key(&mut state, 0, deploy.owner_id()).unwrap();
        if parties != [0; 128] {
            if parties[..64] == parties[64..]
                || parties
                    .chunks_exact(64)
                    .any(|p| p == [0; 64] || address(p) == input.destination)
            {
                return MessageOutput::failure(INVALID);
            }
            state[LEDGER] = 1;
            state[PARTIES..JOBS].copy_from_slice(parties);
        }
        save(state)
    }

    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        dispatch(input).unwrap_or_else(MessageOutput::failure)
    }
}
avm_contract_sdk::export_message_contract!(Meter);
