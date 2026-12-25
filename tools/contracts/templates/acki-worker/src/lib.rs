#![forbid(unsafe_code)]
//! A local fixture peer. P holds a refusal, Q confirms success immediately.
use avm_contract_sdk::{
    owner_key, set_owner_key, AccountAddress, Caller, CanonicalMessage, Contract, MessageInput,
    MessageOutput, OutboundIntent, StateOutputMode, StateUpdate,
};
mod generated {
    include!(env!("AVM_CONTRACT_BINDINGS"));
}

const REQUEST: u64 = 0x7265_7365_7276_6501;
const CONFIRM: u64 = 0x7265_7365_7276_6502;
const HANDLER: u64 = 0x7265_7365_7276_6600;
const INVALID: u32 = 1510;
struct Peer;
fn reply(id: u64, version: u32, decision: u8) -> Vec<u8> {
    let mut body = id.to_le_bytes().to_vec();
    body.extend(version.to_le_bytes());
    body.push(decision);
    body
}

impl Contract for Peer {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let Ok(deploy) = input.deploy() else {
            return MessageOutput::failure(INVALID);
        };
        let [role @ (1 | 2)] = deploy.init_data() else {
            return MessageOutput::failure(INVALID);
        };
        let mut state = vec![0; 100];
        set_owner_key(&mut state, 0, deploy.owner_id()).unwrap();
        state[96] = *role;
        MessageOutput::success(StateUpdate::FullReplace(state))
    }
    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        if input.state.len() != 100
            || input.required_state_output_mode != StateOutputMode::FullReplace
        {
            return MessageOutput::failure(INVALID);
        }
        let mut state = input.state.to_vec();
        let body = input.message.body();
        let id = u64::from(state[96]);
        let vault = AccountAddress {
            dapp_id: state[32..64].try_into().unwrap(),
            account_id: state[64..96].try_into().unwrap(),
        };
        match (input.caller, input.message) {
            (Caller::External(key), _) if owner_key(&state, 0) == Some(key) => {
                if input.message.method_id() == generated::methods::PEER_BIND
                    && body.len() == 64
                    && body[..32] != [0; 32]
                    && body[32..] != [0; 32]
                    && state[32..96] == [0; 64]
                {
                    state[32..96].copy_from_slice(body);
                    return MessageOutput::success(StateUpdate::FullReplace(state));
                }
                // The stale notification deliberately exercises a rejected handler.
                if input.message.method_id() != generated::methods::PEER_CONFIRM
                    || id != 1
                    || state[97] != 1
                    || !matches!(body, [0] | [1])
                {
                    return MessageOutput::failure(INVALID);
                }
                let mut out = MessageOutput::success(StateUpdate::FullReplace(state));
                out.outbound_intents.push(OutboundIntent {
                    input_index: 0,
                    destination: vault,
                    fuel_fee_shells: 8,
                    extra: Vec::new(),
                    method_id: CONFIRM,
                    body: reply(id, u32::from(body[0]), 2),
                });
                out
            }
            (Caller::Internal(src), CanonicalMessage::Internal(msg))
                if src == vault
                    && msg.source == vault
                    && msg.method_id == REQUEST
                    && msg.callback.is_none()
                    && msg.callback_handler_method_id == Some(HANDLER + id)
                    && state[97] == 0
                    && body.len() == 40
                    && body[..8] == id.to_le_bytes()
                    && body[24..32] == id.to_le_bytes()
                    && body[32..] == id.to_le_bytes() =>
            {
                state[97] = 1;
                let mut out = MessageOutput::success(StateUpdate::FullReplace(state));
                out.callback_result_body = reply(id, 1, if id == 1 { 0 } else { 1 });
                out
            }
            _ => MessageOutput::failure(INVALID),
        }
    }
}
avm_contract_sdk::export_message_contract!(Peer);
