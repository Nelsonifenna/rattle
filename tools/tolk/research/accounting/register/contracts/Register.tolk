import "types"

contract Register {
    storage: RegisterState
    incomingMessages: Shift
}

// Only deployment carries StateInit in the supported profile
fun incomingStateInit(): cell? asm "INMSG_STATEINIT"

fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty() && incomingStateInit() != null) { return; }
    assert (in.body.remainingBitsCount() == 113 && in.body.remainingRefsCount() == 0) throw 400;
    assert (in.body.preloadUint(32) == 0x53484654) throw 400;
    val m = Shift.fromSlice(in.body);
    var s = RegisterState.fromCell(contract.getData());
    assert (in.senderAddress == s.issuer) throw 401;
    assert ((s.aP == 0 || s.aN == 0) && (s.bP == 0 || s.bN == 0)) throw 404;
    assert (s.P == s.aP + s.bP && s.N == s.aN + s.bN) throw 404;
    assert (m.q > s.last) throw 402;
    assert (m.slot <= 1 && m.d != 0) throw 403;
    val oldP = m.slot == 0 ? s.aP : s.bP;
    val oldN = m.slot == 0 ? s.aN : s.bN;
    val z = oldP - oldN + (m.up ? m.d as int : -m.d);
    assert (z >= -255 && z <= 255) throw 403;
    val p = z > 0 ? z : 0;
    val n = z < 0 ? -z : 0;
    if (m.slot == 0) {
        s.aP = p;
        s.aN = n;
    } else {
        s.bP = p;
        s.bN = n;
    }
    val totalP = s.P - oldP + p;
    val totalN = s.N - oldN + n;
    assert (totalP <= 255 && totalN <= 255) throw 405;
    s.P = totalP;
    s.N = totalN;
    s.last = m.q;
    contract.setData(s.toCell());
}

fun onBouncedMessage(_in: InMessageBounced) { throw 400; }
