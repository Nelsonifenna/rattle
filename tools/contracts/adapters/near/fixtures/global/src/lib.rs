//! Control the global code reference without changing the publisher's local code.
use near_sdk::{env, json_types::Base64VecU8, near, AccountId, Promise};

#[near(contract_state)]
#[derive(Default)]
pub struct Switch;
#[near]
impl Switch {
    #[private]
    pub fn publish(&self, module: Base64VecU8, by_id: bool) -> Promise {
        let p = Promise::new(env::current_account_id());
        if by_id {
            p.deploy_global_contract_by_account_id(module.0)
        } else {
            p.deploy_global_contract(module.0)
        }
    }
    #[private]
    pub fn select(
        &mut self,
        publisher: AccountId,
        digest: Option<[u8; 32]>,
        label: String,
    ) -> Promise {
        env::storage_write(b"owner", label.as_bytes());
        // More than one RPC page, with a different value on each actor.
        for n in 0..515u16 {
            env::storage_write(&n.to_be_bytes(), label.as_bytes());
        }
        let p = Promise::new(env::current_account_id());
        if let Some(h) = digest {
            p.use_global_contract(h)
        } else {
            p.use_global_contract_by_account_id(publisher)
        }
    }
}
