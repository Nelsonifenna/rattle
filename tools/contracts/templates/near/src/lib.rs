mod domain;
use domain::{transition, Command, Disposition, Effect, Ledger};
use near_sdk::borsh::{self, BorshDeserialize, BorshSerialize};
use near_sdk::serde::{Deserialize, Serialize};
use near_sdk::{env, near, AccountId, Gas, NearToken, PanicOnDefault, Promise};
use std::collections::BTreeMap;

const CALLBACK_GAS: Gas = Gas::from_tgas(10);

fn reject(cause: &str) -> ! {
    env::log_str(cause);
    env::panic_str(cause);
}

#[derive(BorshDeserialize, BorshSerialize, Serialize, Deserialize, Clone)]
#[serde(crate = "near_sdk::serde")]
pub struct TicketView {
    pub amount: String,
    pub beneficiary: u64,
    pub peer: u64,
}

#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct Contract {
    free: u128,
    pending: BTreeMap<u64, TicketView>,
    completed: BTreeMap<u64, u128>,
    consumed: Vec<(u64, u64)>,
    accounts: Vec<AccountId>,
    authorized_sender: AccountId,
    max_amount: u128,
    version: u32,
}

#[near]
impl Contract {
    #[init]
    pub fn new(
        free: near_sdk::json_types::U128,
        max_amount: near_sdk::json_types::U128,
        authorized_sender: AccountId,
    ) -> Self {
        let accounts = vec![authorized_sender.clone()];
        Self {
            free: free.0,
            pending: BTreeMap::new(),
            completed: BTreeMap::new(),
            consumed: Vec::new(),
            accounts,
            authorized_sender,
            max_amount: max_amount.0,
            version: 1,
        }
    }

    /// Records a ticket and schedules exactly one peer request and private callback.
    pub fn reserve(
        &mut self,
        id: u64,
        amount: near_sdk::json_types::U128,
        beneficiary: AccountId,
        peer: AccountId,
    ) {
        let sender = env::predecessor_account_id();
        assert_eq!(sender, self.authorized_sender, "unauthorized sender");
        let beneficiary_key = self.account_key(beneficiary);
        let peer_key = self.account_key(peer.clone());
        let ledger = self.ledger();
        let (next, effects) = transition(
            &ledger,
            Command::Reserve {
                sender: 1,
                id,
                amount: amount.0,
                beneficiary: beneficiary_key,
                peer: peer_key,
                expected_version: self.version,
            },
        )
        .unwrap_or_else(|e| env::panic_str(&format!("domain refusal: {e:?}")));
        self.apply(next);
        for effect in effects {
            let Effect::Request { id, amount, .. } = effect;
            Promise::new(peer.clone())
                .function_call(
                    "request".to_string(),
                    near_sdk::serde_json::to_vec(&RequestArgs {
                        id,
                        amount: amount.into(),
                        beneficiary: self.account(beneficiary_key).clone(),
                    })
                    .unwrap(),
                    NearToken::from_yoctonear(0),
                    Gas::from_tgas(30),
                )
                .then(
                    Promise::new(env::current_account_id()).function_call(
                        "resolve".to_string(),
                        near_sdk::serde_json::to_vec(&ResolveArgs {
                            id,
                            peer: peer.clone(),
                        })
                        .unwrap(),
                        NearToken::from_yoctonear(0),
                        CALLBACK_GAS,
                    ),
                )
                .detach();
        }
    }

    /// A failed callback leaves the reservation pending
    #[private]
    pub fn resolve(&mut self, id: u64, peer: AccountId) -> bool {
        let peer_key = self.account_key(peer.clone());
        assert_eq!(env::promise_results_count(), 1, "expected one peer result");
        let results = match env::promise_result_checked(0, 64 * 1024) {
            Ok(raw) => raw,
            Err(near_sdk::PromiseError::Failed) => reject("peer receipt failed"),
            Err(near_sdk::PromiseError::TooLong(_)) => reject("peer result too large"),
            Err(_) => reject("peer result unavailable"),
        };
        let disposition = match near_sdk::serde_json::from_slice::<PeerReply>(&results) {
            Ok(reply) if reply.id == id && reply.version == self.version && reply.peer == peer => {
                reply.disposition.into()
            }
            Ok(_) => reject("peer response binding mismatch"),
            Err(_) => reject("peer result malformed"),
        };
        let ledger = self.ledger();
        let result = transition(
            &ledger,
            Command::Resolve {
                sender: 1,
                id,
                peer: peer_key,
                disposition,
                expected_version: self.version,
            },
        )
        .unwrap_or_else(|e| env::panic_str(&format!("domain refusal: {e:?}")));
        self.apply(result.0);
        true
    }

