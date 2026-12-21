import "types"

contract Desk {
    storage: DeskState
    incomingMessages: Bind | Shift | Ack
    outgoingMessages: Record
}

fun DeskState.validate(self) {
    assert ((self.aP == 0 || self.aN == 0) && (self.bP == 0 || self.bN == 0)) throw 404;
    if (self.busy) {
        assert (self.bound && !self.failed && self.slot <= 1 && (self.oldP == 0 || self.oldN == 0)) throw 404;
    } else {
        assert (self.slot == 0 && self.oldP == 0 && self.oldN == 0) throw 404;
    }
}

fun DeskState.finish(mutate self, failed: bool) {
    self.busy = false;
    self.failed = failed;
    self.slot = 0;
    self.oldP = 0;
    self.oldN = 0;
    contract.setData(self.toCell());
}

// Only deployment carries StateInit in the supported profile
fun incomingStateInit(): cell? asm "INMSG_STATEINIT"

fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty() && incomingStateInit() != null) { return; }
    var s = DeskState.fromCell(contract.getData());
    val bits = in.body.remainingBitsCount();
    assert (bits >= 32 && in.body.remainingRefsCount() == 0) throw 400;
    val op = in.body.preloadUint(32);
    if (op == 0x42494e44 && bits == 299) {
        val b = Bind.fromSlice(in.body);
        assert (in.senderAddress == s.issuer) throw 401;
        s.validate();
        assert (!s.bound && !s.busy) throw 404;
        assert (b.peer != s.issuer && b.peer != contract.getAddress()) throw 403;
        s.peer = b.peer;
        s.bound = true;
        contract.setData(s.toCell());
        return;
    }
    if (op == 0x41434b31 && bits == 96) {
        val ack = Ack.fromSlice(in.body);
        assert (in.senderAddress == s.peer) throw 401;
        s.validate();
        assert (s.bound && s.busy) throw 404;
        assert (ack.q == s.last) throw 402;
        s.finish(false);
        return;
    }
    assert (op == 0x53484654 && bits == 113) throw 400;
    val m = Shift.fromSlice(in.body);
    assert (in.senderAddress == s.issuer) throw 401;
    s.validate();
    assert (s.bound && !s.busy) throw 404;
    assert (m.q > s.last) throw 402;
    assert (m.slot <= 1 && m.d > 0) throw 403;
    s.slot = m.slot;
    s.oldP = m.slot == 0 ? s.aP : s.bP;
    s.oldN = m.slot == 0 ? s.aN : s.bN;
    val z = s.oldP - s.oldN + (m.up ? m.d as int : -m.d);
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
    s.last = m.q;
    s.busy = true;
    s.failed = false;
    contract.setData(s.toCell());
    createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: s.peer, value: grams("0.2"),
        body: Record { q: m.q, slot: m.slot, oldP: s.oldP, oldN: s.oldN, newP: p, newN: n }
    }).send(SEND_MODE_REGULAR);
}

fun onBouncedMessage(in: InMessageBounced) {
    var b = in.bouncedBody;
    assert (b.remainingBitsCount() == 168 && b.remainingRefsCount() == 0) throw 400;
    assert (b.loadUint(32) == 0xffffffff && b.preloadUint(32) == 0x52454344) throw 400;
    val m = Record.fromSlice(b);
    var s = DeskState.fromCell(contract.getData());
    assert (in.senderAddress == s.peer) throw 401;
    s.validate();
    assert (s.bound && s.busy) throw 404;
    assert (m.q == s.last && m.slot == s.slot && m.oldP == s.oldP && m.oldN == s.oldN) throw 402;
    if (s.slot == 0) {
        assert (m.newP == s.aP && m.newN == s.aN) throw 402;
        s.aP = s.oldP;
        s.aN = s.oldN;
    } else {
        assert (m.newP == s.bP && m.newN == s.bN) throw 402;
        s.bP = s.oldP;
        s.bN = s.oldN;
    }
    s.finish(true);
}
