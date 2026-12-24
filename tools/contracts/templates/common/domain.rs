//! Pure application-credit ledger shared by generated SDK wrappers.
//! Amounts are integer credits. Native gas, deposits and refunds are excluded.

extern crate alloc;
use alloc::{collections::BTreeMap, vec::Vec};

pub type Amount = u128;
pub type OperationId = u64;
pub type Beneficiary = u64;
pub type Peer = u64;
pub type Sender = u64;
pub type Version = u32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Disposition {
    Succeeded,
    Refused,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ticket {
    pub amount: Amount,
    pub beneficiary: Beneficiary,
    pub peer: Peer,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ledger {
    pub free: Amount,
    pub pending: BTreeMap<OperationId, Ticket>,
    pub completed: BTreeMap<Beneficiary, Amount>,
    /// Terminal operation IDs retain their original peer and insertion order.
    pub consumed: Vec<(OperationId, Peer)>,
    pub authorized_sender: Sender,
    pub version: Version,
    pub max_amount: Amount,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Command {
    Reserve {
        sender: Sender,
        id: OperationId,
        amount: Amount,
        beneficiary: Beneficiary,
        peer: Peer,
        expected_version: Version,
    },
    Resolve {
        sender: Sender,
        id: OperationId,
        peer: Peer,
        disposition: Disposition,
        expected_version: Version,
    },
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Effect {
    Request {
        id: OperationId,
        amount: Amount,
        beneficiary: Beneficiary,
        peer: Peer,
    },
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    WrongSender,
    WrongVersion,
    ZeroAmount,
    AmountTooLarge,
    InsufficientFree,
    ReusedId,
    UnknownOperation,
    WrongPeer,
    ArithmeticOverflow,
}

impl Ledger {
    pub fn new(
        free: Amount,
        authorized_sender: Sender,
        version: Version,
        max_amount: Amount,
    ) -> Self {
        Self {
            free,
            pending: BTreeMap::new(),
            completed: BTreeMap::new(),
            consumed: Vec::new(),
            authorized_sender,
            version,
            max_amount,
        }
    }
    fn used(&self, id: OperationId) -> bool {
        self.pending.contains_key(&id) || self.consumed.iter().any(|(used, _)| *used == id)
    }
}

/// Validates the complete business command and returns the sole next state and effects.
pub fn transition(ledger: &Ledger, command: Command) -> Result<(Ledger, Vec<Effect>), Refusal> {
    let (sender, version) = match &command {
        Command::Reserve {
            sender,
            expected_version,
            ..
        }
        | Command::Resolve {
            sender,
            expected_version,
            ..
        } => (*sender, *expected_version),
    };
    if sender != ledger.authorized_sender {
        return Err(Refusal::WrongSender);
    }
    if version != ledger.version {
        return Err(Refusal::WrongVersion);
    }
    let mut next = ledger.clone();
    let mut effects = Vec::new();
    match command {
        Command::Reserve {
            id,
            amount,
            beneficiary,
            peer,
            ..
        } => {
            if ledger.used(id) {
                return Err(Refusal::ReusedId);
            }
            if amount == 0 {
                return Err(Refusal::ZeroAmount);
            }
            if amount > ledger.max_amount {
                return Err(Refusal::AmountTooLarge);
            }
            if amount > ledger.free {
                return Err(Refusal::InsufficientFree);
            }
            next.free = ledger
                .free
                .checked_sub(amount)
                .ok_or(Refusal::ArithmeticOverflow)?;
            next.pending.insert(
                id,
                Ticket {
                    amount,
                    beneficiary,
                    peer,
                },
            );
            effects.push(Effect::Request {
                id,
                amount,
                beneficiary,
                peer,
            });
        }
        Command::Resolve {
            id,
            peer,
            disposition,
            ..
        } => {
            if let Some((_, bound_peer)) = ledger.consumed.iter().find(|(used, _)| *used == id) {
                if *bound_peer != peer {
                    return Err(Refusal::WrongPeer);
                }
                return Ok((ledger.clone(), effects));
            }
            let ticket = ledger.pending.get(&id).ok_or(Refusal::UnknownOperation)?;
            if ticket.peer != peer {
                return Err(Refusal::WrongPeer);
            }
            let ticket = ticket.clone();
            next.pending.remove(&id);
            next.consumed.push((id, ticket.peer));
            if disposition == Disposition::Succeeded {
                let old = next
                    .completed
                    .get(&ticket.beneficiary)
                    .copied()
                    .unwrap_or(0);
                let value = old
                    .checked_add(ticket.amount)
                    .ok_or(Refusal::ArithmeticOverflow)?;
                next.completed.insert(ticket.beneficiary, value);
            } else {
                next.free = next
                    .free
                    .checked_add(ticket.amount)
                    .ok_or(Refusal::ArithmeticOverflow)?;
            }
        }
    }
    Ok((next, effects))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn reserve(
        l: &Ledger,
        id: u64,
        a: u128,
        b: u64,
        p: u64,
    ) -> Result<(Ledger, Vec<Effect>), Refusal> {
        transition(
            l,
            Command::Reserve {
                sender: 7,
                id,
                amount: a,
                beneficiary: b,
                peer: p,
                expected_version: 3,
            },
        )
    }
    fn resolve(
        l: &Ledger,
        id: u64,
        p: u64,
        d: Disposition,
    ) -> Result<(Ledger, Vec<Effect>), Refusal> {
        transition(
            l,
            Command::Resolve {
                sender: 7,
                id,
                peer: p,
                disposition: d,
                expected_version: 3,
            },
        )
    }
    #[test]
    fn six_step_trace_and_duplicate_resolution() {
        let l = Ledger::new(10, 7, 3, 10);
        let (l, e) = reserve(&l, 1, 4, 10, 90).unwrap();
        assert_eq!(l.free, 6);
        assert_eq!(e.len(), 1);
        let (l, e) = reserve(&l, 2, 3, 20, 91).unwrap();
        assert_eq!(l.free, 3);
        assert_eq!(l.pending.len(), 2);
        assert_eq!(e.len(), 1);
        let (l, _) = resolve(&l, 2, 91, Disposition::Succeeded).unwrap();
        assert_eq!(l.free, 3);
        assert_eq!(l.completed[&20], 3);
        assert_eq!(l.pending.len(), 1);
        // Failed callback commit is represented by retaining the exact prior state.
        assert_eq!(l.pending[&1].amount, 4);
        assert_eq!(l.free, 3);
        let (l, _) = resolve(&l, 1, 90, Disposition::Refused).unwrap();
        assert_eq!(l.free, 7);
        assert!(l.pending.is_empty());
        assert_eq!(l.completed[&20], 3);
        let (again, e) = resolve(&l, 1, 90, Disposition::Succeeded).unwrap();
        assert_eq!(again, l);
        assert!(e.is_empty());
    }
    #[test]
    fn wrong_peer_and_sender_refuse_without_mutation() {
        let l = Ledger::new(5, 7, 3, 5);
        let (l, _) = reserve(&l, 1, 2, 8, 90).unwrap();
        assert_eq!(
            resolve(&l, 1, 91, Disposition::Succeeded),
            Err(Refusal::WrongPeer)
        );
        let r = transition(
            &l,
            Command::Resolve {
                sender: 8,
                id: 1,
                peer: 90,
                disposition: Disposition::Succeeded,
                expected_version: 3,
            },
        );
        assert_eq!(r, Err(Refusal::WrongSender));
        assert_eq!(l.free, 3);
        assert_eq!(l.pending.len(), 1);
    }
    #[test]
    fn terminal_peer_is_retained_and_checked_before_idempotent_noop() {
        for original in [Disposition::Succeeded, Disposition::Refused] {
            let l = Ledger::new(10, 7, 3, 10);
            let (l, _) = reserve(&l, 1, 4, 10, 90).unwrap();
            let (terminal, _) = resolve(&l, 1, 90, original).unwrap();
            assert_eq!(terminal.consumed, vec![(1, 90)]);

            for disposition in [Disposition::Succeeded, Disposition::Refused] {
                let (same, effects) = resolve(&terminal, 1, 90, disposition).unwrap();
                assert_eq!(same, terminal);
                assert!(effects.is_empty());
                assert_eq!(
                    resolve(&terminal, 1, 91, disposition),
                    Err(Refusal::WrongPeer)
                );
            }
            assert_eq!(reserve(&terminal, 1, 4, 10, 90), Err(Refusal::ReusedId));
            let unauthorized = transition(
                &terminal,
                Command::Resolve {
                    sender: 8,
                    id: 1,
                    peer: 90,
                    disposition: Disposition::Refused,
                    expected_version: 3,
                },
            );
            assert_eq!(unauthorized, Err(Refusal::WrongSender));
        }
    }

    #[test]
    fn consumed_peer_order_is_stable() {
        let l = Ledger::new(10, 7, 3, 10);
        let (l, _) = reserve(&l, 1, 2, 10, 90).unwrap();
        let (l, _) = reserve(&l, 2, 2, 20, 91).unwrap();
        let (l, _) = resolve(&l, 2, 91, Disposition::Succeeded).unwrap();
        let (l, _) = resolve(&l, 1, 90, Disposition::Refused).unwrap();
        assert_eq!(l.consumed, vec![(2, 91), (1, 90)]);
    }

    #[test]
    fn zero_max_over_limit_and_reused_id() {
        let l = Ledger::new(10, 7, 3, 5);
        assert_eq!(reserve(&l, 1, 0, 1, 2), Err(Refusal::ZeroAmount));
        assert_eq!(reserve(&l, 1, 6, 1, 2), Err(Refusal::AmountTooLarge));
        let (l, _) = reserve(&l, 1, 5, 1, 2).unwrap();
        assert_eq!(l.free, 5);
        assert_eq!(reserve(&l, 1, 1, 1, 2), Err(Refusal::ReusedId));
    }
}
