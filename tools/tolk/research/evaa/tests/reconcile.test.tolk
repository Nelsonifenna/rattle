import "@acton/build"
import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@contracts/Reconciliation"
import "@wrappers/Reconciliation.gen"
import "books"

get fun `test reconcile positions`() {
    testing.setNow(1750000000);
    testing.setRandomSeed(42);
    val master = testing.treasury("pool").address;
    val a = testing.treasury("supplier").address;
    val b = testing.treasury("borrower").address;
    val user = build("User", "contracts/user.tolk");
    val pool = build("Master", "contracts/master.tolk");
    mount(a, user, position(master, a, 254));
    mount(b, user, position(master, b, -1));
    val supplied = net.runGetMethod<int>(a, "get_asset_principal", [42]);
    val borrowed = -net.runGetMethod<int>(b, "get_asset_principal", [42]);

    val agent = testing.treasury("issuer").address;
    val audit = Reconciliation.fromStorage({ consistent: false });
    expect(
        audit.deploy(agent, { value: grams("1") }),
    ).toHaveSuccessfulDeploy({ to: audit.address });

    mount(master, pool, market(a, 254, 1));
    val (s1, b1) = net.runGetMethod<(int, int)>(master, "get_asset_total_principals", [42]);
    expect(
        audit.sendSnapshot(agent, supplied, borrowed, s1, b1),
    ).toHaveSuccessfulTx<Snapshot>({ to: audit.address });

    // A second snapshot has the same net amount and two wrong components
    mount(master, pool, market(a, 255, 2));
    val (s2, b2) = net.runGetMethod<(int, int)>(master, "get_asset_total_principals", [42]);
    expect(
        audit.sendSnapshot(agent, supplied, borrowed, s2, b2),
    ).toHaveSuccessfulTx<Snapshot>({ to: audit.address });
}
