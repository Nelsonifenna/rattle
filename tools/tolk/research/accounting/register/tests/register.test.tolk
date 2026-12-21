import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@contracts/types"
import "@wrappers/Register.gen"

get fun `test public register`() {
    testing.setNow(1750000000);
    testing.setRandomSeed(42);
    val issuer = testing.treasury("issuer").address;
    val book = Register.fromStorage({
        issuer, aP: 0, aN: 0, bP: 0, bN: 0, P: 0, N: 0, last: 0
    });
    expect(book.deploy(issuer, { value: grams("1") })).toHaveSuccessfulDeploy({ to: book.address });
    book.sendShift(issuer, 1, 0, true, 254, { value: grams("0.5") });
    book.sendShift(issuer, 2, 1, false, 1, { value: grams("0.5") });
    book.sendShift(issuer, 2, 1, false, 1, { value: grams("0.5") });
    book.sendShift(issuer, 3, 1, true, 3, { value: grams("0.5") });
    book.sendShift(issuer, 4, 1, true, 1, { value: grams("0.5") });
    book.sendShift(issuer, 5, 1, true, 1, { value: grams("0.5") });
}
