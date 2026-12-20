get fun `test consecutive ids`() {
    val a = setup();
    val c = counter(a, a, 0);
    expect(c.sendAdd(a, 1, 7)).toHaveSuccessfulTx<Add>({ to: c.address });
    expect(c.sendAdd(a, 2, 1)).toHaveSuccessfulTx<Add>({ to: c.address });
    expect(c.sendAdd(a, 2, 1)).toHaveFailedTx({ to: c.address, exitCode: 402 });
    expect(c.current()).toEqual(8);
}
