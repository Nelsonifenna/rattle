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

## Stack and fault rules

[P03](consumer/src/P03.antt) fixes the signed endpoints −2²⁵⁶ and 2²⁵⁶−1, the three value tags and the error codes independently of the [value implementation](antt/src/Values.antt)

| Consumer roots under `TvmConsumer.P03` | Checked statement |
|---|---|
| `range`, `input`, `admitted` | The range check agrees with the endpoints. Initial stacks contain at most 32 integers or nulls in total. Every admitted input satisfies the running stack invariant |
| `addition`, `finite`, `overflow` | ADD and QADD implement the ordered pair rule. A sum in range yields the mathematical sum. Overflow raises integer overflow in ADD and delivers NaN in QADD |
| `exceptions` | Underflow maps to 2, integer overflow to 4 and type error to 7 |

[Operands](antt/src/Operands.antt) allows a running stack to contain NaN and grow beyond the initial depth bound. [Addition](antt/src/Addition.antt) checks depth before tags, then handles NaN and range errors. For example, ADD on `[null]` raises 2, ADD on `[null, NaN]` raises 7 and QADD on `[1, NaN]` returns NaN

## Local instruction rules

[P04](consumer/src/P04.antt) gives a relation between the operation, top-first stack and exact result for all 12 IDs. The input file and saved moves use bottom-first order. In `x y SUB` the handler pops `y` first and returns `x − y`

| Consumer roots under `TvmConsumer.P04` | Checked statement |
|---|---|
| `exists`, `unique` | Exactly one quotient satisfies the requested interval for every integer numerator and nonzero divisor |
| `divide-iff` | Division satisfies that interval and applies the range check to the quotient. A zero divisor raises integer overflow |
| `handler` | For every P02 operation and stack, the local rule holds exactly for the result of `tvm.Program.apply-op` |
| `prefix` | A successful operation changes only the declared operands and pushes the declared number of well-typed results. A handler can raise only an ordinary fault |

[Quotient](antt/src/Quotient.antt) uses the full mathematical product `a = x × y`. For `d > 0`, floor requires `d × q ≤ a < d × q + d` and ceiling requires `d × q − d < a ≤ d × q`. For `d < 0` both inequalities use `−a` and `−d`

[Operations](antt/src/Operations.antt) proves the rules for arbitrary stacks, including insufficient depth and nulls at every operand position. With `L = −2²⁵⁶`, both instructions deliver `L` on `[L, L, L]` even though the intermediate product exceeds the signed range

## Reachable steps

In [Program](antt/src/Program.antt), `advance limit s` computes one event and destination. [Step](antt/src/Step.antt) defines a relation by eight cases. [P05](consumer/src/P05.antt) states its own relation using the P02 encodings and widths, P03 stack and fault predicates, and P04 rules

| Starting point | Permitted move |
|---|---|
| Instruction | Debit 10 plus the encoded bit width. An unaffordable debit exhausts gas before looking at the stack. A successful handler resumes on the exact suffix |
| Handler fault | Add 50 to the debit and either enter the fixed exception continuation with `[0, code]` or exhaust gas with the full charge |
| Empty suffix | Debit 5 and either enter the return continuation or exhaust gas |
| Return or exception continuation | Take one more fuel step to quit successfully or consume the exception number and fail |

Only the fields that vary in `oracle60-v1` occur in the state. The continuation constructors determine the pending action. The fault determines the exceptional stack. The depleted destination carries the total charge, which is the only item on its stack

| Consumer roots under `TvmConsumer.P05` | Checked statement |
|---|---|
| `from-model`, `to-model` | The two relations admit exactly the same events and destinations |
| `complete-step`, `deterministic` | Every allowed move equals the executable result. Two allowed moves from the same state are equal |
| `sound`, `preservation` | Every live state takes an allowed move. The result satisfies the invariant for its continuation or terminal case |
| `checked` | For every admitted BoC, initial stack, gas limit and state reached by executable moves, the state is live, the computed move is allowed and preserves the invariant, and the relation holds exactly for that unique move |

