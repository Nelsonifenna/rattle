#![forbid(unsafe_code)]
use avm_contract_sdk::{
    set_owner_key, AccountAddress, CallbackIntent, Caller, CanonicalMessage, Contract,
    CurrencyAmount, MessageInput, MessageOutput, OutboundIntent, StateUpdate,
};

struct Router;
impl Contract for Router {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let mut state = vec![0; 48];
        set_owner_key(&mut state, 0, input.deploy().unwrap().owner_id()).unwrap();
        MessageOutput::success(StateUpdate::FullReplace(state))
    }

    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        let mut state = input.state.to_vec();
        let body = input.message.body();
        if let Caller::External(_) = input.caller {
            if body.len() == 361 {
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
            assert_eq!(body.len(), 65);
            state[32] = body[0];
            state[33] += 1;
            let mut output = MessageOutput::success(StateUpdate::FullReplace(state));
            output.outbound_intents.push(OutboundIntent {
                input_index: 0,
                destination: AccountAddress {
                    dapp_id: body[1..33].try_into().unwrap(),
                    account_id: body[33..].try_into().unwrap(),
                },
                fuel_fee_shells: 8,
                extra: vec![
                    CurrencyAmount {
                        currency_id: 2,
                        amount: 5,
                    },
                    CurrencyAmount {
                        currency_id: 7,
                        amount: 11,
                    },
                ],
                method_id: 1,
                body: vec![body[0]],
            });
            output.callback_intents.push(CallbackIntent {
                outbound_index: 0,
                handler_method_id: 2,
            });
            return output;
        }
        let CanonicalMessage::Internal(msg) = input.message else {
            return MessageOutput::failure(1600);
        };
        if let Some(callback) = msg.callback {
            assert_eq!(msg.method_id, 2);
            if state[32] == 3 || state[32] == 4 {
                return MessageOutput::failure(1602);
            }
            state[35] += 1;
            state[36..40].copy_from_slice(&callback.status_code.to_le_bytes());
        } else {
            assert_eq!(msg.method_id, 1);
            if body[0] == 2 || body[0] == 4 {
                return MessageOutput::failure(1601);
            }
            state[34] += 1;
        }
        MessageOutput::success(StateUpdate::FullReplace(state))
    }
}
avm_contract_sdk::export_message_contract!(Router);
