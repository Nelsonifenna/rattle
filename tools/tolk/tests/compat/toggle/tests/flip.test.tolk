import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@contracts/Toggle"
import "@wrappers/Toggle.gen"

get fun `test flip`() {
    testing.setNow(1750000000);
    testing.setRandomSeed(42);
    val a = testing.treasury("issuer").address;
    val t = Toggle.fromStorage({ enabled: false, number: 0 });
    expect(t.deploy(a, { value: grams("1") })).toHaveSuccessfulDeploy({ to: t.address });
    expect(t.sendFlip(a, 65535)).toHaveSuccessfulTx<Flip>({ to: t.address });
    expect(t.enabled()).toEqual(true);
}
