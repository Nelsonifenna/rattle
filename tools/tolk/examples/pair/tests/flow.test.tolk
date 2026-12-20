import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@contracts/types"
import "@wrappers/Counter.gen"
import "@wrappers/Relay.gen"

fun setup(): address {
    testing.setNow(1750000000);
    testing.setRandomSeed(42);
    return testing.treasury("issuer").address;
}
fun counter(owner: address, payer: address, n: uint32): Counter {
    val c = Counter.fromStorage({ owner, last: 0, n });
    expect(c.deploy(payer, { value: grams("1") })).toHaveSuccessfulDeploy({ to: c.address });
    return c;
}
fun pair(n: uint32): (address, Relay, Counter) {
    val a = setup();
    val r = Relay.fromStorage({ owner: a, issued: 0, lastDest: a, lastDelta: 0, failed: false });
    expect(r.deploy(a, { value: grams("1") })).toHaveSuccessfulDeploy({ to: r.address });
    return (a, r, counter(r.address, a, n));
}
get fun `test single`() {
    val a = setup();
    val c = counter(a, a, 0);
    expect(c.sendAdd(a, 1, 7)).toHaveSuccessfulTx<Add>({ to: c.address });
    expect(c.sendAdd(a, 1, 7)).toHaveFailedTx({ to: c.address, exitCode: 402 });
    expect(c.current()).toEqual(7);
}
get fun `test relay ok`() {
    val (a, r, c) = pair(0);
    val t = r.sendForward(a, 1, 7, c.address, { value: grams("0.3") });
    expect(t).toHaveSuccessfulTx<Add>({ from: r.address, to: c.address });
    expect(c.current()).toEqual(7);
    expect(r.latestFailed()).toEqual(false);
}
get fun `test relay bounce`() {
    val (a, r, c) = pair(0xffffffff);
    val t = r.sendForward(a, 1, 1, c.address, { value: grams("0.3") });
    expect(t).toHaveFailedTx({ from: r.address, to: c.address, exitCode: 403 });
    expect(t).toHaveBouncedTx({ from: c.address, to: r.address });
    expect(c.current()).toEqual(0xffffffff);
    expect(r.latestFailed()).toEqual(true);
}
