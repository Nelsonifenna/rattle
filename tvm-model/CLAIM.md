# What the TVM comparison establishes

On the 24 [fixed requests](fixtures/cp0-arith-v1/vectors.json), both pinned runners agree with the declared visible exit, bottom-first stack and exact gas consumed

Both mode-60 cell hashes agree with the empty ordinary cell projection

This result is specific to the [source lock](sources.lock.json), [arithmetic profile](profiles/cp0-arith-v1.json) and recorded inputs

## Observations

- The [Lean adapter](reference/lean/Runner.lean) reads the original BoC, takes `c7` from the donor environment and starts a fresh machine with both gas limits set to the request budget
- It counts transitions up to the fuel bound, converts the raw code `r` to `−1−r` once and records the live cells and any committed state
- The [Fift adapter](reference/fift/read.ts) reads the visible exit directly and reverses the indexed stack once
- The [comparison](../tools/tvm/lib/references.ts) checks exit, stack height, typed values, gas, the Lean commit rule and projected cell hashes in that order

V01 returns a raw Lean code of −1, a visible exit of 0, the integer 42 and 999925 gas remaining out of 1000000

V05 consumes 23 with a budget of 22, so the remaining gas is −1 and the visible exit is −14

Lean distinguishes a missing commit in V05 from a commit of two empty cells in V01

Fift gives the same hashes for both, so its commit flag, live cells and committed state stay `unobserved`

A timeout, cutoff, invalid capture or failed runner leaves the comparison incomplete

## Limits

Only one ordinary, byte-aligned code cell without references, the [12 encodings](profiles/cp0-arith-v1.json) and the [specified initial stack and environment](../spec/tvm.spec.md#input-domain) are in scope

The TON build uses global version 19 in mode 60

Lean has no matching global version switch and its Linux host extension is a stub

The selected programs use no host operations

The comparison assumes the pinned source trees, locally built libraries, toolchain, runner adapters and recorded process outputs

The separately held index digest binds a run to saved bytes, while the origin of that digest remains the caller's responsibility

A new local Fift build needs its own pin

The [Counter test](COVERAGE.md#follow-counter) exercises one Tolk fixture in Acton and provides no equivalence claim for a contract

## Signed arithmetic

[Values](antt/src/Values.antt) checks the initial stack depth, signed 257-bit bounds and tags, then charges ADD or QADD before checking depth and operand types

The external request lists the bottom first, the AnTT stack keeps the top at the head

[Addition](antt/src/Addition.antt) proves that the result satisfies the declared stack rule exactly when it agrees with the handler, for every stack and either opcode

The rule preserves the rest of the stack on success, raises exception 4 on ordinary overflow and returns NaN on quiet overflow

For any signed numerator `a`, positive divisor `b`, quotient `q` and remainder `r = a − bq`, [Division](antt/src/Division.antt) proves these bounds

| Mode | Bound |
|---|---|
| Down | `0 ≤ r < b` |
| Up | `−b < r ≤ 0` |
| Nearest | `−b ≤ 2r < b` |

`half-up` proves that an exact tie goes to the larger integer

[Rounding](antt/src/Rounding.antt) normalizes a negative divisor, rejects zero and checks the delivered quotient after division

For a two percent calculation on any signed 256-bit base it proves that the doubled base and the quotient fit in 257 bits and that the remainder belongs to `[0, 100)`

The [36 Fift comparisons](README.md#check-signed-arithmetic) depend on the input table, Fift runner, result reader and equation generator

The general proofs depend on AnTT and its native natural number extension

They cover the mathematical operations and local handlers, with no claim about decoding or a complete VM run

T2 and T3 add the checked decoder, transitions, trace consumer and acceptance tests specified in the [TVM plan](../spec/tvm.spec.md#9-delivery-and-tests)

At T0 the reference report has `proof=not-run`, `coreRecheck=not-run`, `traceVerification=not-run`, no theorem roots and `acceptance=pending`

There is no acceptance receipt or end-to-end theorem for an arbitrary program

[Work on K](../spec/k.spec.md#1-decision-and-dependency-gate) starts after T3 and T5 have merged and both the arithmetic and getter profiles have been accepted
