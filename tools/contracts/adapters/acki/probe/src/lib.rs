#![forbid(unsafe_code)]
use avm_contract_sdk::{
    set_owner_key, AccountAddress, CallbackIntent, Caller, CanonicalMessage, Contract,
    CurrencyAmount, MessageInput, MessageOutput, OutboundIntent, StateUpdate,
};

// Serial experiments only. Wait for the previous callback before changing mode.
struct Probe;

impl Contract for Probe {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let mut state = vec![0; 48];
        set_owner_key(&mut state, 0, input.deploy().unwrap().owner_id()).unwrap();
        MessageOutput::success(StateUpdate::FullReplace(state))
    }

    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        let mut state = input.state.to_vec();
        let body = input.message.body();
        if let Caller::External(_) = input.caller {
            if input.message.method_id() == 0x77cc_d4b1_e316_7fcc && body.len() == 361 {
                let mut output = MessageOutput::success(StateUpdate::FullReplace(state));
                output.outbound_intents.push(OutboundIntent {
                    input_index: 0,
                    destination: AccountAddress {
                        dapp_id: body[..32].try_into().unwrap(),
                        account_id: body[32..64].try_into().unwrap(),
                    },
                    fuel_fee_shells: 0,
                    extra: Vec::new(),
                    method_id: 0,
                    body: body[64..].to_vec(),
                });
                return output;
            }
            if input.message.method_id() != 0x03b5_a44a_0796_f22f
                || body.len() != 97
                || !(1..=4).contains(&body[0])
            {
                return MessageOutput::failure(1600);
            }
            let mode = body[0];
            let amount = u128::from_le_bytes(body[65..81].try_into().unwrap());
            let reserve = u128::from_le_bytes(body[81..97].try_into().unwrap());
            state[32] = mode;
            if let Some(next) = state[33].checked_add(1) {
                state[33] = next;
            } else {
                return MessageOutput::failure(1603);
            }
            let mut output = MessageOutput::success(StateUpdate::FullReplace(state));
            output.outbound_intents.push(OutboundIntent {
                input_index: 0,
                destination: AccountAddress {
                    dapp_id: body[1..33].try_into().unwrap(),
                    account_id: body[33..65].try_into().unwrap(),
                },
                fuel_fee_shells: reserve,
                extra: vec![CurrencyAmount {
                    currency_id: 2,
                    amount,
                }],
                method_id: 1,
                body: vec![mode],
            });
            output.callback_intents.push(CallbackIntent {
                outbound_index: 0,
                handler_method_id: 2,
            });
            return output;
        }

        let CanonicalMessage::Internal(message) = input.message else {
            return MessageOutput::failure(1600);
        };
        if let Some(callback) = message.callback {
            if message.method_id != 2 {
                return MessageOutput::failure(1600);
            }
            if state[32] == 3 || state[32] == 4 {
                return MessageOutput::failure(1602);
            }
            if let Some(next) = state[35].checked_add(1) {
                state[35] = next;
            } else {
                return MessageOutput::failure(1603);
            }
            state[36..40].copy_from_slice(&callback.status_code.to_le_bytes());
        } else {
            if message.method_id != 1 {
                return MessageOutput::failure(1600);
            }
            if body.len() != 1 || !(1..=4).contains(&body[0]) {
                return MessageOutput::failure(1600);
            }
            if body[0] == 2 || body[0] == 4 {
                return MessageOutput::failure(1601);
            }
            if let Some(next) = state[34].checked_add(1) {
                state[34] = next;
            } else {
                return MessageOutput::failure(1603);
            }
        }
        MessageOutput::success(StateUpdate::FullReplace(state))
    }
}

avm_contract_sdk::export_message_contract!(Probe);
