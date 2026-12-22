import "types"
contract Counter {
    storage: CountState
    incomingMessages: Add
}
fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty()) { return; }
    assert (in.body.remainingBitsCount() == 128 && in.body.remainingRefsCount() == 0) throw 400;
    assert (in.body.preloadUint(32) == 0x41444431) throw 400;
    val a = Add.fromSlice(in.body);
    var s = CountState.fromCell(contract.getData());
    assert (s.owner == in.senderAddress) throw 401;
    assert (a.q > s.last) throw 402;
    assert (a.delta > 0 && a.delta <= 0xffffffff - s.n) throw 403;
    s.last = a.q;
    s.n += a.delta;
    contract.setData(s.toCell());
}
fun onBouncedMessage(_in: InMessageBounced) {}
get fun current(): int { return CountState.fromCell(contract.getData()).n; }
