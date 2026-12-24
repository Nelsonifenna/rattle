//! Control completion order with one extra receipt on the slower branch.
use near_sdk::{env, near, serde_json::json, Gas, NearToken, Promise, PromiseOrValue};

#[near(contract_state)]
#[derive(Default)]
pub struct Flow;

fn call(method: &str, args: Vec<u8>, gas: Gas) -> Promise {
    Promise::new(env::current_account_id()).function_call(
        method.to_owned(),
        args,
        NearToken::from_yoctonear(0),
        gas,
    )
}
fn branch(id: u8, slow: bool) -> Promise {
    let method = if slow { "relay" } else { "leaf" };
    call(
        method,
        json!({"id":id}).to_string().into_bytes(),
        Gas::from_tgas(30),
    )
}
#[near]
impl Flow {
    #[private]
    pub fn start(&mut self, slow: u8, detached: bool, starve: bool) -> PromiseOrValue<Vec<u8>> {
        assert!(slow == 1 || slow == 2);
        assert!(!env::storage_write(b"pending", b"1"));
        let gas = if starve {
            Gas::from_gas(10_000_000_000)
        } else {
            Gas::from_tgas(12)
        };
        let join =
            branch(1, slow == 1)
                .and(branch(2, slow == 2))
                .then(call("join", b"{}".to_vec(), gas));
        if detached {
            join.detach();
            PromiseOrValue::Value(vec![9])
        } else {
            PromiseOrValue::Promise(join)
        }
    }
    #[private]
    pub fn relay(&self, id: u8) -> Promise {
        call(
            "leaf",
            json!({"id":id}).to_string().into_bytes(),
            Gas::from_tgas(10),
        )
    }
    #[private]
    pub fn leaf(&mut self, id: u8) -> u8 {
        let mut order = env::storage_read(b"arrival").unwrap_or_default();
        assert!(!order.contains(&id));
        order.push(id);
        env::storage_write(b"arrival", &order);
        env::log_str(&format!("leaf {id}"));
        id
    }
    #[private]
    pub fn join(&mut self) -> Vec<u8> {
        assert_eq!(env::promise_results_count(), 2);
        let values = (0..2)
            .map(|i| {
                let raw = env::promise_result_checked(i, 16).unwrap();
                near_sdk::serde_json::from_slice::<u8>(&raw).unwrap()
            })
            .collect::<Vec<_>>();
        assert!(env::storage_remove(b"pending"));
        assert!(!env::storage_write(b"joined", &values));
        env::log_str("joined");
        values
    }
    #[private]
    pub fn overdraw(&mut self) {
        env::storage_write(b"will-rollback", b"written");
        env::storage_write(b"stake", &vec![0; 512 * 1024]);
        env::log_str("wrote both values");
    }
}

#[cfg(not(feature = "v2"))]
#[near]
impl Flow {
    #[private]
    pub fn send(&mut self, replacement: near_sdk::json_types::Base64VecU8) -> Promise {
        assert!(!env::storage_write(b"pending", b"version-1"));
        let receive = Promise::new(env::current_account_id())
            .deploy_contract(replacement.0)
            .function_call(
                "finish",
                b"{}".to_vec(),
                NearToken::from_yoctonear(0),
                Gas::from_tgas(20),
            );
        branch(1, false).then(receive)
    }
}

#[cfg(feature = "v2")]
#[near]
impl Flow {
    #[private]
    pub fn finish(&mut self) -> u8 {
        assert_eq!(env::promise_result_checked(0, 8).unwrap(), b"1");
        assert_eq!(env::storage_read(b"pending").unwrap(), b"version-1");
        env::storage_remove(b"pending");
        env::storage_write(b"settled", b"version-2");
        2
    }
}
