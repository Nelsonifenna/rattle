use near_sdk::borsh::{self, BorshDeserialize, BorshSerialize};
use near_sdk::serde::Serialize;
use near_sdk::{
    env, near, AccountId, Gas, GasWeight, PanicOnDefault, Promise, PromiseOrValue, YieldId,
};
use std::collections::BTreeMap;
#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct Worker {
    owner: AccountId,
    vault: AccountId,
    version: u32,
    operations: BTreeMap<u64, Disposition>,
    fixture: Fixture,
    waiting: BTreeMap<u64, (YieldId, bool, u128, AccountId)>,
}
#[derive(BorshDeserialize, BorshSerialize, Clone, Copy, PartialEq, Eq)]
enum Disposition {
    Succeeded,
    Refused,
}
#[derive(BorshDeserialize, BorshSerialize, Clone, Copy, PartialEq, Eq)]
enum Fixture {
    Success,
    Refusal,
    Fail,
    Malformed,
    Oversized,
    HeldSuccess,
    HeldMalformed,
}
#[derive(Serialize)]
#[serde(crate = "near_sdk::serde")]
struct Reply {
    id: u64,
    peer: AccountId,
    version: u32,
    disposition: &'static str,
}
#[near]
impl Worker {
    #[init]
    pub fn new(owner: AccountId, vault: AccountId, version: u32, fixture: String) -> Self {
        Self {
            owner,
            vault,
            version,
            operations: BTreeMap::new(),
            waiting: BTreeMap::new(),
            fixture: Self::parse_fixture(&fixture),
        }
    }
    pub fn set_fixture(&mut self, fixture: String) {
        assert_eq!(env::predecessor_account_id(), self.owner, "owner only");
        self.fixture = Self::parse_fixture(&fixture);
    }
    pub fn request(
        &mut self,
        id: u64,
        amount: near_sdk::json_types::U128,
        beneficiary: AccountId,
    ) -> PromiseOrValue<near_sdk::serde_json::Value> {
        assert_eq!(env::predecessor_account_id(), self.vault, "vault only");
        assert!(!self.operations.contains_key(&id), "duplicate operation");
        assert!(!self.waiting.contains_key(&id), "operation already waiting");
        PromiseOrValue::Value(match self.fixture {
            Fixture::HeldSuccess | Fixture::HeldMalformed => {
                let args =
                    near_sdk::serde_json::to_vec(&near_sdk::serde_json::json!({"id":id})).unwrap();
                let (promise, token) =
                    Promise::new_yield("finish", args, Gas::from_tgas(8), GasWeight(0));
                self.waiting.insert(
                    id,
                    (
                        token,
                        self.fixture == Fixture::HeldSuccess,
                        amount.0,
                        beneficiary,
                    ),
                );
                return PromiseOrValue::Promise(promise);
            }
            Fixture::Success => {
                self.operations.insert(id, Disposition::Succeeded);
                self.reply(id, "succeeded")
            }
            Fixture::Refusal => {
                self.operations.insert(id, Disposition::Refused);
                self.reply(id, "refused")
            }
            Fixture::Fail => env::panic_str("fixture peer failure"),
            Fixture::Malformed | Fixture::Oversized => {
                self.operations.insert(id, Disposition::Refused);
                let body = if self.fixture == Fixture::Malformed {
                    "invalid-reply".to_owned()
                } else {
                    "x".repeat(65537)
                };
                near_sdk::serde_json::Value::String(body)
            }
        })
    }
    pub fn waiting(&self, id: u64) -> Option<(near_sdk::json_types::U128, AccountId)> {
        self.waiting
            .get(&id)
            .map(|(_, _, amount, beneficiary)| ((*amount).into(), beneficiary.clone()))
    }
    pub fn release(&self, id: u64) {
        assert_eq!(env::predecessor_account_id(), self.owner, "owner only");
        let (token, _, _, _) = self.waiting.get(&id).expect("no pending operation");
        token.resume(b"release").expect("expired operation");
    }
    #[private]
    pub fn finish(&mut self, id: u64) -> near_sdk::serde_json::Value {
        assert_eq!(env::promise_results_count(), 1);
        assert_eq!(
            env::promise_result_checked(0, 7).expect("yield expired"),
            b"release"
        );
        let (_, success, _, _) = self.waiting.remove(&id).expect("no pending operation");
        if success {
            self.operations.insert(id, Disposition::Succeeded);
            self.reply(id, "succeeded")
        } else {
            self.operations.insert(id, Disposition::Refused);
            near_sdk::serde_json::Value::String("invalid-reply".into())
        }
    }
    pub fn confirm_refusal(&self, id: u64) -> near_sdk::Promise {
        assert_eq!(env::predecessor_account_id(), self.owner, "owner only");
        assert!(
            self.operations.get(&id) == Some(&Disposition::Refused),
            "no definitive refusal"
        );
        near_sdk::Promise::new(self.vault.clone()).function_call(
            "recover_refusal".to_string(),
            near_sdk::serde_json::to_vec(&near_sdk::serde_json::json!({"id":id,"peer":env::current_account_id(),"evidence_version":self.version})).unwrap(),
            near_sdk::NearToken::from_yoctonear(0),near_sdk::Gas::from_tgas(15))
    }
    fn parse_fixture(s: &str) -> Fixture {
        match s {
            "held-success" => Fixture::HeldSuccess,
            "held-malformed" => Fixture::HeldMalformed,
            "success" => Fixture::Success,
            "refusal" => Fixture::Refusal,
            "fail" => Fixture::Fail,
            "malformed" => Fixture::Malformed,
            "oversized" => Fixture::Oversized,
            _ => env::panic_str("unknown fixture"),
        }
    }
    fn reply(&self, id: u64, disposition: &'static str) -> near_sdk::serde_json::Value {
        near_sdk::serde_json::to_value(&Reply {
            id,
            peer: env::current_account_id(),
            version: self.version,
            disposition,
        })
        .unwrap()
    }
}
