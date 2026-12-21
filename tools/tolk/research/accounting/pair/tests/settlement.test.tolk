import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@contracts/types"
import "@wrappers/Desk.gen"
import "@wrappers/Totals.gen"

get fun `test public pair`() {
    testing.setNow(1750000000);
    testing.setRandomSeed(42);
    val issuer = testing.treasury("issuer").address;
    val desk = Desk.fromStorage({
        issuer, peer: issuer, bound: false, aP: 0, aN: 0, bP: 0, bN: 0,
        last: 0, busy: false, failed: false, slot: 0, oldP: 0, oldN: 0
    });
    val totals = Totals.fromStorage({ owner: desk.address, P: 0, N: 0, last: 0 });
    expect(desk.deploy(issuer, { value: grams("1") })).toHaveSuccessfulDeploy({ to: desk.address });
    expect(totals.deploy(issuer, { value: grams("1") })).toHaveSuccessfulDeploy({ to: totals.address });
    desk.sendBind(issuer, totals.address, { value: grams("0.5") });
    desk.sendShift(issuer, 1, 0, true, 254, { value: grams("0.5") });
    desk.sendShift(issuer, 2, 1, false, 1, { value: grams("0.5") });
    desk.sendShift(issuer, 2, 1, false, 1, { value: grams("0.5") });
    desk.sendShift(issuer, 3, 1, true, 3, { value: grams("0.5") });
    desk.sendShift(issuer, 4, 1, true, 1, { value: grams("0.5") });
    desk.sendShift(issuer, 5, 1, true, 1, { value: grams("0.5") });
}
