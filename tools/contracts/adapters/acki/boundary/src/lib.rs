#![forbid(unsafe_code)]
use avm_contract_sdk::{
    set_owner_key, Contract, MessageInput, MessageOutput, StateOutputMode, StatePatch, StateUpdate,
};

// This fixture has a 32-byte owner slot and only one currency in the account.
const START: usize = 65_535 - 59;
struct Boundary;
impl Contract for Boundary {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let mut state = vec![0xa5; START];
        set_owner_key(&mut state, 0, input.deploy().unwrap().owner_id()).unwrap();
        MessageOutput::success(StateUpdate::FullReplace(state))
    }

    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        let command = input.message.body()[0];
        let index = input.state.len() - 1;
        let patch = || StatePatch {
            offset: index as u32,
            old_len: 1,
            new_bytes: vec![0x5a],
        };
        let update = match command {
            1 | 2 => {
                assert_eq!(
                    input.required_state_output_mode,
                    StateOutputMode::FullReplace
                );
                assert_eq!(input.state.len(), START + command as usize - 1);
                let mut data = input.state.to_vec();
                data.push(command);
                StateUpdate::FullReplace(data)
            }
            3 => {
                assert_eq!(
                    input.required_state_output_mode,
                    StateOutputMode::DataPatchList
                );
                assert_eq!(input.state.len(), START + 2);
                StateUpdate::DataPatchList(vec![patch()])
            }
            4 => StateUpdate::FullReplace(input.state.to_vec()),
            5 => StateUpdate::DataPatchList(vec![patch(), patch()]),
            _ => return MessageOutput::failure(1500),
        };
        MessageOutput::success(update)
    }
}
avm_contract_sdk::export_message_contract!(Boundary);
