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

Only one ordinary, byte-aligned code cell without references, the [12 instruction IDs](profiles/cp0-arith-v1.json) and the [specified initial stack and environment](../spec/tvm.spec.md#input-domain) are in scope

The TON build uses global version 19 in mode 60

Lean has no matching global version switch and its Linux host extension is a stub

The selected programs use no host operations

The comparison assumes the pinned source trees, locally built libraries, toolchain, runner adapters and recorded process outputs

The separately held index digest binds a run to saved bytes, while the origin of that digest remains the caller's responsibility

A new local Fift build needs its own pin

The [Counter test](COVERAGE.md#follow-counter) exercises one Tolk fixture in Acton and provides no equivalence claim for a contract

## Single-root BoC

[P01](../spec/tvm.spec.md#7-required-antt-statements) covers the input cell of `cp0-arith-v1` before instruction decoding

The [proofs](antt/src/Envelope.antt) apply to the existing [program validator](antt/src/Program.antt) over lists of natural numbers

The [consumer](consumer/src/P01.antt) states the expected 13-byte header independently, measures the payload with `native.List.length` and bounds each indexed element by 255

| Consumer root under `TvmConsumer.P01` | Checked statement |
|---|---|
| `encoding` | The encoder writes the exact header followed by the supplied list |
| `accepted` | Every accepted input has one ordinary root at index zero, no references, descriptors 0 and twice the payload length, and at most 127 octets |
| `exact-length` | The input length is 13 plus the payload length, with no trailing bytes |
| `round-trip` | Encoding any such byte list passes validation and recovers the same list |
| `binding` | For two valid inputs, equality of payloads is equivalent to equality of serialized inputs |
| `instantiate` | The claimed bytes and size follow from validation and equality to the extracted payload and its length |

The [driver](../tools/tvm/lib/p01.ts) generates `TvmConsumer.Literal.checked` for one request and reads the decimal lists back against the original hex before invoking the checker

A different pair of immediates can still add to 42, so the [controls](../tools/tvm/tests/p01.test.ts) replace 20 and 22 with 21 and 21 while retaining the original BoC

The consumer must also refuse a wrong root index, an incorrect length, a missing proof and two weaker theorems

One proves only reflexivity and the other assumes the very equality the caller needs

[Boundary checks](consumer/src/Boundaries.antt) cover empty and 127-byte payloads, length 128, the non-octet 256, a short header, trailing data and two roots

The trusted inputs are the reviewed definitions, the two AnTT kernels, the native natural number extension, library mounts, file reader, literal generator and checker invocation

The driver checks request syntax and instruction membership separately

P01 establishes no instruction result, cell hash theorem, gas or commit rule, contract equivalence or profile acceptance

## Instruction decoding

[P02](../spec/tvm.spec.md#7-required-antt-statements) covers the 12 IDs in [cp0-arith-v1](profiles/cp0-arith-v1.json), with 16 tiny encodings, 256 signed bytes and 10 fixed encodings

[Decode](antt/src/Decode.antt) proves one-instruction properties. [Stream](antt/src/Stream.antt) lifts them to lists of instructions

The [consumer](consumer/src/P02.antt) states its own encoding table, admitted operands, widths and list equations. It imports the executable decoder and checks the producer's proofs at those types

| Consumer roots under `TvmConsumer.P02` | Checked statement |
|---|---|
| `reads`, `consumes` | Every admitted encoding decodes to its operation with any suffix, consumes 8 or 16 bits and leaves that exact suffix |
| `unique`, `classify` | Equal prefixed byte strings force equal operations and suffixes. A nonempty octet stream starts with an admitted encoding or decodes to `unknown` |
| `tiny-value`, `signed-value` | The low nibble wraps at 11 and the signed byte wraps at 128 |
| `exact`, `serialized` | Complete decoding of octets is equivalent to re-encoding an admitted list. A validated BoC contains exactly that encoding |
| `measure`, `unique-stream` | The instruction count is bounded by the payload length, widths sum to its bit size and the operation list is unique |
| `unsupported`, `reject-suffix`, `preflight` | An unknown head fails. No admitted prefix rescues a bad suffix. Execution on such a payload yields `incomplete 0` for all fuel, gas and stacks |
| `instantiate` | The concrete bytes, instruction count, operations, bit offsets, widths, wire bytes and signed operands agree with the listing |

The [driver](../tools/tvm/lib/p02.ts) reads back the two generated lists and checks them against the payload before invoking AnTT

The [seven P01 roots](#single-root-boc), these fourteen roots and `TvmConsumer.Listing.checked` bind the [witness](schemas/p02-witness.schema.json) to a concrete request

The default return after the last byte contributes no encoded operation. The [boundary cases](consumer/src/DecodeBoundaries.antt) include the empty stream, sign changes, neighboring opcodes, truncation and bad suffixes behind faults

## Concrete programs

[Batch generation](../tools/tvm/lib/batch.ts) produces a separate literal, listing and equality for each fixed and generated request

`TvmConsumer.Batch.checked` pairs each P02 claim with an equality between `tvm.Program.program` on the original code cell, fuel, gas and initial stack and the expected list of marks

Each mark records the bit cursor, cumulative gas, raw operation and top-first stack before a step. The last mark carries the halt result and commit flag or the gas charge on exhaustion

The [candidate trace](../tools/tvm/lib/run.ts) supplies the expected marks. The two kernels check these closed equations by reduction, including all 280 inputs in one conjunction

The driver reads the type of the checked root back from `antt-core --show`. For every position it requires the matching literal, byte and instruction counts, listing and trace exactly once

[Comparison](../tools/tvm/lib/mixed.ts) checks final exit, stack and gas against both runners, the empty-cell projection against Fift, and the step count, raw exit, remaining gas, live cells and commit information against Lean

The case names and hashes stay outside the terms. The adapter that reads the requests, emits the terms, projects the trace and reads the runner outputs remains trusted, as do the [P01 dependencies](#single-root-boc)

[Controls](../tools/tvm/tests/mixed.test.ts) replace 42 with 43 and 317 with 318, drop a step, swap stack values, change the gas charge and claim a commit after exhaustion

The equations cover the listed inputs and mark projection. They leave the general transition relation, exception and commit expansion, sufficient fuel, end-to-end equivalence and acceptance receipt open

## Cell reads and a fixed branch

[CellBits](antt/src/CellBits.antt) splits the natural number that carries the payload using the width of the suffix, including any leading zero bits

[Cells](antt/src/Cells.antt) checks the length, payload and reference count of the root

An ordinary cell has at most 1023 bits and four references, represented as indices in an external table

The bit and reference cursors advance independently

- `round-trip` recovers the written unsigned field and the exact suffix, including the remaining references
- `signed-round-trip`, `positive` and `negative` describe the signed interpretation of a nonempty field
- `reference-round-trip` leaves the bit cursor and payload unchanged
- `checked-variable` reads a four-bit byte count followed by that many bytes, including zero bytes, for `VarUInteger 16`

[Boundary cases](antt/src/CellExamples.antt) cover leading zeros, −1, 255 and 256, truncated input, a missing reference, excessive size, exotic cells and a one-bit change of offset

The byte count is supplied to the writer, so the proof does not establish a shortest encoding

[Branch](antt/src/Branch.antt) fixes the instruction positions and operands of a single [CP0 program](reference/fift/branch.fif)

| Claim | What the checker establishes |
|---|---|
| `encoding` and `lift` | The single-root BoC carries the listed bytes and translates to the expected typed block |
| `source-field` | The input byte from LDU is the top stack value at the comparison, with the remaining slice immediately below it |
| `hit` and `miss` | The source steps return through different code locations with the expected stack and gas charge |
| `every-input` | For every ordinary slice with at least eight available bits and every stack tail of the declared type, source execution equals evaluation of the translated block |
| `FragmentEvidence.checked-transition` | The same theorem holds for the actual input bytes supplied to the command |

The reference runs remain separate from this theorem

The identification of an external BoC with the cell table, top-up and bit order, reference resolution and absence of cycles remain assumptions

The theorem assumes CP0 at version 19, sufficient stack capacity and at least 129 gas

It compares the two declared semantics for this fragment, leaving the connection to the C++ interpreter, other instructions and all contract-level claims open

## Individual steps

For the 24 arithmetic requests and two executions of the same nested call, compare the pinned Fift log with the [intermediate interpreter](../tools/tvm/lib/step-ir.ts) and two AnTT evaluators

- [Program](antt/src/Program.antt) reads the arithmetic envelope, decodes the instructions and records normal returns, exceptions and exhaustion
- [Continuation](antt/src/Continuation.antt) runs the ordinary code bytes after the adapter checks the envelope, with a known target, a stack of callers and an optional saved `c4` in each frame
- `restores` and `persists` cover the two return rules for arbitrary values of the declared cell and stack types, and unknown targets or save lists stop at the current location
- The observer distinguishes the original one-byte cell from the empty cell by hash and projects continuations on the stack to their kind
- The [negative controls](../tools/tvm/tests/steps.test.ts) replace addition with subtraction and discard the saved register at return in a temporary AnTT project

Both controls must identify the first changed state even though the mutated rules still type check

The comparison covers instruction widths and operands, gas consumed, stack changes, block bounds, the saved register, the next location and the final exit, stack and commit status

The nested runs use global version 19, the ordinary initial return continuation, no saved registers and a budget of 10000 gas, with 32 steps allowed

Only the arithmetic runs exercise gas exhaustion

Other register saves, stack transfer parameters, unlisted instruction costs, cell loading charges, messages and the action phase remain outside this check

The Fift observer, the adapters that project the three traces and the input to the checker remain trusted

Agreement on these runs is a finite comparison and gives no T2 or T3 acceptance receipt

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

T2 and T3 still require the general transitions, trace consumer and acceptance tests in the [TVM plan](../spec/tvm.spec.md#9-delivery-and-tests)

At T0 the reference report has `proof=not-run`, `coreRecheck=not-run`, `traceVerification=not-run`, no theorem roots and `acceptance=pending`

There is no acceptance receipt or end-to-end theorem for an arbitrary program

[Work on K](../spec/k.spec.md#1-decision-and-dependency-gate) starts after T3 and T5 have merged and both the arithmetic and getter profiles have been accepted