    /// The bound peer can confirm a definitive refusal after its first reply failed
    pub fn recover_refusal(&mut self, id: u64, peer: AccountId, evidence_version: u32) {
        assert_eq!(
            env::predecessor_account_id(),
            peer,
            "peer confirmation required"
        );
        assert_eq!(evidence_version, self.version, "recovery version mismatch");
        let peer_key = self
            .accounts
            .iter()
            .position(|v| v == &peer)
            .expect("unknown recovery peer") as u64;
        let ledger = self.ledger();
        let next = transition(
            &ledger,
            Command::Resolve {
                sender: 1,
                id,
                peer: peer_key,
                disposition: Disposition::Refused,
                expected_version: self.version,
            },
        )
        .unwrap_or_else(|e| reject(&format!("domain refusal: {e:?}")))
        .0;
        self.apply(next);
    }

    pub fn state(&self) -> StateView {
        StateView {
            consumed: self.consumed.iter().map(|(id, _)| *id).collect(),
            consumed_peers: self
                .consumed
                .iter()
                .map(|(_, peer)| self.account(*peer).clone())
                .collect(),
            free: self.free.into(),
            pending: self
                .pending
                .iter()
                .map(|(id, t)| PendingView {
                    id: *id,
                    amount: t.amount.clone(),
                    beneficiary: self.account(t.beneficiary).clone(),
                    peer: self.account(t.peer).clone(),
                })
                .collect(),
            completed: self
                .completed
                .iter()
                .map(|(k, v)| (self.account(*k).clone(), (*v).into()))
                .collect(),
        }
    }

    pub fn balance(&self, beneficiary: AccountId) -> near_sdk::json_types::U128 {
        let key = self
            .accounts
            .iter()
            .position(|a| a == &beneficiary)
            .map(|i| i as u64);
        near_sdk::json_types::U128(
            key.and_then(|k| self.completed.get(&k).copied())
                .unwrap_or(0),
        )
    }
    pub fn free(&self) -> near_sdk::json_types::U128 {
        near_sdk::json_types::U128(self.free)
    }
}

#[derive(Serialize)]
#[serde(crate = "near_sdk::serde")]
pub struct StateView {
    /// Legacy ID list, kept in terminal order.
    consumed: Vec<u64>,
    /// Peer at the same index as `consumed`.
    consumed_peers: Vec<AccountId>,
    free: near_sdk::json_types::U128,
    pending: Vec<PendingView>,
    completed: Vec<(AccountId, near_sdk::json_types::U128)>,
}
#[derive(Serialize)]
#[serde(crate = "near_sdk::serde")]
pub struct PendingView {
    id: u64,
    amount: String,
    beneficiary: AccountId,
    peer: AccountId,
}

#[derive(Serialize)]
#[serde(crate = "near_sdk::serde")]
struct RequestArgs {
    id: u64,
    amount: near_sdk::json_types::U128,
    beneficiary: AccountId,
}
#[derive(Serialize)]
#[serde(crate = "near_sdk::serde")]
struct ResolveArgs {
    id: u64,
    peer: AccountId,
}
#[derive(Deserialize)]
#[serde(crate = "near_sdk::serde")]
struct PeerReply {
    id: u64,
    peer: AccountId,
    version: u32,
    disposition: DispositionWire,
}
#[derive(Deserialize)]
#[serde(crate = "near_sdk::serde", rename_all = "snake_case")]
enum DispositionWire {
    Succeeded,
    Refused,
}
impl From<DispositionWire> for Disposition {
    fn from(x: DispositionWire) -> Self {
        match x {
            DispositionWire::Succeeded => Self::Succeeded,
            DispositionWire::Refused => Self::Refused,
        }
    }
}

impl Contract {
    fn account_key(&mut self, a: AccountId) -> u64 {
        if let Some(i) = self.accounts.iter().position(|v| v == &a) {
            i as u64
        } else {
            let i = self.accounts.len() as u64;
            self.accounts.push(a);
            i
        }
    }
    fn account(&self, k: u64) -> &AccountId {
        self.accounts
            .get(k as usize)
            .unwrap_or_else(|| env::panic_str("invalid account index"))
    }
    fn ledger(&self) -> Ledger {
        let mut l = Ledger::new(self.free, 1, self.version, self.max_amount);
        l.consumed = self.consumed.clone();
        for (id, t) in &self.pending {
            l.pending.insert(
                *id,
                domain::Ticket {
                    amount: t.amount.parse().expect("invalid stored amount"),
                    beneficiary: t.beneficiary,
                    peer: t.peer,
                },
            );
        }
        l.completed = self.completed.clone();
        l
    }
    fn apply(&mut self, l: Ledger) {
        self.free = l.free;
        self.consumed = l.consumed;
        self.completed = l.completed;
        self.pending = l
            .pending
            .into_iter()
            .map(|(id, t)| {
                (
                    id,
                    TicketView {
                        amount: t.amount.to_string(),
                        beneficiary: t.beneficiary,
                        peer: t.peer,
                    },
                )
            })
            .collect();
    }
}
