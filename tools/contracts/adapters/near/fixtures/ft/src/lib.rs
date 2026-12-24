//! The token and receiver share one account to control the spend before resolution.
use near_contract_standards::fungible_token::{
    FungibleToken, FungibleTokenCore, FungibleTokenResolver,
};
use near_sdk::{
    env,
    json_types::U128,
    near,
    serde_json::{json, Value},
    AccountId, PanicOnDefault, PromiseOrValue,
};

#[near(contract_state)]
#[derive(PanicOnDefault)]
pub struct Token {
    token: FungibleToken,
    sink: AccountId,
    fail: bool,
}
#[near]
impl Token {
    #[init]
    pub fn new(sender: AccountId, sink: AccountId) -> Self {
        let mut token = FungibleToken::new(b"ft".to_vec());
        for actor in [&sender, &sink, &env::current_account_id()] {
            token.internal_register_account(actor)
        }
        token.internal_deposit(&sender, 10);
        Self {
            token,
            sink,
            fail: false,
        }
    }
    #[payable]
    pub fn ft_transfer_call(
        &mut self,
        receiver_id: AccountId,
        amount: U128,
        msg: String,
    ) -> PromiseOrValue<U128> {
        assert_eq!(receiver_id, env::current_account_id());
        let promise = self
            .token
            .ft_transfer_call(receiver_id, amount, None, msg.clone());
        if msg == "unregister" {
            assert_eq!(
                self.token.internal_storage_unregister(None),
                Some((env::predecessor_account_id(), 0))
            )
        }
        self.fail = msg == "fail-resolver";
        promise
    }
    #[private]
    pub fn ft_on_transfer(&mut self, sender_id: AccountId, amount: U128, msg: String) -> Value {
        assert_eq!(amount.0, 10);
        assert_ne!(sender_id, env::current_account_id());
        if msg == "fail-receiver" {
            env::panic_str("receiver failed")
        }
        self.token
            .internal_transfer(&env::current_account_id(), &self.sink, 7, None);
        match msg.as_str() {
            "oversize" => json!("x".repeat(64)),
            "malformed" => json!(false),
            _ => json!("8"),
        }
    }
    #[private]
    pub fn ft_resolve_transfer(
        &mut self,
        sender_id: AccountId,
        receiver_id: AccountId,
        amount: U128,
    ) -> U128 {
        let balance = self.token.ft_balance_of(receiver_id.clone()).0;
        env::log_str(&format!(
            "resolve {balance} {}",
            self.token.accounts.contains_key(&sender_id)
        ));
        assert!(!self.fail, "resolver failed");
        self.token
            .ft_resolve_transfer(sender_id, receiver_id, amount)
    }
    pub fn balances(&self, sender: AccountId) -> Value {
        let balance = |id| self.token.ft_balance_of(id).0.to_string();
        json!({"registered":self.token.accounts.contains_key(&sender), "sender":balance(sender),"receiver":balance(env::current_account_id()),
            "sink":balance(self.sink.clone()),"supply":self.token.ft_total_supply().0.to_string()})
    }
}
