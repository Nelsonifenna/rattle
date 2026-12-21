# Blind checks for accounting across Tolk contracts

Proposed experiment · 21 December 2026 · `BLOCKED` pending independent assignments

The [EVAA port and snapshot check](tolk.spec.md#evaa) use the upstream contracts and public inputs

Register, Desk and Totals isolate the rollback rule in an independent experiment with its own message formats and acceptance criteria

This addendum to the [Tolk specification](tolk.spec.md) defines two experiments on one small accounting problem

| Track | Question | Required evidence |
|---|---|---|
| A · Existing code | Can an independently specified model distinguish a conforming implementation from a faulty one? | Correct classifications of unseen subjects with a replayable first divergence for each fault |
| B · Specification first | Can another agent implement a user request from a reviewed AnTT contract? | A frozen specification predating Tolk, a fresh implementation and independent checks of both |
| Both | Would the checks notice a shared mistake in the specification and implementation? | A second interpretation of the user requirements and a deliberately weakened control |

Run both tracks on a single contract and on a system, with separate results for A1, A2, B1 and B2

Prioritize A2 if only one experiment can run, since a local balance check cannot establish what happens after a remote refusal

Record the evaluated revision before each run and keep this experiment separate from release publication

The [public example](../tools/tolk/research/accounting/) calibrates the test design and must never count as a blind result

[Register](../tools/tolk/research/accounting/register/verification/model/specs/Lib.antt) proves the two component sums by induction from zero

[Desk and Totals](../tools/tolk/research/accounting/pair/verification/model/specs/Lib.antt) share the settlement proof and a separate delivery count

[Run the controls](../tools/tolk/tests/compat/settlement.ts) to check both models against Acton and reproduce the first difference after breaking a write

[Workflows](#workflows) · [Accounting rules](#accounting-rules) · [Wire format](#wire-format) · [Proofs](#proof-obligations) · [Isolation](#blind-evaluation) · [Acceptance](#acceptance)

## Why EVAA

[EVAA describes](https://evaa.gitbook.io/intro/details-of-protocol/smart-contract) a FunC system with user positions and pool aggregates

The [incident account](https://t.me/evaatg/212) raises two questions about rollback and reconciliation after a rejected update

A failed operation must restore the exact position and a completed exchange must leave the two books consistent

A net sum alone misses both components growing together, while a correct aggregate can hide an entry posted to the wrong account

| Incident concept | Reduced exercise | Limit |
|---|---|---|
| User principal | Two named slots, each with a positive and a negative component | One abstract unit, no tokens or interest |
| Pool accounting | Separate totals for the two components | No pricing, collateral valuation, borrowing or liquidation |
| Unsuccessful operation | Atomic refusal or one application rejection followed by a return | No claim about the deployed message protocol or fault location |
| Multiple accounts | Two slots share one aggregate, the pair separates the slots from their totals | One active operation per pair, no arbitrary interleavings |

The [supported profile](tolk.spec.md#supported-profile) excludes dictionaries, application references and signed storage fields

Record the original FunC project as outside this import profile at intake, without inventing a CLI result or silently projecting its state into the example

This exercise tests a class of accounting failures, establishes no root cause independently and gives no verdict on deployed EVAA code

## Workflows

The [driver](../tools/tolk/README.md) provides the build and comparison loop, while agents write the artifacts

No automatic translation in either direction, new command, change to schema 1 or change to [T01–T20](tolk.spec.md#accept) is implied

### A · Existing implementation

1. An intake operator pins the entire existing Acton project, dependencies, tests, ABI, storage, deployment graph and code hashes before assigning authors
2. Give the specification author only reviewed interfaces, independent business requirements, assumptions and admissible inputs, removing comments, test answers and implementation hints
3. Map each requirement to a total AnTT relation, prove the separate Rattle model and freeze the approved files and scope before revealing any subject code
4. A separate integrator receives one anonymized subject and the frozen interface, implements only the binding and capture harness and documents unsupported constructs without changing the subject
5. The controller applies the same approved semantics and adapter to all compatible subjects, compares clean, faulty and restored builds and checks the first failing prefix privately

A source-only import may produce a descriptive specification, but without an independent norm its correctness verdict is `INCONCLUSIVE`

Record prior source access as an informed review, exclude it from the blind cohort and issue a fresh assignment

### B · Specification first

In the public example, the user requests two balances that can cross zero, separate totals for each sign and unchanged balances when the shared book refuses a change

1. Record the answers needed for units, bounds, authorization, order, rejection, retry, completion and concurrency, resolving ambiguity with the requester before any hidden grading
2. Write the AnTT relation first and review its meaning against the approved request before starting the Rattle function
3. Freeze the logical interface, then the model, proofs and independent adequacy review, with a receipt for each stage and no Tolk implementation yet
4. A fresh implementer receives only the request, resolved rules, ABI, public smoke inputs and the approved AnTT definitions and theorem statements, with proof bodies and reference code removed
5. Write new Tolk and public Acton tests, freeze them and relinquish access before an independent integrator builds and binds the real ABI
6. Recheck all proofs against the generated interface, run the held-out cases and grade the submitted code separately from deliberate sensitivity controls on copies

If a pre-implementation proof needs generated types, use a reviewed type-only module with no behavioral code, compare all types and layouts at integration and rebuild the checked target

An interface change requires a new review, freeze and cohort, never a post hoc edit of the expected result

## Accounting rules

Use the following public policy for calibration, disclose the complete replacement policy to all relevant authors in each private assignment

| ID | Requirement |
|---|---|
| R1 | Each slot stores a canonical pair `(p,n)` of natural numbers with at least one zero, denoting `p − n` |
| R2 | At settlement `P = aP + bP` and `N = aN + bN`, with both totals at most the disclosed cap `K`, initially all zero |
| R3 | Only the issuer may request a shift, with strictly increasing nonzero 64-bit IDs, no wrap and no implicit reset |
| R4 | A successful shift changes exactly the selected slot by the requested signed amount, including across zero |
| R5 | An immediate rejection preserves every storage field and emits no application send |
| R6 | A remote refusal followed by its matching return restores both slots and both totals to their pre-request values, keeping the consumed ID and recording failure |
| R7 | Only a corresponding reply may settle a pending operation, exactly once, with no second posting or unsolicited action |
| R8 | Every authorized fresh shift that satisfies the stated bounds succeeds under the declared delivery assumptions, including after a settled refusal with a fresh ID |

In the public instance `K = 255`, private instances disclose `K ∈ [3,255]` before the specification is written

For a shift of magnitude `d` let `z = p − n + (up ? d : −d)` in mathematical integers

The required pair is `(max(z,0), max(−z,0))`, and the other slot stays unchanged

For a replacement of `old` by `new`, check each component independently in widened arithmetic

```text
fits(T, old, new)  ≡  old ≤ T  ∧  T + new ≤ K + old
next + old        =  T + new
```

Apply the equality only to accepted updates so truncated subtraction cannot make an invalid update valid

### Net balance and shared limits

With `K = 3`, the books `(P,N) = (2,1)` and `(1,0)` have the same net amount, yet only the former represents slots `+2` and `−1`

With those same slots, a request taking the second slot to `+2` fits an individual byte and exceeds the shared positive cap, so a pair must exercise an actual return and recover the original negative position

## Wire format

Use [ton-internal-v1](tolk.spec.md#project), no getters, references, storage prefixes or external messages

Fields below are in wire order, `addr` means a 267-bit standard workchain-zero address, `q` and `last` are `uint64`, flags are `bool` and other numbers are `uint8`

| Storage | Fields | Bits |
|---|---|---:|
| Register | issuer:addr, aP, aN, bP, bN, P, N, last | 379 |
| Desk | issuer:addr, peer:addr, bound:bool, aP, aN, bP, bN, last, busy:bool, failed:bool, slot, oldP, oldN | 657 |
| Totals | owner:addr, P, N, last | 347 |

| Body | Opcode | Fields | Bits | Route |
|---|---|---|---:|---|
| Shift | `53484654` | q, slot, up:bool, d | 113 | Treasury → Register or Desk |
| Bind | `42494e44` | peer:addr | 299 | Issuer → Desk |
| Record | `52454344` | q, slot, oldP, oldN, newP, newN | 136 | Desk → Totals, `only256` |
| Ack | `41434b31` | q | 96 | Totals → Desk, `none` |

All opcodes are hexadecimal, the returned Record has 168 bits including the bounce prefix

Use non-bouncing roots with 500000000 nanoTON, application sends in mode 0 with nominal values 200000000 for Record and 50000000 for Ack and separately verified funding for deployment

Delivered value may differ from nominal value, no rule uses either as a ledger amount

Deploy Register alone or deploy Desk with `peer = issuer` and then Totals with `owner = Desk`, all numbers zero and flags false

The storage structure names are `RegisterState`, `DeskState` and `TotalsState`, respectively

A slot index of `0` selects A and `1` selects B, all other indices are invalid

The first pair root binds the deployed Totals address once, avoiding circular StateInit dependencies

The local Bind rule checks the issuer, an unbound idle Desk and a peer distinct from issuer and self, while the controller independently verifies that the address belongs to the intended Totals instance

### Decisions in priority order

Use the first applicable failure from left to right, an application success has exit 0

| Input | Ordered rejection predicates and codes | Success |
|---|---|---|
| Any | 400 wrong type, length, prefix, trailing bits or bounce form, then 401 wrong sender for that input, then 404 invalid local state as defined below | Continue with the matching row |
| Bind | 404 already bound or busy, 403 disallowed peer | Store peer and set bound |
| Shift | 404 Desk unbound or busy, 402 `q ≤ last`, 403 invalid slot, zero magnitude or new component above 255, 405 failed aggregate bound on Register only | Follow the local rule below |
| Record | 402 `q ≤ last`, 403 slot outside 0 and 1, noncanonical old or new, or absolute position change outside 1…255, 405 either component fails `fits` | Replace both totals, set last to q, send one Ack to owner |
| Ack | 404 unbound or idle, 402 wrong q | Keep the provisional pair, clear the pending fields and failed |
| Returned Record | 404 unbound or idle, 402 any mismatch with the outstanding Record | Restore the saved pair, clear the pending fields and set failed |

Register and Desk require their issuer for Shift, Desk also requires its issuer for Bind, Totals requires its owner for Record and Desk compares the sender against its stored peer for Ack and returned Record before checking the binding flag

Invalid local states are a noncanonical slot, a stored aggregate above K, an inconsistent Register, or a Desk with a nonempty idle snapshot, busy while either unbound or marked failed, or a busy snapshot with an invalid slot or noncanonical old pair

A stored aggregate means P or N, the provisional slot sum on Desk may exceed K while a Record is pending

Apply only checks on fields present at that address, treat every other representable state by the table even when unreachable

On accepting Shift, Register commits the pair, totals and last together with no send

On accepting Shift, Desk saves the selected slot and its old pair, writes the provisional pair, sets last to q, busy to true and failed to false and sends exactly one Record to peer

The complete pending Record is recoverable from last, slot, saved pair and current selected pair, and clearing pending means zeroing slot, oldP and oldN and setting busy to false

All unmentioned fields are preserved and all unmentioned application send lists are empty

A matching returned Record is a separate successful application step after a rejected Record, require the actual bounced flag, reversed endpoints, parent, exact `0xffffffff` prefix and identical original bits in the trace

A local function can check only the supplied fields, parent authenticity and delivery belong to the trace validator

A failed remote operation consumes the Desk ID, while Totals retains its previous ID and an immediate rejection consumes no ID

Compare the two topologies on the accounting projection for fresh requests, never require equality of their retry metadata

## Proof obligations

The [parent relation](tolk.spec.md#model) must determine a unique reply for every representable local state, input and context

For each public entry point and decoded input `x`, require `∃! r. Allowed(x,r)` and `Allowed(x,step(x))`, where `r` covers decision, exit, full next state and ordered sends

Define admissible wire data and scalar decoding explicitly, cover all decoded combinations and test malformed encodings separately at the adapter and trace boundaries

Prove both directions of the success condition, exact result on each failure and totality, with no public precondition for authorization, freshness, reachable state, solvency or expected success

In AnTT, define `settled` as both component equalities and both cap bounds in R2

Define `replaced` by `old ≤ total`, `result + old = total + fresh` and `result ≤ K` over natural numbers

These predicates alone permit an implementation which never accepts, require witnesses from genesis for each successful branch and prove that the actual returned values extend the history

Bind the following IDs under each applicable contract in [scope.json](../tools/tolk/examples/pair/verification/scope.json) and [obligations.json](../tools/tolk/examples/pair/verification/obligations.json), expanding each row to a concrete target, statement, assumptions, sources, theorem names and a negative control

| ID | Contract and example target | Claim | Requirements |
|---|---|---|---|
| L1 | Each contract, `model::register`, `model::desk` or `model::totals` | Total deterministic decision, exact rejection priority, unchanged rejected state and no sends | R3, R5, R8 |
| L2 | Register and Desk, their step plus `register-position` or `desk-position` | Canonical sign, exact movement, locality, bounds and fresh ID | R1, R3, R4 |
| L3 | Register and Totals, their step plus `register-totals` or `record-totals` | Independent replacement of each component, no narrowing before range checks | R2, R4 |
| L4 | Desk, `model::desk desk-pending` | Immutable binding, single pending snapshot, only matching success or return clears it, exact restoration | R5, R6, R7 |
| L5 | Desk and Totals, their step plus `desk-intent` or `totals-intent` | Correct logical recipient, complete payload, send count, ordering and flags in the modeled intent | R6, R7 |
| L6 | Each contract, its step plus a contract-specific sequence theorem | Per-address accepted Shift or Record IDs increase, repetition and unrelated replies never apply the same change twice | R3, R7 |
| L7 | Register, `model::register register-history` | Initialization and preservation of both exact sums for every finite single-contract history | R1, R2, R8 |
| S1 | Desk and Totals, their steps coupled to the same `pair-history` theorem | Pending and settled accounting laws over the composed model | R1, R2, R4, R6, R7, R8 |

Use one shared `model` module in the pair so the checked history theorem can mention both functions without adding a dependency outside the [accepted build graph](../tools/tolk/src/proof.ts)

For example, the Desk scope entries for L4 and S1 are `"L4": "model::desk desk-pending"` and `"S1": "model::desk pair-history"`, with `"S1": "model::totals pair-history"` on Totals

The [registry check](../tools/tolk/src/obligations.ts) binds names, reviewers must inspect quantifiers, proof dependencies and actual calls from the adapter

### Composing the pair

Let `U` be the vector of the two slot sums on Desk, `T` the vector on Totals, and `old` and `new` the saved and provisional pairs for the selected slot

The proof state adds one logical message in flight or an empty queue, independently of storage and with no extra model input

| Phase | Necessary accounting relation | Required successor for a complete branch |
|---|---|---|
| Bound and idle | `U = T`, both totals within cap | Rejected root leaves the phase unchanged, accepted Shift creates one Record |
| Record in flight | `U + old = T + new`, Desk busy | Totals commits once and emits Ack or refuses without writing |
| Ack in flight | `U = T`, Desk still busy | Matching Ack clears pending, busy becomes false |
| Return in flight | `U + old = T + new`, Totals unchanged | Matching return restores the original position and leaves no pending message |

Prove a base case after valid binding, preservation on every actual local result including idle rejections and a terminal projection onto the initial books plus the history of committed shifts

Quantify over every finite history reachable by these rules, without assuming the conclusion as an input to a step

Assume one serialized root at a time, authentic causal delivery, adequate fees, no action failure, and exactly one delivery per send or required protocol return

Under these assumptions each started exchange finishes after one Record and one response, prove this by a decreasing count of remaining deliveries, separately from safety

A complete observed trace ending with a busy Desk and no issued response violates the application rules, missing evidence of an issued response makes the run inconclusive

An observed intermediate difference during a pending operation is insufficient to report a fault

Without S1 report `composition=trace-only` for a fully observed pair and withhold the pair proof gate, even if every local proof passed

With S1 report `composition=model-proved` only for this schedule and assumptions

## Build and evidence

Use an isolated integration tree and the [pinned checkout prerequisites](../tools/tolk/ACCEPTANCE.md#run-the-driver-from-a-checkout)

After the subject is frozen, follow the [import workflow](tolk.spec.md#use) from the directory containing `Acton.toml`

```bash
rattle-tolk doctor
# Only for a project that has no verification skeleton
rattle-tolk init .
# Review roles, deployments, initial values, cases, routes and limits
rattle-tolk build
rattle-tolk generate
# Install the frozen model, proofs, reviewed scope and adapter
# Review the lock diff outside CI before approving the immutable build
rattle-tolk lock --update
rattle-tolk prove
rattle-tolk test
rattle-tolk check --json
```

For a case with malformed bits within the profile, use an input-only `bodyBoc64` root and preserve the original length, reserve unsupported shapes for the separate profile control

Use a reviewed schema 1 manifest, the expected [project layout](tolk.spec.md#project) and `verification/model/{src/lib.rt,specs/Lib.antt,proofs/Lib.antt}`

Require the checked Bazel `//:oracle` target, the actual linked executable and its graph, the reviewed lock and a clean run without development flags, holes, axioms, trivial contracts or missing scopes

Retain `verification/src/main.rt` as a reviewed trust boundary for address comparison, dispatch, integer packing and translation of sends, and check its encodings independently against both a separate codec and Acton

The RTK1 process sees only its local predicted pre-state and the standard input context, advance from predictions alone, never pass peer storage, trace suffixes, case names, expectations or observed outputs

Run subject tests separately from controller-owned capture tests, the latter must let a semantic discrepancy reach the comparator without a prior assertion on the expected business result

Validate the [entire evidence structure](tolk.spec.md#traces) before comparing, including the actual StateInit, deployment order, state hash continuity, parent links, action list, outgoing message cells, value, flags, bounces and terminal queue

Use normal parent limits including setup, split long histories into complete independent cases, never truncate a failing branch

Freeze time at `1750000000` and both Acton seeds at `42`, use independent secret randomness only for the external case selection

Run twice from cold environments, compare normalized observations across runs and retain exact original bytes within each run

Replay each discrepancy offline using the stored executable and the specific bundle

```bash
rattle-tolk replay ".rattle-tolk/runs/$RUN_ID/bundle.json" --case "$CASE_ID"
```

## Blind evaluation

### Who can see what

The controller is independent of every evaluated author, tool developer and subject owner, a second reviewer adjudicates without editing submissions

| Role | Allowed | Withheld |
|---|---|---|
| Tool developer | Parent specification, public calibration and synthetic smoke cases | Private domains, held-out projects, witness traces, generator and grading environment |
| AnTT author | Neutral request, resolved rules, ABI, typed inputs and approved language material | Existing implementation, history, tests, independent model, incident references and fault labels |
| Rattle author | Frozen AnTT interface, public rules and toolchain | Tolk, controller interpretation, fault labels and held-out examples |
| Tolk author in B | Approved requirement packet and declarative AnTT interface | Rattle implementation, proof terms, existing subjects, controller and other submissions |
| Integrator | Frozen subject and approved binding materials for one assignment | Answer key, other subjects, hidden labels and grading feedback |
| Controller and reviewer | Sealed evidence under separate access control | No participation in candidate creation or tuning |

Never give this addendum, the incident narrative, public answers or the grading kit as an assignment prompt

A declarative interface may include the complete required behavior but must omit constructive proof terms, executable reference functions, solved examples and implementation commentary

### Mandatory isolation

1. Before handoff, the controller prepares private assignments and an independent oracle from the resolved rules and commits to a versioned generator, policy, environment, seed, ordered case inventory, fault map, expected outcomes, first-divergence rules, thresholds and rerun budget
2. Use a fresh secret 32-byte salt and a commitment `SHA256("BLIND1" || salt || u64be(len(I)) || I)`, where `I` is the canonical UTF-8 inventory of relative paths, lengths and SHA-256 digests sorted by UTF-8 path bytes, using the [parent JSON rules](tolk.spec.md#traces), timestamp the digest with an independent reviewer, seal the contents outside all candidate systems
3. Allocate separate identities and fresh sessions without shared memory, prior conversations, retrieval, network, remote tools, mounted repositories, hidden branches, Git history, caches, shell history, telemetry, build logs, tokens or evaluator access
4. Export only reviewed regular files by exact name and digest, verify the mounted inventory, use a read-only offline dependency image and a new disposable workspace for each role and assignment
5. Record a denial test for a harmless private sentinel, an egress denial, the visible file inventory, tool and image digests, context provenance and the freeze order, never include the actual sentinel or secrets in a public log
6. Freeze candidate source, bindings, model, proof inputs, scope, tool binaries and final artifacts by digest before grading, allow only one-way transfer to the controller
7. Build untrusted sources without private material, run the frozen binary and TVM separately from the answer store, inject only the necessary current input and collect outputs outside the sandbox
8. Use a controller-owned runner, independently verify raw evidence, suppress candidate access to stdout, timing feedback and private CI artifacts, no per-case feedback or retries during the cohort
9. After the final freeze and both runs, the reviewer verifies the commitment opening and provenance, releases aggregate scores only, archives restricted evidence and retires the draw permanently

For a new B subject the initial commitment covers deterministic mutation rules and independent expected semantics, since the candidate code and addresses do not exist yet

After the submission freeze, seal the derived copies, code hashes, concrete addresses, bound paths and admissibility evidence in a linked second inventory before executing a scored run

Apply the same two-stage rule to model changes whose target names depend on the submission, disallow substitutions based on a scored result

Model authors may run open development tests locally, no candidate agent or untrusted process may inspect a private answer key

If a harness requires case files, inject input-only files into a disposable evaluation copy after the build, keep the answer key and case labels outside that copy and verify that no submitted code or lock changed

Missing isolation evidence, a leaked task, a shared context or access to the evaluator invalidates the blind claim, quarantine the run, rotate the entire affected family and restart with fresh agents

A prompt asking an agent to avoid looking at the solution is insufficient, as is deleting the file from a repository with readable history

Prior exposure to public examples cannot be ruled out, require unpublished variants with substantive policy differences, such as a distinct cap per component or a tighter per-shift bound

Disclose all altered clauses to authors and update the oracle, proofs and attainable coverage strata before sealing, renaming alone is insufficient

## Acceptance

### Minimum private workload

Use two fresh policy variants per cell, eight independent assignments in total, with a new agent context for each role and variant

The following counts are proposed engineering gates, they give no statistical guarantee for future contracts

| Gate | Per variant | Required observation |
|---|---|---|
| G0 · Custody | One verified commitment, isolation record and ordered freeze log | Independent reviewer can open the commitment and reconstruct every handoff |
| G1 · Adequacy | One weak relation with matching code and one reject-all pair of model and implementation | The independent interpretation rejects both, even if a self-consistent run is green |
| G2 · Proof sensitivity | One independently qualified change per distinct applicable property ID, plus removal of one registered obligation | Each semantic change fails its intended checked claim and restoration passes, missing registration fails the trust check separately |
| G3 · Tolk sensitivity | Two structurally different clean subjects and two faulty subjects per applicable family, each followed by restoration | Both clean subjects and all restorations match, each change yields the correct first divergence and replay |
| G4 · Generalization | At least 32 different settled histories per single and 48 per pair, plus boundary cases at the model and adapter | Every required stratum has a witnessed outcome and no unresolved difference on a clean subject |
| G5 · Evidence | Separate missing child or missing root, damaged bundle and unsupported layout controls | No semantic detection or successful match from invalid evidence |
| G6 · Repeatability | Two cold executions and private replay of every discrepancy | Same normalized decisions, earliest path, accounting projection and causal order |

For A use a frozen existing subject and independently prepared alternatives with the same ABI, the author never sees which were changed

For B grade the original submission unchanged before running G3 on copies of the submitted and independently written clean subjects, a failed submission cannot be rescued by a different clean implementation

For G2, qualify proof controls at the targeted layer – changing the executable function may fail its step contract before a history theorem is reached, such a result gives no credit for testing the history theorem

The independent grader must compare the submitted model and the TVM observations separately with the controller interpretation, including positive outcomes, rather than treating agreement of two candidate artifacts as sufficient

### Required coverage

| Family | Single and pair | Pair additions |
|---|---|---|
| F1 · Position | Both slots, both directions, exact zero, both sign changes, unchanged other slot | Provisional pair and saved old components |
| F2 · Totals | Separate components, equal net with unequal components, exact cap and first excess, unauthorized aggregate change | Correct replacement on delivery and refusal without a partial commit |
| F3 · Order | Wrong sender, stale, duplicate, skipped ID, boundary at 2^53 and maximum uint64, no wrap | Distinguish accepted Desk ID from last committed Totals ID |
| F4 · Decision | Zero amount, invalid slot, noncanonical local input, simultaneous errors in priority order, required success and preserved rejection | Busy, early and repeated binding |
| F5 · Settlement | Pair only | Successful Ack, genuine refusal and return, restoration across zero in both directions, fresh operation after refusal, duplicate or unrelated reply |
| F6 · Intent | Pair only | Sender and destination identity, payload, mode, amount, flags and exactly one causal response |

G3 therefore requires eight distinct faulty subjects per single variant and twelve per pair variant

Across eight variants the minimum is 80 faulty subjects, 16 clean subjects, 80 restorations and 320 distinct history assignments before reruns, never pool these denominators

G4 includes at least eight successful and eight immediately rejected histories per variant and, for the pair, at least eight further histories with completed remote refusal, including both sign changes

Use at least one multi-root history with both slots and at least one prefix that differs temporarily and settles correctly, the latter applies to the pair only

Report model-only inputs such as unreachable storage, invalid reply combinations and busy branches separately from reachable Acton histories, never fabricate a TVM observation to close a coverage gap

For each changed Tolk subject prequalify a reachable distinguishing witness and a single intended semantic difference, exclude equivalent or uncompilable changes before sealing, never drop a difficult case after grading

### Independent discovery in A

Before the private harness runs, a fresh test author must submit input-only scenarios using the same requirement packet as the AnTT author, without access to any subject or witness

Run that frozen suite on exactly the same subjects first, then run the separately sealed controller cases, record two distinct detection rates

Require at least one independently triggered qualified detection in every applicable family and zero false alarms for the discovery claim, report any untriggered fault explicitly

A controller-supplied witness supports detection on that trace only, a passing comparator with a failed discovery gate must be reported as such and cannot pass track A

### Interpreting a result

Preserve the [driver report](tolk.spec.md#reports) unchanged, store experiment metadata in a separate controller record outside the project

| Evidence | Decision |
|---|---|
| Exit 0 on a clean subject | Require `check`, `modelProof=proved`, `traceCheck=matched`, all applicable claims and independent agreement |
| Exit 4 on a changed Tolk subject | Count a detection only with complete evidence, the expected first case, causal step, instance, error, field path, expected and actual values and identical offline replay |
| Exit 3 on a changed model | Count a rejected proof only for the intended named semantic obligation after a controlled build and reviewed lock, never for drift, parse errors or missing files |
| Exit 1 or 2 | Build, assertion, configuration or unsupported input, report separately and withhold the semantic gate |
| Exit 5 or incomplete evidence | Inconclusive, even when earlier log output looks like a detection |
| Same wrong answer on both sides | Fail adequacy, preserve the original driver fields, classify this as an independent finding |

For semantic sensitivity tests the approved control runs must pass before and after each change, keep the same obligations and assumptions throughout a sensitivity test

The controller must not infer the raw exit code from a substring in a log

Record exact expected failure modes for negative infrastructure controls, a planned exit 2 or 5 may satisfy G5 only

For each cell publish assigned, attempted, complete, inconclusive, leaked and blocked counts, clean matches, false alarms, qualified hits, missed faults, wrong locations, restored matches and covered strata

Use all prequalified faults as the denominator for qualified detection, all assigned clean subjects for false alarms and all required strata for coverage, retain inconclusive counts alongside each metric

Require 100% qualified detections on the controller suite, the separate discovery gate for A, zero false alarms, 100% required coverage, all proof and adequacy controls, successful restoration and repeatability, no missing evidence and no leakage for a pass

The private record must bind each result to cohort, role, track, topology, variant, policy, commitment, freeze receipts, scope, toolchain, subject, model, proof graph, normalized trace, raw bundle, oracle verdict, replay and reviewer approval by digest

| Outer status | Meaning |
|---|---|
| `BLOCKED` | Prerequisite missing, isolation invalid or no eligible run, record the reason |
| `INCONCLUSIVE` | Eligible run lacks trustworthy evidence, never score a missing result as a clean match |
| `FAIL` | Valid evidence demonstrates a missed gate, preserve all independent findings |
| `PASS` | Every mandatory gate for this cell passed with valid custody and complete evidence |

Check custody first, then evidence integrity, then substantive results, retain individual findings even when an overall result is withheld

Always retain `tolkEquivalence=not-proved`, report the four cells separately, and claim the full exercise only if all four pass

## Delivery order

1. Review the policy, application profile, neutral packets and independent interpretation, qualify public arithmetic and wire examples
2. Implement the checked single model and one real local trace, then the composed pair theorem and both complete reply paths
3. Verify that the independent controls distinguish a proof rejection, a trace mismatch, a weak specification and an evidence failure
4. Freeze the toolchain and controller, execute A2 and its single-contract control, then independent B1 and B2 cohorts
5. Publish only reviewed aggregate results with scope, limitations and the tested revision

Repeat compatibility review on a parent, compiler, adapter, ABI or policy change and retire the affected private material

The [local acceptance record](../tools/tolk/ACCEPTANCE.md) covers other examples, none of its passes count toward this experiment
