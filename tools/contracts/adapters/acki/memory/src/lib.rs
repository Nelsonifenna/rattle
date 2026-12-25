#![forbid(unsafe_code)]
use avm_contract_sdk::{set_owner_key, Contract, MessageInput, MessageOutput, StateUpdate};

struct Meter;
impl Contract for Meter {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let mut state = vec![0; 48];
        set_owner_key(&mut state, 16, input.deploy().unwrap().owner_id()).unwrap();
        MessageOutput::success(StateUpdate::FullReplace(state))
    }

    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        // Grow capacity without filling it. Page payment and compute are separate.
        let mut bytes = Vec::<u8>::with_capacity(26 * 1024 * 1024);
        bytes.push(input.message.body()[0]);
        std::hint::black_box(&bytes);
        for n in 0..20_000u32 {
            std::hint::black_box(n);
        }
        let mut state = input.state.to_vec();
        state[0] += bytes[0];
        MessageOutput::success(StateUpdate::FullReplace(state))
    }
}
avm_contract_sdk::export_message_contract!(Meter);
