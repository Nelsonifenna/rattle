use near_sdk::{
    env, near,
    serde_json::{json, Value},
    Gas, GasWeight, PanicOnDefault, PromiseError,
};

#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct YieldProbe {
    token: [u8; 32],
    created: u64,
    completed: u64,
    terminal: Option<String>,
}
#[near]
impl YieldProbe {
    pub fn revision() -> u8 {
        1
    }
    #[init]
    pub fn new() -> Self {
        Self {
            token: [0; 32],
            created: 0,
            completed: 0,
            terminal: None,
        }
    }
    #[private]
    pub fn begin(&mut self) {
        assert_eq!(self.created, 0);
        self.created = env::block_height();
        let pending =
            env::promise_yield_create("on_resume", b"{}", Gas::from_tgas(12), GasWeight(0), 11);
        self.token = env::read_register(11).unwrap().try_into().unwrap();
        env::promise_return(pending);
    }
    #[private]
    pub fn resume(&self) -> bool {
        env::promise_yield_resume(&self.token, b"approved")
    }
    #[private]
    pub fn on_resume(&mut self) {
        assert!(self.terminal.is_none());
        assert_eq!(env::promise_results_count(), 1);
        let status = match env::promise_result_checked(0, 8) {
            Ok(bytes) if bytes == b"approved" => "approved",
            Err(PromiseError::Failed) => "timeout",
            _ => env::panic_str("unexpected response"),
        };
        self.terminal = Some(status.to_string());
        self.completed = env::block_height();
    }
    pub fn status(&self) -> Value {
        json!({"token":self.token,"created":self.created,"completed":self.completed,"terminal":self.terminal})
    }
}
