#![forbid(unsafe_code)]
use avm_contract_sdk::{
    set_owner_key, AccountAddress, CallbackIntent, Caller, CanonicalMessage, Contract,
    CurrencyAmount, MessageInput, MessageOutput, OutboundIntent, StateUpdate,
};

// One request in flight. Record the reply even when the recipient never ran.
struct Limits;

impl Contract for Limits {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let mut state = vec![0; 48];
        set_owner_key(&mut state, 0, input.deploy().unwrap().owner_id()).unwrap();
        MessageOutput::success(StateUpdate::FullReplace(state))
    }

    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        let mut state = input.state.to_vec();
        let body = input.message.body();
        if let Caller::External(_) = input.caller {
            if body.len() != 80 || input.message.method_id() != 0x03b5_a44a_0796_f22f {
                return MessageOutput::failure(1600);
            }
            let mut out = MessageOutput::success(StateUpdate::FullReplace(state));
            out.outbound_intents.push(OutboundIntent {
                input_index: 0,
                destination: AccountAddress {
                    dapp_id: body[..32].try_into().unwrap(),
                    account_id: body[32..64].try_into().unwrap(),
                },
                fuel_fee_shells: u128::from_le_bytes(body[64..].try_into().unwrap()),
                extra: vec![CurrencyAmount {
                    currency_id: 2,
                    amount: 5,
                }],
                method_id: 1,
                body: vec![],
            });
            out.callback_intents.push(CallbackIntent {
                outbound_index: 0,
                handler_method_id: 2,
            });
            return out;
        }
        let CanonicalMessage::Internal(message) = input.message else {
            return MessageOutput::failure(1600);
        };
        if let Some(callback) = message.callback {
            if message.method_id != 2 {
                return MessageOutput::failure(1600);
            }
            state[32] = state[32].saturating_add(1);
            state[36..40].copy_from_slice(&callback.status_code.to_le_bytes());
        } else {
            if message.method_id != 1 {
                return MessageOutput::failure(1600);
            }
            // Fixed work. A one-SHELL budget must trap before the counter commits.
            let mut n = u32::from(state[33]);
            for _ in 0..100_000 {
                n = core::hint::black_box(n.wrapping_add(1));
            }
            state[33] = state[33].saturating_add(1);
            state[40..44].copy_from_slice(&n.to_le_bytes());
        }
        MessageOutput::success(StateUpdate::FullReplace(state))
    }
}
avm_contract_sdk::export_message_contract!(Limits);