[Reachability](antt/src/Invariant.antt) starts with bit cursor and paid gas zero. Its inductive case uses only an equation for the executable result with a continuing destination. This avoids assuming that an observed step was already allowed. The invariant keeps the paid gas within budget for live states, bounds the cursor, preserves stack types and requires the remaining encoded instructions to span the rest of the code cell. Unsupported code cannot arise on these paths

## A concrete chain

[Moves](consumer/src/Moves.antt) derives a chain of consumer transitions from the initial conditions and one executable equation per proposed move. `TvmConsumer.Moves.instantiate` allows a live last state only when fuel has run out. A terminal result ends the chain even when fuel remains

The [driver](../tools/tvm/lib/rules.ts) binds the P01 literal, P02 listing, top-first initial stack, fuel, gas limit and proposed moves to `TvmConsumer.Execution.checked`. It reads the initial literal back, checks the printed concrete type and checks the [expected quantified types](../tools/tvm/lib/obligations.ts) from `antt-core --show`. Both kernels must pass and the roots must have no axioms

The [negative tests](../tools/tvm/tests/rules.test.ts) change the implementation and its own rules together. Each changed producer checks alone. The consumer refuses reversed subtraction, ceiling in place of floor, a tag error before underflow and a transfer charge of 49. It also refuses a weaker theorem with the expected name and false concrete moves. [Replay](README.md#check-reachable-steps) recomputes all witness fields from the original request, including the code, initial stack, intermediate states and charges

The reviewed consumer definitions, native natural number extension, library mounts, kernels, checker invocation and adapter from JSON to closed terms remain trusted. The type digests identify the reviewed statements for the matching checker. Changes to trusted definitions require review even when the printed type stays the same

## Gas and exits

[P06](consumer/src/P06.antt) restates the debit using the consumer's instruction width. For every live state and legal transition, `reconcile` proves that the new cumulative charge is the old charge plus the event cost. The signed balance decreases by that cost. It is negative exactly on exhaustion

The [model](antt/src/Gas.antt) charges 10 plus the instruction width in bits, a further 50 for exception transfer, 5 for implicit return and zero for either quit. `short`, `exact`, `transfer-boundary` and `return-boundary` cover an exact budget and a budget one unit short. An instruction that cannot pay its own charge never reaches exception transfer

`conversion` proves that the map from raw to visible exit is its own inverse. `exits` gives the cases −1, −2 and 13. `independent` proves that threading an arbitrary unused environment through the same steps preserves that environment and produces the same moves, including at a cutoff. This result is limited to the arithmetic subset with no host calls

## Connected runs

[P07](consumer/src/P07.antt) converts each checked chain into [Runs](antt/src/Run.antt), indexed by limit, fuel, start, moves and destination. Each successor is the next premise. The last state is live only at zero fuel. `validated` identifies the move list and endpoint with the executable run and equates the last cumulative charge with the sum of the event costs

`prefixes` proves agreement at any smaller fuel. `stable` preserves every move and the endpoint once the program has halted. The decreasing measure is the remaining byte count plus two in code, one at either pending quit and zero after halt. A successful instruction consumes at least one byte. `bound` and `terminates` therefore cover every admitted program at 129 steps, including the empty cell. An empty program with 5 gas uses two steps. A sequence of 127 tiny pushes with 2291 gas uses all 129

## Commit and observation

[P08](consumer/src/P08.antt) states each field independently of the [observer](antt/src/Observation.antt). `observation` relates the last destination of a validated chain to the executable result and counts actual commit events. A successful quit commits the two empty ordinary cells exactly once. An unhandled fault leaves the stack `[0]`. Exhaustion leaves the full cumulative debit as its sole integer and exposes exit −14. Both failures have zero commits and no snapshot

A cutoff retains its exact code suffix, stack, cursor and cumulative debit or the pending return or exception. It carries no terminal observation. The JSON adapter expands a transfer, exhausted halt or commit within its fuel step and checks the move projection. Correct file reading and this projection remain assumptions

## Byte-indexed results

[P09](consumer/src/P09.antt) requires the arithmetic profile, version 19, `oracle60-v1`, both fuel bounds, the actual serialized cell, initial stack, gas limit, transition evidence, total debit and complete observation. The [literal generator](../tools/tvm/lib/conclusion.ts) reads the signed literals, stack tags, cells and snapshot back before checking

[Published](consumer/src/Published.antt) gives two direct statements with literal input bytes independent of the generated terms

| Root | Initial stack | Limit | Spent | Remaining | Final stack | Raw and visible exit | Commits |
|---|---|---:|---:|---:|---|---|---:|
| `TvmConsumer.Published.v01` | `[]` | 1000000 | 75 | 999925 | `[42]` | −1 and 0 | 1 |
| `TvmConsumer.Published.v21` | `[254]` | 67 | 67 | 0 | `[317]` | −1 and 0 | 1 |

Both use fuel 512 and commit the two empty ordinary cells. The [separate consumer](../tools/tvm/lib/obligations.ts) checks the printed types of all 58 static roots. In their dependency closures it checks the definitions in P01–P09 and Moves, including each `data` header and its ordered constructor types. Repeated declarations must agree

The [refusal tests](../tools/tvm/tests/acceptance.test.ts) preserve all public theorem types while restricting P05 reachability to the initial state or replacing the P09 commit condition with a unit type

## Concrete programs

[Batch generation](../tools/tvm/lib/batch.ts) produces a separate literal, listing, mark equality, chain of moves and P09 observation for each fixed and generated request

`TvmConsumer.Batch.checked` conjoins each P02 claim with an equality between `tvm.Program.program` and the expected list of marks, a [concrete chain](#a-concrete-chain) and the [byte-indexed result](#byte-indexed-results) on the same inputs

Each mark records the bit cursor, cumulative gas, raw operation and top-first stack before a step. The last mark carries the halt result and commit flag or the gas charge on exhaustion

The [candidate trace](../tools/tvm/lib/run.ts) supplies the expected marks. The two kernels check these closed equations by reduction, including all 280 inputs in one conjunction

The driver reads the type of the checked root back from `antt-core --show`. For every position it requires the matching literal, byte and instruction counts, listing, trace, initial stack, budgets, move list and final observation exactly once

[Comparison](../tools/tvm/lib/mixed.ts) checks final exit, stack and gas against both runners, the empty-cell projection against Fift, and the step count, raw exit, remaining gas, live cells and commit information against Lean

The case names and hashes stay outside the terms. The adapter that reads the requests, emits the terms, projects the trace and reads the runner outputs remains trusted, as do the [P01 dependencies](#single-root-boc)

[Controls](../tools/tvm/tests/mixed.test.ts) replace 42 with 43 and 317 with 318, drop a step, swap stack values, change the gas charge and claim a commit after exhaustion

The [qualification controls](../tools/tvm/lib/controls.ts) also replace 20 + 22 by 21 + 21 under the original derivation. A separate control changes the observation to 43 and recomputes the proof, report and transport hashes. Only a checker refusal at the false conclusion satisfies that control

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

These arithmetic lemmas support the [local rules](#local-instruction-rules) for the arithmetic profile

## Acceptance boundary

At T0 the reference report has `proof=not-run`, `coreRecheck=not-run`, `traceVerification=not-run`, no theorem roots and `acceptance=pending`

Only a cold [qualification](README.md#qualify-the-arithmetic-profile) at a clean merged revision issues a receipt. It covers 12 of 919 CP0 IDs. The 280 concrete comparisons make no claim of general equivalence to the two external runners or a Tolk compilation

The caller supplies a trusted receipt digest and a reviewed checkout with its own `origin/main` history and matching AnTT binaries. The verifier regenerates the closure, exact roots, concrete observations and control evidence offline. Raw reference records retain the provenance assumptions above. Timing and maximum resident memory describe the issuing run

[Work on K](../spec/k.spec.md#1-decision-and-dependency-gate) starts after T3 and T5 have merged and both the arithmetic and getter profiles have been accepted
