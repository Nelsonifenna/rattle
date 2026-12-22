import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@contracts/types"
import "@wrappers/Counter.gen"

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
get fun `test single`() {
    val a = setup();
    val c = counter(a, a, 0);
    expect(c.sendAdd(a, 1, 7)).toHaveSuccessfulTx<Add>({ to: c.address });
    expect(c.sendAdd(a, 1, 7)).toHaveFailedTx({ to: c.address, exitCode: 402 });
    expect(c.current()).toEqual(7);
}
