#![forbid(unsafe_code)]
//! Local stand fixture. Wallets and the one-shot vault use the same code.
use avm_contract_sdk::{
    owner_key, set_owner_key, AccountAddress, CallbackIntent, Caller, CanonicalMessage, Contract,
    CurrencyAmount, MessageInput, MessageOutput, OutboundIntent, StateUpdate,
};

mod generated {
    include!(env!("AVM_CONTRACT_BINDINGS"));
}

const COMMAND: u64 = 101;
const ACK: u64 = 102;
const PAYOUT: u64 = 103;
const RESULT: u64 = 1000;
const INVALID: u32 = 1700;
const DENIED: u32 = 1701;
const REFUSED: u32 = 1702;

const EMPTY: u8 = 0;
const HELD: u8 = 1;
const DISPUTED: u8 = 2;
const PAY_SELLER: u8 = 3;
const PAY_BUYER: u8 = 4;
const PAID: u8 = 5;
const REFUNDED: u8 = 6;
const RETRY_SELLER: u8 = 7;
const RETRY_BUYER: u8 = 8;

fn address(bytes: &[u8]) -> AccountAddress {
    AccountAddress {
        dapp_id: bytes[..32].try_into().unwrap(),
        account_id: bytes[32..64].try_into().unwrap(),
    }
}

fn save(state: Vec<u8>) -> MessageOutput {
    MessageOutput::success(StateUpdate::FullReplace(state))
}

fn send(
    state: Vec<u8>,
    destination: AccountAddress,
    method_id: u64,
    action: u8,
    with_value: bool,
    handler_method_id: u64,
) -> MessageOutput {
    let mut out = save(state);
    out.outbound_intents.push(OutboundIntent {
        input_index: 0,
        destination,
        fuel_fee_shells: 8,
        extra: if with_value {
            vec![CurrencyAmount {
                currency_id: 7,
                amount: 11,
            }]
        } else {
            vec![]
        },
        method_id,
        body: vec![action],
    });
    out.callback_intents.push(CallbackIntent {
        outbound_index: 0,
        handler_method_id,
    });
    out
}

fn wallet_command(mut state: Vec<u8>, body: &[u8]) -> MessageOutput {
    if body.len() != 65 {
        return MessageOutput::failure(INVALID);
    }
    let vault = &body[1..];
    match body[0] {
        10 if state[40..104] == [0; 64] && vault != [0; 64] => {
            state[40..104].copy_from_slice(vault);
            save(state)
        }
        8 | 9 if vault == [0; 64] => {
            state[34] = u8::from(body[0] == 8);
            save(state)
        }
        op @ 1..=7 if vault != [0; 64] && state[40..104] == *vault => {
            send(state, address(vault), COMMAND, op, op == 1, ACK)
        }
        _ => MessageOutput::failure(DENIED),
    }
}

