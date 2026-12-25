#[path = "../templates/common/domain.rs"]
mod domain;

#[test]
fn maximum_credit_and_version_change() {
    use domain::*;
    let initial = Ledger::new(u128::MAX, 7, 3, u128::MAX);
    let command = Command::Reserve {
        sender: 7,
        id: 1,
        amount: u128::MAX,
        beneficiary: 8,
        peer: 9,
        expected_version: 3,
    };
    let (mut pending, _) = transition(&initial, command.clone()).unwrap();
    assert_eq!(pending.free, 0);
    pending.version = 4;
    assert_eq!(transition(&pending, command), Err(Refusal::WrongVersion));
    let resolve = Command::Resolve {
        sender: 7,
        id: 1,
        peer: 9,
        disposition: Disposition::Succeeded,
        expected_version: 4,
    };
    let (terminal, _) = transition(&pending, resolve).unwrap();
    assert_eq!(terminal.completed[&8], u128::MAX);
    assert_eq!(terminal.consumed, vec![(1, 9)]);
}
