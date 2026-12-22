import "types"
contract Relay {
    storage: RelayState
    incomingMessages: Forward
    outgoingMessages: Add
}
fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty()) { return; }
    assert (in.body.remainingBitsCount() == 395 && in.body.remainingRefsCount() == 0) throw 400;
    assert (in.body.preloadUint(32) == 0x46574431) throw 400;
    val m = Forward.fromSlice(in.body);
    var s = RelayState.fromCell(contract.getData());
    assert (s.owner == in.senderAddress) throw 401;
    assert (m.q > s.issued) throw 402;
    s.issued = m.q;
    s.lastDest = m.dest;
    s.lastDelta = m.delta;
    s.failed = false;
    contract.setData(s.toCell());
    createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: m.dest, value: grams("0.1"),
        body: Add { q: m.q, delta: m.delta }
    }).send(SEND_MODE_REGULAR);
}
fun onBouncedMessage(in: InMessageBounced) {
    var b = in.bouncedBody;
    if (b.remainingBitsCount() != 160 || b.remainingRefsCount() != 0) { return; }
    if (b.loadUint(32) != 0xffffffff || b.preloadUint(32) != 0x41444431) { return; }
    val a = Add.fromSlice(b);
    var s = RelayState.fromCell(contract.getData());
    if (s.issued > 0 && in.senderAddress == s.lastDest && a.q == s.issued && a.delta == s.lastDelta) {
        s.failed = true;
        contract.setData(s.toCell());
    }
}
get fun latestFailed(): bool { return RelayState.fromCell(contract.getData()).failed; }
