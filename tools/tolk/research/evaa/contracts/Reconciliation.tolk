// Observe one supplier and one borrower for a single asset
struct Books {
    consistent: bool
}

struct (0x424F4F4B) Snapshot {
    supplied: uint64
    borrowed: uint64
    poolSupply: uint64
    poolBorrow: uint64
}

contract Reconciliation {
    storage: Books
    incomingMessages: Snapshot
}

fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty()) {
        return;
    }
    assert (in.body.remainingBitsCount() == 288 && in.body.remainingRefsCount() == 0) throw 400;
    assert (in.body.preloadUint(32) == 0x424F4F4B) throw 400;
    val m = Snapshot.fromSlice(in.body);
    val consistent = m.supplied == m.poolSupply && m.borrowed == m.poolBorrow;
    contract.setData(Books { consistent }.toCell());
}

fun onBouncedMessage(_in: InMessageBounced) {}
