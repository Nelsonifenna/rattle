#![forbid(unsafe_code)]
use avm_contract_sdk::{
    set_owner_key, BatchContract, BatchInput, BatchOutput, Contract, MessageInput, MessageOutput,
    OutboundIntent, StateUpdate,
};

struct Counter;
impl Contract for Counter {
    fn init(input: MessageInput<'_>) -> MessageOutput {
        let mut state = vec![0; 48];
        let deployment = input.deploy().unwrap();
        set_owner_key(&mut state, 16, deployment.owner_id()).unwrap();
        MessageOutput::success(StateUpdate::FullReplace(state))
    }
    fn process_message(input: MessageInput<'_>) -> MessageOutput {
        let mut state = input.state.to_vec();
        let op = input.message.body()[0];
        let mut output = MessageOutput::success(StateUpdate::FullReplace(state.clone()));
        if op == 3 || op == 6 {
            for value in if op == 3 { [1, 2] } else { [4, 5] } {
                output.outbound_intents.push(OutboundIntent {
                    input_index: 0,
                    destination: input.destination,
                    fuel_fee_shells: 20,
                    extra: Vec::new(),
                    method_id: input.message.method_id(),
                    body: vec![value],
                })
            }
        } else {
            let index = state[1] as usize;
            assert!(index < 4);
            state[12 + index] = op;
            state[1] += 1;
            state[2] += op;
            output.state_update = Some(StateUpdate::FullReplace(state));
        }
        output
    }
}
impl BatchContract for Counter {
    fn process_batch(input: BatchInput<'_>) -> BatchOutput {
        let mut state = input.state.to_vec();
        state[0] += 1;
        let mut codes = Vec::new();
        for (index, message) in input.messages().enumerate() {
            let message = message.unwrap();
            let command = message.body()[0];
            // Trigger an isolated retry after a speculative state update.
            if command == 5 {
                panic!("controlled batch failure")
            }
            state[2] += command;
            state[3] = input.message_count() as u8;
            state[4 + index] = command;
            codes.push(0);
        }
        BatchOutput {
            state_update: StateUpdate::FullReplace(state),
            status_codes: codes,
            outbound_intents: Vec::new(),
            event_intents: Vec::new(),
        }
    }
}
avm_contract_sdk::export_batch_contract!(Counter);
