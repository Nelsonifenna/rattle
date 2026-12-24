use near_sdk::borsh::{self, BorshDeserialize, BorshSerialize};
use near_sdk::serde::{Deserialize, Serialize};
use near_sdk::{near, store::LazyOption, BorshStorageKey, PanicOnDefault};

#[derive(BorshStorageKey, BorshSerialize)]
enum Prefix {
    Snapshot,
}

#[derive(BorshDeserialize, BorshSerialize, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(crate = "near_sdk::serde")]
#[borsh(crate = "near_sdk::borsh")]
pub struct Snapshot {
    pub amount: near_sdk::json_types::U128,
    pub label: String,
}

#[near(contract_state(key = b"WC-CODEC"))]
#[derive(PanicOnDefault)]
pub struct CodecFixture {
    snapshot: LazyOption<Snapshot>,
}

#[near]
impl CodecFixture {
    pub fn revision() -> u8 {
        2
    }
    #[init]
    pub fn new() -> Self {
        Self {
            snapshot: LazyOption::new(Prefix::Snapshot, None),
        }
    }

    pub fn write_snapshot(&mut self, amount: near_sdk::json_types::U128, label: String) {
        self.snapshot.set(Some(Snapshot { amount, label }));
    }

    /// Receive one raw little-endian Borsh u128 and return it in Borsh.
    #[result_serializer(borsh)]
    pub fn echo_borsh(&self, #[serializer(borsh)] amount: u128) -> u128 {
        amount
    }

    /// JSON U128 roundtrip preserves decimal strings beyond u64.
    pub fn echo_json(&self, amount: near_sdk::json_types::U128) -> near_sdk::json_types::U128 {
        amount
    }

    /// Encode state loaded after the method's lazy value has been read from storage.
    pub fn view_state(&self) -> Vec<u8> {
        self.snapshot
            .as_ref()
            .map(|s| near_sdk::borsh::to_vec(s).expect("encode snapshot"))
            .unwrap_or_default()
    }
}
