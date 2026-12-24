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

## Work before a proof

T1 can reuse [native integers](../antt/lib/native/src/Int.antt), [bit operations](../antt/lib/native/src/Bits.antt) and [division](../antt/lib/native/src/DivMod.antt) from the [AnTT library](../antt/lib/README.md)

It still needs the signed 257-bit range, NaN and null tags, typed exceptions, rounding rules and gas proofs

T2 and T3 add the checked decoder, transitions, trace consumer and acceptance tests specified in the [TVM plan](../spec/tvm.spec.md#9-delivery-and-tests)

At T0 the reference report has `proof=not-run`, `coreRecheck=not-run`, `traceVerification=not-run`, no theorem roots and `acceptance=pending`

There is no acceptance receipt or claim over arbitrary inputs

[Work on K](../spec/k.spec.md#1-decision-and-dependency-gate) starts after T3 and T5 have merged and both the arithmetic and getter profiles have been accepted