struct Escrow;
impl Contract for Escrow {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let Ok(deploy) = input.deploy() else {
            return MessageOutput::failure(INVALID);
        };
        let parties = deploy.init_data();
        if parties.len() != 192 || input.caller != Caller::External(deploy.owner_id()) {
            return MessageOutput::failure(INVALID);
        }
        let mut state = vec![0; 232];
        set_owner_key(&mut state, 0, deploy.owner_id()).unwrap();
        if parties != [0; 192] {
            let buyer = address(parties);
            let seller = address(&parties[64..]);
            let arbiter = address(&parties[128..]);
            if buyer == seller
                || buyer == arbiter
                || seller == arbiter
                || parties
                    .chunks_exact(64)
                    .any(|p| p == [0; 64] || address(p) == input.destination)
            {
                return MessageOutput::failure(INVALID);
            }
            state[32] = 1;
            state[40..].copy_from_slice(parties);
        }
        save(state)
    }

    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        if input.state.len() != 232 {
            return MessageOutput::failure(INVALID);
        }
        let mut state = input.state.to_vec();
        let wallet = state[32] == 0;
        if let Caller::External(key) = input.caller {
            if !wallet
                || owner_key(&state, 0) != Some(key)
                || input.message.method_id() != generated::methods::ESCROW_COMMAND
            {
                return MessageOutput::failure(DENIED);
            }
            return wallet_command(state, input.message.body());
        }
        let CanonicalMessage::Internal(msg) = input.message else {
            return MessageOutput::failure(INVALID);
        };
        let src = msg.source;
        if input.caller != Caller::Internal(src) || msg.destination != input.destination {
            return MessageOutput::failure(DENIED);
        }
        let buyer = address(&state[40..]);
        let seller = address(&state[104..]);
        let arbiter = address(&state[168..]);
        let phase = state[33];
        let attempt = u32::from_le_bytes(state[36..40].try_into().unwrap());
        let extra: Vec<_> = msg
            .extra
            .iter()
            .map(|c| (c.currency_id, c.amount))
            .collect();
        if let Some(cb) = msg.callback {
            if msg.has_callback_request()
                || cb.cause_address != input.destination
                || cb.cause_msg_hash == [0; 32]
            {
                return MessageOutput::failure(INVALID);
            }
            if wallet {
                // Acknowledgements never authorize a transfer.
                return if src == buyer && msg.method_id == ACK {
                    save(state)
                } else {
                    MessageOutput::failure(DENIED)
                };
            }
            if msg.method_id != RESULT + u64::from(attempt) {
                return MessageOutput::failure(DENIED);
            }
            let (side, done, retry) = match phase {
                PAY_SELLER if src == seller => (1, PAID, RETRY_SELLER),
                PAY_BUYER if src == buyer => (2, REFUNDED, RETRY_BUYER),
                _ => return MessageOutput::failure(DENIED),
            };
            state[33] = match cb.status_code {
                0 if extra.is_empty() && msg.body == [side] => done,
                REFUSED
                    if msg.body.is_empty()
                        && matches!(extra.as_slice(), [(7, 11)] | [(2, _), (7, 11)]) =>
                {
                    retry
                }
                _ => return MessageOutput::failure(INVALID),
            };
            return save(state);
        }
        let &[op] = msg.body else {
            return MessageOutput::failure(INVALID);
        };
        if wallet {
            if src != buyer
                || msg.method_id != PAYOUT
                || !msg.has_callback_request()
                || !matches!(op, 1 | 2)
                || extra != [(7, 11)]
                || state[35] != 0
            {
                return MessageOutput::failure(DENIED);
            }
            if state[34] == 1 {
                return MessageOutput::failure(REFUSED);
            }
            state[35] = 1;
            let mut out = save(state);
            out.callback_result_body = vec![op];
            return out;
        }
        if msg.method_id != COMMAND
            || msg.callback_handler_method_id != Some(ACK)
            || (op == 1 && extra != [(7, 11)])
            || (op != 1 && !extra.is_empty())
        {
            return MessageOutput::failure(INVALID);
        }
        let (target, side, sending) = match (phase, op) {
            (EMPTY, 1) if src == buyer => {
                state[33] = HELD;
                return save(state);
            }
            (HELD, 4) if src == buyer || src == seller => {
                state[33] = DISPUTED;
                return save(state);
            }
            (HELD, 2) if src == buyer => (seller, 1, PAY_SELLER),
            (HELD, 3) if src == seller => (buyer, 2, PAY_BUYER),
            (DISPUTED, 5) if src == arbiter => (seller, 1, PAY_SELLER),
            (DISPUTED, 6) if src == arbiter => (buyer, 2, PAY_BUYER),
            (RETRY_SELLER, 7) if src == seller => (seller, 1, PAY_SELLER),
            (RETRY_BUYER, 7) if src == buyer => (buyer, 2, PAY_BUYER),
            _ => return MessageOutput::failure(DENIED),
        };
        let Some(next) = attempt.checked_add(1) else {
            return MessageOutput::failure(INVALID);
        };
        state[36..40].copy_from_slice(&next.to_le_bytes());
        state[33] = sending;
        send(state, target, PAYOUT, side, true, RESULT + u64::from(next))
    }
}
avm_contract_sdk::export_message_contract!(Escrow);
