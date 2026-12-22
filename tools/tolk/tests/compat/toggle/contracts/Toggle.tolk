struct ToggleState { enabled: bool number: uint16 }
struct (0x464c4950) Flip { number: uint16 }
contract Toggle {
    storage: ToggleState
    incomingMessages: Flip
}
fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty()) { return; }
    assert (in.body.remainingBitsCount() == 48 && in.body.remainingRefsCount() == 0) throw 400;
    assert (in.body.preloadUint(32) == 0x464c4950) throw 400;
    val m = Flip.fromSlice(in.body);
    var s = ToggleState.fromCell(contract.getData());
    s.enabled = !s.enabled;
    s.number = m.number;
    contract.setData(s.toCell());
}
fun onBouncedMessage(_in: InMessageBounced) {}
get fun enabled(): bool { return ToggleState.fromCell(contract.getData()).enabled; }
