use near_sdk::borsh::{self, BorshDeserialize, BorshSerialize};
use near_sdk::serde::{Deserialize, Serialize};
use near_sdk::{env, near, AccountId, PanicOnDefault};
use std::collections::BTreeMap;
#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct Worker {
    owner: AccountId,
    vault: AccountId,
    version: u32,
    operations: BTreeMap<u64, Disposition>,
    fixture: Fixture,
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
}
#[derive(Serialize, Deserialize)]
#[serde(crate = "near_sdk::serde")]
struct Request {
    id: u64,
    amount: near_sdk::json_types::U128,
    beneficiary: AccountId,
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
    ) -> near_sdk::serde_json::Value {
        assert_eq!(env::predecessor_account_id(), self.vault, "vault only");
        assert!(!self.operations.contains_key(&id), "duplicate operation");
        let _r = Request {
            id,
            amount,
            beneficiary,
        };
        match self.fixture {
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
