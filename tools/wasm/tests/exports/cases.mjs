// Adapted from Brendan Irvine-Broque, scripts/exports.mjs at irvinebroque/rattle@90a02dd1b
// Export the inputs for the installed Rattle library test
const cases = [["maximum"]];
const integers = [0, 1, 2, 42, 65535, 65536, 0x7fffffff, 0x80000000, 0x80000001, 0xfffffffe, 0xffffffff];
for (const left of integers) {
  for (const right of integers) {
    cases.push(["add", left, right], ["gcd", left, right], ["lesser", left | 0, right | 0]);
  }
}
for (let count = 0; count <= 128; count++) cases.push(["fib", count]);
const wide = [0n, 1n, 2n, 1n << 32n, (1n << 63n) - 1n, 1n << 63n, (1n << 64n) - 1n];
for (const left of wide) {
  cases.push(["offset", BigInt.asIntN(64, left)]);
  for (const right of wide) cases.push(["mul64", left, right]);
}
const names = [...new Set(cases.map(([name]) => name))];

export { cases, names }
