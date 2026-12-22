get fun `test two instances`() {
    val a = setup();
    val c = counter(a, a, 0);
    val d = counter(a, a, 9);
    expect(c.sendAdd(a, 1, 7)).toHaveSuccessfulTx<Add>({ to: c.address });
    expect(d.sendAdd(a, 1, 2)).toHaveSuccessfulTx<Add>({ to: d.address });
    expect(c.current()).toEqual(7);
    expect(d.current()).toEqual(11);
}

get fun `test duplicate bounce`() {
    val a = setup();
    val c = counter(a, a, 0);
    expect(c.sendAdd(a, 1, 7)).toHaveSuccessfulTx<Add>({ to: c.address });
    val tx = c.sendAdd(a, 1, 7, { bounce: true });
    expect(tx).toHaveFailedTx({ to: c.address, exitCode: 402 });
    expect(tx).toHaveBouncedTx({ from: c.address, to: a });
}
