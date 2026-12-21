import "types"

contract Totals {
    storage: TotalsState
    incomingMessages: Record
    outgoingMessages: Ack
}

// Only deployment carries StateInit in the supported profile
fun incomingStateInit(): cell? asm "INMSG_STATEINIT"

fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty() && incomingStateInit() != null) { return; }
    assert (in.body.remainingBitsCount() == 136 && in.body.remainingRefsCount() == 0) throw 400;
    assert (in.body.preloadUint(32) == 0x52454344) throw 400;
    val m = Record.fromSlice(in.body);
    var s = TotalsState.fromCell(contract.getData());
    assert (s.owner == in.senderAddress) throw 401;
    assert (m.q > s.last) throw 402;
    assert (m.slot <= 1 && (m.oldP == 0 || m.oldN == 0) && (m.newP == 0 || m.newN == 0)) throw 403;
    val delta = m.newP - m.newN - m.oldP + m.oldN;
    assert (delta != 0 && delta >= -255 && delta <= 255) throw 403;
    assert (s.P >= m.oldP && s.N >= m.oldN) throw 405;
    val p = s.P - m.oldP + m.newP;
    val n = s.N - m.oldN + m.newN;
    assert (p <= 255 && n <= 255) throw 405;
    s.P = p;
    s.N = n;
    s.last = m.q;
    contract.setData(s.toCell());
    createMessage({
        bounce: BounceMode.NoBounce,
        dest: s.owner, value: grams("0.05"),
        body: Ack { q: m.q }
    }).send(SEND_MODE_REGULAR);
}

fun onBouncedMessage(_in: InMessageBounced) { throw 400; }
