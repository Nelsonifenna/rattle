use near_sdk::borsh::{self, BorshDeserialize, BorshSerialize};
use near_sdk::serde::{Deserialize, Serialize};
use near_sdk::{
    near,
    store::{LazyOption, LookupMap},
    BorshStorageKey, PanicOnDefault,
};

#[derive(BorshStorageKey, BorshSerialize)]
enum Prefix {
    Snapshot,
    Left,
    Right,
    Dropped,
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
    left: LookupMap<u8, u8>,
    right: LookupMap<u8, u8>,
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
            left: LookupMap::new(Prefix::Left),
            right: LookupMap::new(Prefix::Right),
        }
    }

    pub fn write_snapshot(&mut self, amount: near_sdk::json_types::U128, label: String) {
        self.snapshot.set(Some(Snapshot { amount, label }));
    }

    pub fn write_collections(&mut self) {
        self.left.insert(1, 11);
        self.right.insert(1, 22);
    }

    pub fn delete_left(&mut self) -> Option<u8> {
        self.left.remove(&1)
    }

    /// Flush a local map on drop before returning.
    pub fn write_dropped_collection(&mut self) {
        let mut collection: LookupMap<u8, u8> = LookupMap::new(Prefix::Dropped);
        collection.insert(7, 77);
        drop(collection);
    }

    pub fn collection_values(&self) -> (Option<u8>, Option<u8>, Option<u8>) {
        (
            self.left.get(&1).copied(),
            self.right.get(&1).copied(),
            LookupMap::<u8, u8>::new(Prefix::Dropped).get(&7).copied(),
        )
    }

    /// Two maps with one prefix alias the same native key. Refuse before that ambiguity can commit.
    pub fn collision_probe(&mut self) {
        let mut first: LookupMap<u8, u8> = LookupMap::new(Prefix::Left);
        let mut second: LookupMap<u8, u8> = LookupMap::new(Prefix::Left);
        first.insert(9, 41);
        first.flush();
        assert_eq!(second.get(&9), Some(&41), "unexpected storage key");
        assert!(second.insert(9, 42).is_none(), "storage prefix collision");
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
