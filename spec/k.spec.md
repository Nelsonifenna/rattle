# K Framework experiments for Rattle

Implementation proposal · 24 December 2026 · Phase 2 of 2 · Target path `spec/k.spec.md`

[Prerequisite](tvm.spec.md) · [Rattle baseline](https://github.com/ever-guild/rattle/tree/e52c48c0110de3ad80f8c31c007236b722026b1d) · [K baseline](https://github.com/runtimeverification/k/tree/4a46d1231473b599c699160132fd6e76a5c46406) · [K documentation](https://kframework.org/)

## 1. Decision and dependency gate

Start implementation only after the [formal TVM model has been accepted](tvm.spec.md#10-formal-model-acceptance). K supplies input partitions, conditional reachability results and possible orderings of external events. The accepted AnTT model supplies the TVM execution rules and checked computations. Local TON tools supply independent comparisons and transaction evidence.

The first useful question is whether two different pieces of TVM code agree on a declared set of observations under the same resource limits. The second is which message schedules produce distinct observable outcomes. A third, separate experiment may reuse the scheduling work for WASM. A checked theorem about a manually extracted formula, a comparison of compiled getters and a claim about a whole contract have different scopes.

| Change | Required prior evidence | What it may establish |
|---|---|---|
| K0 | Merged T3 and T5, accepted arithmetic and getter profiles | Reproducible search tooling, verified input admission |
| K1 | K0 | Exact finite search over a declared arithmetic domain, with concrete TVM replay |
| K2 | K1 | Conditional symbolic results for reviewed summaries and separately checked AnTT theorems |
| K3 | K2 and T5, accepted `cp0-getter-v1` | Paired execution of two real getter BoCs for specified states and arguments |
| K4 | K1 and T6, accepted `cp0-message-v1` | Reproducible interleavings of the public Desk/Totals fixture |
| K5 | K1 and a separate WASM review | Optional scheduling work outside TVM. It cannot satisfy a TON milestone |

For every TVM job require the two baseline `tvm.acceptance.v1` receipts for `cp0-arith-v1` and `cp0-getter-v1`, their SHA-256 values from the approved CI artifacts or explicit caller-supplied pins, and access to their indexed files. A successful twelve-instruction demonstration alone cannot open this phase. Before installing, compiling or invoking K in the job, call `node tools/tvm/cli.ts verify-receipt --receipt FILE --receipt-sha256 HEX --json` on each required receipt and perform the following checks.

1. Validate the closed receipt schema, digest, indexed files and `status=accepted`. Verify the accepted revision is merged and an ancestor of the checkout being evaluated. A shallow checkout without this information is insufficient.
2. Recompute the exact dependency closure under the current checkout. Check model, profiles, checker, mounts, consumer, sources, assumptions, tests, controls and evidence indices. Rerun the TVM consumer and core checks for the recorded roots, or reuse a verified qualification produced in this same isolated job for the same closure. Reject missing or weaker theorem types.
3. Require P01–P09, V01–V24, the generated corpus, the 919-entry inventory and the admitted instruction variants. For K3/K4 also verify every needed profile-specific capability, including version, execution context, data types, input mode and host assumptions. A required feature absent from a profile is a blocker for that experiment.
4. Return `blocked` with a machine-readable reason if any check fails. Prove with a sentinel executable in tests that no K process ran. Never refresh a stale receipt implicitly. Requalification is a TVM action.

Keep this work opt-in. The AnTT project, existing Tolk and WASM commands, installation bundles and ordinary release jobs must work with no K, Python or solver dependency added by this phase.

## 2. Boundaries and repository layout

| Proposed path | Contents |
|---|---|
| `tools/k/cli.ts` and `lib/` | Node 24 driver, receipt verification, independent baseline, admission, comparisons and reports |
| `tools/k/{schemas,fixtures,tests}/` | Closed wire schemas, checked-in jobs, oracle manifests, positive and negative controls |
| `tools/k/env/` | Toolchain lock, installation instructions, source and binary identities, dependency and license notices |
| `tools/k/definitions/` | K modules for finite choices, scenario scheduling and observation comparison |
| `tools/k/py/` | Pinned PyK driver, typed KORE conversion, symbolic backend, resource limits |
| `tools/k/summaries/` | Versioned formulae, input predicates, observable projections, reviewed links to TVM programs |
| `tools/k/antt/` | A separate consumer of the TVM library and proofs specific to summaries and paired programs |
| `tools/k/README.md` and `CLAIM.md` | Reproduction, supported domains, failure classification, costs, assumptions and decision log |

Keep TVM decoding, arithmetic semantics, gas, exceptions and commits in `tvm-model/`. K1 manipulates only inputs. K2 can evaluate compact, explicitly related mathematical summaries. K4 chooses when to advance a local execution. No new TVM interpreter in K, no foreign runtime hooks in AnTT, no implicit conversion between solver results and kernel proofs. A bundle carries data only. Reconstruct commands and proof templates from the reviewed checkout.

### Toolchain

Use [runtimeverification/k@`4a46d1231473b599c699160132fd6e76a5c46406`](https://github.com/runtimeverification/k/tree/4a46d1231473b599c699160132fd6e76a5c46406) as the initial source lock. Its [Python package](https://github.com/runtimeverification/k/blob/4a46d1231473b599c699160132fd6e76a5c46406/pyk/pyproject.toml) reports `7.1.337`. Use Linux x86-64 and Python 3.11 for the reference job. Lock exact patches, platform, compiler, JDK, K front end, backend revisions, PyK wheel and dependency hashes, solver version, flags and image digest at K0. Build the components from a compatible distribution. The source pin alone is insufficient to identify an installed toolchain.

- **Concrete search.** Compile `PLAN` with `kompile plan.k --main-module PLAN --backend llvm --enable-search` in the staged definitions directory. Use a separate output directory per backend. Use [`KRun.run_pattern`](https://github.com/runtimeverification/k/blob/4a46d1231473b599c699160132fd6e76a5c46406/pyk/src/pyk/ktool/krun.py#L263-L298) with `search_final=True` and `check=True`. Read KORE as typed data. Flatten top-level disjunctions, validate sorts and constructors, and reject residual predicates or variables in a concrete result. Preserve raw outputs. Never parse pretty-printer text as evidence.
- **Symbolic work.** Use a separately compiled Haskell definition, KORE RPC, the pinned SMT solver and `kprove` or PyK reachability APIs. Capture the claim, initial and final constraints, proof graph, dependencies, open nodes and limits. A finite LLVM enumeration does not establish a symbolic claim.
- **Proof boundary.** The pinned [KLean generator](https://github.com/runtimeverification/k/blob/4a46d1231473b599c699160132fd6e76a5c46406/pyk/src/pyk/klean/README.md#L65-L75) describes axioms for functions and an over-approximation that omits rule priorities. Exclude it from the proof chain. Do not assume a K claim, a solver answer or a generated Lean statement has an AnTT proof.

At K0 exercise the actual binaries with a two-branch definition. Obtain two ground results, repeat with identical final business values and distinct event histories, then force a stuck state and a timeout. Require correct classification in all four tests. If the selected distribution lacks [search support](https://github.com/runtimeverification/k/blob/4a46d1231473b599c699160132fd6e76a5c46406/llvm-backend/src/main/java/org/kframework/backend/llvm/LLVMKompileOptions.java), fail qualification and correct the lock. A fallback implementation must report its actual engine.

## 3. Job and result contract

Add JSON Schema draft 2020-12 files. Reject duplicate keys, unknown fields, wrong variants, unsupported numeric ranges and unregistered identifiers. Use the decimal strings, byte encoding, tree manifests and stack order defined in [TVM interchange](tvm.spec.md#6-interchange-and-evidence). Use exact integers throughout. Store budgets in gas units and process limits in separate fields. A job references a reviewed local fixture by ID. The CLI supplies the independently pinned receipts and the digest of the fixture manifest. The program table is part of that manifest.

The complete `tools/k/fixtures/arith-v1/job.json` is

```json
{
  "schema": "rattle.k.job.v1",
  "id": "arith-v1",
  "kind": "finite-arithmetic",
  "profile": "cp0-arith-v1",
  "programs": ["a", "b", "c"],
  "domain": {
    "pMin": "0",
    "pMax": "255",
    "gas": ["66", "67", "82", "83", "1000000"]
  },
  "fuel": 512,
  "projections": ["successful-value", "budget-outcome", "full"],
  "limits": {
    "maxPlans": 1280,
    "maxDepth": 32,
    "searchSeconds": 120,
    "jobSeconds": 7200,
    "memoryMiB": 8192
  }
}
```

These are initial test budgets. Measure actual costs during qualification. Apply wall time and memory limits externally as well as native depth limits. Run compilation as a separate measured step. Record both configured and observed values. A budget change requires a new job digest. For this job require the exact fields and values above. Give each later fixture its own discriminated schema and manifest. Input files cannot supply executable paths, shell fragments, K syntax or AnTT source.

For the concrete plan `p=254, G=67`, require the following data from the KORE adapter.

```json
{
  "schema": "rattle.k.plan.v1",
  "job": "arith-v1",
  "kind": "finite-arithmetic",
  "p": "254",
  "gas": "67",
  "choices": [63, 2, 1]
}
```

Here `choices` means quotient, residue and zero-based gas index. Recompute `p` and the selected gas, and require equality. Bind the plan to the job and toolchain through the enclosing index. Derive a separate `tvm.request.v1` for every program. For A the exact request is

```json
{
  "schema": "tvm.request.v1",
  "case": "arith-a-p254-g67",
  "profile": "cp0-arith-v1",
  "globalVersion": 19,
  "codeBocHex": "b5ee9c720101010100060000087574a984",
  "stack": [{"int": "254"}],
  "gasLimit": "67",
  "fuel": 512,
  "environment": "oracle60-v1"
}
```

Abstract cases and concrete executions must have distinct identities. Hash the exact request, environment, program, model, proof interface, profile and reference versions into the execution key. Reuse an observation only when all these inputs match. Keep a separate membership record for every plan even if executions are shared.


## 4. K1 — finite calibration with exact BoCs

Use three deliberately small hand-encoded programs. They exercise the rounding used in a real getter while avoiding any dependency on a compiler or application ABI. None is claimed to be a compiler output.

| Program | Complete BoC in hex | Computation on initial stack `[p]` | Successful gas |
|---|---|---|---:|
| A | `b5ee9c720101010100060000087574a984` | Two tiny literals 5 and 4, MULDIV, implicit RET | 67 |
| B | `b5ee9c7201010101000800000c80058004a984` | Two signed byte literals 5 and 4, MULDIV, implicit RET | 83 |
| C | `b5ee9c720101010100060000087574a986` | A with MULDIVC in place of MULDIV | 67 |

### Generation and admission

Define a `PLAN` configuration with control, bit index, accumulator, residue, gas index, ordered choices, explicit step budget and terminal tag. Initialization is deterministic. Use two ordinary nondeterministic rewrite rules at each of six bit positions to append 0 or 1 to the quotient. Use two more binary choices to form the residue and five alternatives to select the gas index. Do not assign priorities or `owise` to competing rules. Compute `p = 4q + r` and freeze `[q,r,i]` in a terminal state. The stop tag must be `done` with empty remaining control and a valid plan. Keep an explicit exhausted tag.

Require an independently implemented TypeScript product of consecutive integers 0 through 255 and the five literal budgets. Compare **sets of keys and multiplicities** in stable numeric order. Require 1,280 distinct plans, one each, with exactly 3,840 program requests per engine. No missing results, duplicates, extra results, stuck states, hidden truncation, cutoff or unground term. Detect an extra result beyond the bound before discarding anything. A final-state query alone cannot establish completeness. For this definition prove the six-bit, two-bit and five-way choices cover the specified product by construction and check the returned set independently.

From each plan construct the three typed requests. Invoke the TVM comparison and proof APIs on all requests. Batch witnesses in a single consumer where useful, with an explicit index and a theorem for every member. Require matching Lean and Fift comparisons on their observable fields and checked AnTT instances. A proof about a summary cannot replace the concrete replay. Use the same execution cache for the independent baseline when measuring generation time, and separately report cold execution costs.

### Comparison semantics

- `successful-value` compares the entire typed stack when both runs return exit 0. Otherwise record `inapplicable` with the two exits. Preserve the denominator. A joint failure never counts as successful equality.
- `budget-outcome` compares the pair of visible exit and committed flag at the given budget. A shared exit does not imply the same consumed gas.
- `full` compares every field of `tvm.observation.v1` including consumed and remaining gas, ordered stack, commit and cells. Keep code identity, environment and instruction traces as provenance. Do not require code bytes or program counters to be equal between distinct programs.

The expected matrix below is derived from the instruction costs in [the arithmetic profile](tvm.spec.md#5-first-accepted-profile). Each cell gives visible exit and consumed gas. Check these predictions with the locked tools at implementation time.

| Gas limit | A | B | C | A/B successful-value cases | A/C unequal successful values |
|---:|---|---|---|---:|---:|
| 66 | −14 / 67 | −14 / 78 | −14 / 67 | 0 | 0 |
| 67 | 0 / 67 | −14 / 78 | 0 / 67 | 0 | 192 |
| 82 | 0 / 67 | −14 / 83 | 0 / 67 | 0 | 192 |
| 83 | 0 / 67 | 0 / 83 | 0 / 67 | 256 | 192 |
| 1000000 | 0 / 67 | 0 / 83 | 0 / 67 | 256 | 192 |

A and B agree on all 512 jointly successful cases. They differ in budget outcome for 512 cases and in full observations for all 1,280. B costs 16 more when both succeed. At gas 67 it exhausts gas on the MULDIV charge, at 82 on implicit RET. A and C differ in 768 of 1,024 jointly successful cases. At `p=1, G=67` the values are 1 and 2. At `p=254, G=67` the values are 317 and 318. The identical low-budget failures at 66 are not evidence about rounding.

For each declared difference, minimize by numeric `p` then gas, preserving profile, pair and differing projection. A minimized input must pass the same independent checks. Store both original and smallest confirmed witness. Report a candidate as unconfirmed until reproduced. The calibration command succeeds only if the expected differences and equalities are reproduced exactly. A direct claim of full equality of A and B must report a difference.

## 5. K2 — symbolic comparison and a checked link to TVM

Make the first symbolic comparison materially stronger than K1. Extend the nonnegative domain to `0 ≤ p ≤ 2^63−1`, `83 ≤ G ≤ 2^63−1`, the same accepted bytes, singleton stack and fixed profile environment. Include a negative branch with `−2^63 ≤ p < 0` and `103 ≤ G ≤ 2^63−1`. The signed width is chosen to match the principal field of the later fixture. These programs still have no dictionary or dispatcher.

| ID | Statement to check |
|---|---|
| S1 | A and B terminate successfully with one integer `floor(5p/4)`. Their gas is 67 and 83 respectively. No exceptional path exists on this input domain |
| S2 | C returns `ceil(5p/4)`. Its result equals A exactly when `p mod 4 = 0` and otherwise exceeds A by one |
| S3 | D with payload `a37372a986a3` and E with payload `7372a984` return the same integer for the negative domain. D computes `−ceil(3(−p)/2)` for 103 gas. E computes `floor(3p/2)` for 67 gas. Construct the exact single-cell envelopes by the TVM profile rule |
| S4 | For adequate budgets the stated cost is sufficient. With one gas unit less than each program's own cost its final return exhausts the budget and the visible exit is −14. State this as a separate domain |

Implement the following proof discipline.

1. For each program define a versioned input predicate and **total** summary on that predicate. Bind it to exact BoC bytes, stack tags, gas and observation fields. Prove in AnTT that every admitted run of those bytes reaches the summary, using P01–P08 and the precise profile. Prove coverage and disjointness of any cases. Record theorem types and root identities. A table of sampled values is insufficient.
2. In K represent the paired inputs, shared symbolic variables, precondition, left and right summary states, projections and terminal tags. Instantiate each side independently. An equality implication must require both sides to terminate in the indicated domain. Derive and check inhabitedness with a concrete instance per partition, including boundary values.
3. Use quotient and residue cases to keep the arithmetic linear. For S1/S2 use `p=4q+r` with `q≥0` and `0≤r<4`. The floor is `5q+r` and the ceiling adds one for nonzero residue. For S3 use `−p=2q+r` with `r∈{0,1}`. Both results are `−3q−2r`. Prove the decomposition and absence of 257-bit overflow. Never use truncating host division on signed inputs.
4. Check all-path reachability of the declared projections over the summaries. Require zero open leaves, no hidden trusted claim, no dropped feasible path and an explicit termination argument or declared bound. Capture the reason for every discharged leaf. An infeasible precondition, unresolved solver query, cutoff or partial proof cannot count as success.
5. Express each paired TVM conclusion separately in AnTT and check it with the independent consumer and both kernels. Only that theorem supports a universal TVM statement, within its premises. Matching names, digests and tests bind artifacts operationally. They do not prove a general translation between K and AnTT. Record a K result about a summary even if the corresponding TVM proposition remains open, with its narrower scope.

Check the boundaries `0,1,2,3,4,254,255,2^63−1,−1,−2,−3,−2^63` at sufficient and one-short budgets using both references. Test with an empty domain, a swapped residue rule, a missing path and an incorrectly asserted full equality. Require a reproducible smallest example for the false value-equality claim between A and C. If K cannot express or close a goal, preserve the unresolved graph and retain the independent AnTT result unchanged.


## 6. K3 — migration check on the EVAA getter

Use the repository's [FunC comparison](../tools/tolk/research/evaa/reference/check.sh), [test template](../tools/tolk/research/evaa/reference/positions.tolk.in) and [fixture builder](../tools/tolk/research/evaa/tests/books.tolk). Keep the existing research license and use local, isolated builds. Do not redistribute restricted contract sources or binaries in public CI artifacts.

1. Reproduce the baseline independently. Pin [evaafi/contracts](https://github.com/evaafi/contracts/tree/d9138cb24f03b53522774351aceb38c51a047eee), archive SHA-256 `a4d15839ebb894456eaf9ead284b81c0032ffdd366d5d0ad1197cc2c96542980`, FunC `0.4.6`, the fork's Tolk port, compiler identities, package locks and Acton `1.2.1`. In a separate adapter preserve the built code cells before the reference script removes its temporary directory. Capture the effective VM version. A different version requires corresponding qualification.
2. Run the existing two position tests. Preserve the blank control, principals `254` and `−1`, positive and negative aggregate magnitudes `254` and `1`, missing asset 43 and the exact two balance calls below. Use `testing.setNow(1750000000)` and `testing.setRandomSeed(42)`. Preserve addresses and complete serialized states.
3. For each program bind the actual method ID, dispatcher, original code, data, complete stack, registers, libraries, limits, environment and getter output. Reconstruct the same logical input in each build. If the code cell is exposed in `c7` it must correspond to each program. Declare per-build differences explicitly. Before pairing executions check the two initial states represent the same positions and rates.
4. Execute both BoCs through the admitted TVM profile. Compare each build with its own local reference before comparing builds with each other. Missing dispatch, dictionary lookup, implicit continuation, version or input context gives `incomplete` with the first missing capability. Never replace the getter with A, B, D or E.

| Scenario | Stored principal | Asset argument | Supply rate | Borrow rate | Expected balance |
|---|---:|---:|---:|---:|---:|
| Existing supply test | 254 | 42 | 1250000000000 | 1000000000000 | 317 |
| Existing debt test | −1 | 42 | 1000000000000 | 1500000000000 | −2 |
| New exact supply | 4 | 42 | 1250000000000 | 1500000000000 | 5 |
| New exact debt | −2 | 42 | 1250000000000 | 1500000000000 | −3 |
| New missing-key balance | 254 at key 42 | 43 | 1250000000000 | 1500000000000 | 0 |

For the added domain, build the original `position` with the signed 64-bit principal at dictionary key 42 of width 256. Select assets 42 and 43, fix both new rates from the table and enumerate `p∈[−255,255]` plus `−2^63` and `2^63−1`. This gives 1,026 case keys per build, separate from the original calls. Use one fixed master, owner and context per paired case. Cross-check K partitions with an independent loop. Compare typed result, exit and state effects, then report gas differences separately. Save per-build maximum gas on this domain and the inputs attaining it. A maximum over a finite matrix is not a global bound.

The [getter](../tools/tolk/research/evaa/contracts/logic/user-get-methods.tolk#L13-L17) delegates to [principal lookup](../tools/tolk/research/evaa/contracts/logic/user-utils.tolk#L509-L516) and [present value](../tools/tolk/research/evaa/contracts/logic/utils.tolk#L11-L34). The intended new projection at key 42 is `floor(5p/4)` for nonnegative principals and `−ceil(3(−p)/2)` for negative principals. A missing key yields zero under this fixture. Check each build against this expectation even when the builds agree. The named getter and states are the maximum scope for a paired claim. Full FunC-to-Tolk source equivalence, all entry points, deployed state and compiler correctness remain separate work.

## 7. K4 — order of messages in Desk/Totals

Use the [public pair manifest](../tools/tolk/research/accounting/pair/rattle-tolk.json), [existing test](../tools/tolk/research/accounting/pair/tests/settlement.test.tolk), [Desk](../tools/tolk/research/accounting/pair/contracts/Desk.tolk), [Totals](../tools/tolk/research/accounting/pair/contracts/Totals.tolk) and [accounting specification](tolk.accounting.spec.md#composing-the-pair). Keep the original serialized case and its results. Create a distinct local interleaving fixture with a narrower set of admitted deliveries than the whole network.

### Reproducible starting point

Use the existing issuer, addresses, deployments of one TON each, fixed time `1750000000` and random seed `42`. Start from the public Bind and fully settled Shift tuples `(1,0,true,254)` and `(2,1,false,1)`. Include the repeated second Shift, require exit 402 and drain it. Every issuer root in this fixture is a non-bouncing internal message of 500000000 nanoTON. Require before branching that A is +254, B is −1, Totals has `P=254,N=1`, both last IDs equal 2 and neither busy nor failed is set. Save the complete emulator checkpoint or repeat the exact prefix in a fresh emulator for each plan.

Allow two additional issuer roots, `S3=(3,1,true,3)` and `S4=(4,1,true,1)`. The order fixes S3 before S4. The only other choice is where S4 arrives relative to descendants of S3. Use these event names for destination transactions.

- `S3` sets B provisionally to +2, records the old value and sends `R3`, a 200000000 nanoTON Record with the original 256-bit bounce mode.
- `R3` would take the positive total to 256. Totals rejects with 405. A real bounced Record `B3` must be observed. Desk restores the prior B, clears busy and sets failed while retaining its last ID.
- `S4` during busy rejects with 404. After restoration it sets B to zero, produces `R4` and completes via `A4`, the non-bouncing 50000000 nanoTON Ack. Record message amounts as requested by the contract, with actual delivered value and fees in separate fields.

### Required plans and expected projections

| Plan | Ordered destination transactions | S4 exit | Final B | Final P,N | Last Desk,Totals | Failed |
|---|---|---:|---:|---|---|---|
| early | `S3 S4 R3 B3` | 404 | −1 | 254,1 | 3,2 | true |
| middle | `S3 R3 S4 B3` | 404 | −1 | 254,1 | 3,2 | true |
| late | `S3 R3 B3 S4 R4 A4` | 0 | 0 | 254,0 | 4,4 | false |

All three end idle with A still +254 and cleared saved fields. Require exact raw sender, recipient, message identity, parent, transaction status, hop order and phase-specific observations. The first two share a final accounting projection but have distinct histories. Preserve both. Do not require equal balances after fees or pointwise equality of the two contracts while a change is pending.

Implement K rules for advancing the next available event or admitting S4 once. Keep the chosen order in the configuration. For the first matrix generate the three insertion slots independently from the causal chain `S3 < R3 < B3`. Bind descendants to actual observed events. Never inject an Ack or bounce to complete a plan. Extra unexpected messages must be reported. An impossible plan requires classification and investigation. Absence of one of the three expected replays prevents qualification.

Use [Acton's cursor API](https://github.com/ton-blockchain/acton/blob/v1.2.1/lib/emulation/testing.tolk#L43-L101) to start S3 using `testing.createTraceIterationCursor(from, message)`, advance via `executeN(1)`, then start S4 at the specified destination boundary. Record treasury or helper transactions separately. Drain and check `isDone()` on both cursors. Reject any hidden unconsumed transaction. First demonstrate that two cursors share the intended evolving account state and that replay from the same prefix is stable. If the runner cannot expose the required boundary, report it and qualify a lower-level local adapter before using it.

For each destination transaction, save the actual TVM compute input and compare its checked AnTT result with the local runner's compute outcome, committed cells and ordered raw actions. Verify the action phase, generated messages, delivery and bounce independently through the transaction runner. Record missing pre-state or a skipped compute phase explicitly. An AnTT result about a compute phase cannot certify the scheduler or transaction implementation. Report the terminal conservation check only when the queues are drained and busy is false.

After calibration, add the existing fifth Shift `(5,1,true,1)`. Keep issuer order, allow independent ready descendants and enumerate enabled cursor advances until drained. Bound the extension to three new roots and nine destination transactions after the common prefix. Keep a second enumerator for this small instance. Report any residual frontier instead of declaring the search exhaustive. Count unique legal histories, distinct accounting projections and independently reproduced differences from serialized execution. An alternate schedule can be correct behavior under the stated arrival policy.


## 8. K5 — optional reuse for the WASM host

Keep this outside the TON delivery criteria. Reuse plan IDs, event histories, replay and coverage accounting. Supply a separate machine and environment descriptor. Do not feed WASM bytes to TVM or equate host credits with TVM gas.

Start from the [worker pool](../tools/wasm/host.mjs#L12-L50), [thread tests](../tools/wasm/tests/threads.test.mjs#L54-L153) and [AnTT concurrency relation](../tools/wasm/proofs/output/src/ConcurrencySimulation.antt#L399-L423). Hold slots 0–13 busy. Reserve 14 for A but delay delivery. B completes on 15. C scans once from the beginning with no rewind. Keep separate events for reservation, scan miss, claim, delivery, write and return to idle.

| When A finishes | Slot for C | Output | Word at byte 16 |
|---|---:|---|---:|
| Before C scans slot 14 | 14 | BAC | 67 |
| After C misses 14, before it claims 15 | 15 | BAC | 67 |
| After C claims 15, before it executes | 15 | BAC | 67 |
| After C executes | 15 | BCA | 65 |

These are expected host observations for calibration. Require all four histories and actual replay with a controlled Node host. Then allow a competing D with its own cursor. Distinguish the allocation counter from usable worker slots. Model publication and termination explicitly. Track correspondence with the existing `started` and `collect` transitions. An abstract history needs a checked correspondence argument before it can extend the AnTT claim.

Treat [KWasm](https://github.com/runtimeverification/wasm-semantics/tree/212271bd434bd402e27c42f6416854342733386d) as an independent optional single-threaded experiment. At this revision the [parser tests](https://github.com/runtimeverification/wasm-semantics/blob/212271bd434bd402e27c42f6416854342733386d/pykwasm/src/tests/unit/test_binary_parser.py#L151-L166) exclude shared memory and memory64. Start with the [existing WASM scope](wasm.spec.md) for addresses and a fixed credit response. Explicitly classify unsupported features. The scheduler experiment does not require KWasm.

## 9. Commands, reports and offline replay

Implement the following interface under `tools/k/`. All commands are proposed. Invoke from the Rattle root. `receipt` and `receipt_sha` refer to the arithmetic qualification. `getter_receipt` and `getter_sha` refer to the getter qualification. `manifest_sha` pins the reviewed fixture manifest including the selected job. Always supply the core and getter receipts. For K4 supply the message receipt as another `--receipt FILE --receipt-sha256 HEX` pair.

```bash
driver=(node tools/k/cli.ts)
gate=(--receipt "$receipt" --receipt-sha256 "$receipt_sha"
      --receipt "$getter_receipt" --receipt-sha256 "$getter_sha")
job=(--job tools/k/fixtures/arith-v1/job.json --manifest-sha256 "$manifest_sha")
"${driver[@]}" qualify "${gate[@]}" --json
"${driver[@]}" search "${gate[@]}" "${job[@]}" --json
"${driver[@]}" compare "${gate[@]}" "${job[@]}" --pair a,b --projection full --json
"${driver[@]}" calibrate "${gate[@]}" "${job[@]}" --json
"${driver[@]}" symbolic "${gate[@]}" --job tools/k/fixtures/arith-symbolic-v1/job.json --manifest-sha256 "$symbolic_sha" --json
"${driver[@]}" replay --bundle "$bundle" --index-sha256 "$bundle_sha" --json
"${driver[@]}" verify "${gate[@]}" --bundle "$bundle" --index-sha256 "$bundle_sha" --json
```

- `qualify` checks admission and runs toolchain controls. `search` returns validated plans and coverage, without an execution claim. `compare` runs the selected pair for the supplied case set. `calibrate` evaluates all declared expectations. `symbolic` runs K2 and independently requests the matching AnTT statements. Add `getter` and `schedule` commands with the same job and gate arguments for K3 and K4.
- `replay` validates indexed data, recomputes sets, projections and differences offline without invoking K or the references. Report the recorded evidence and the fresh data-only replay separately. `verify` first rechecks the gate, then regenerates plans and witnesses and verifies the required results with the pinned tools. Changed inputs invalidate dependent caches.
- Emit a single JSON document on stdout and diagnostics on stderr. Return 0 for fulfilled command obligations, 2 for invalid input or unsupported job, 3 for missing qualification, rejected claim or failed proof recheck, 4 for a confirmed unexpected difference or unmet comparison expectation and 5 for incomplete evidence, cutoff or tool failure. Validate completeness before promoting any comparison to a success. Report all stage errors.

### Evidence contract

Store a new directory under `.rattle-k/runs/<id>/` with `index.json`, `report.json`, `job.json`, `manifest.json`, `locks/`, `admission/`, `kore/`, `plans.jsonl`, `baseline.jsonl`, `executions/`, `comparisons.jsonl`, `proofs/` and `metrics.json`. Include original and reduced witnesses for every class of difference. Use the same external index pin, raw-byte digests and atomic publish rule as the TVM model. Include all files required for offline replay. Prohibit references to mutable paths outside the bundle. Keep licensed inputs in private local runs when necessary.

A `rattle.k.report.v1` must have the following fields. Require explicit `not-run` for an unrequested stage. Never silently treat absent data as evidence.

| Field | Required contents |
|---|---|
| `schema`, `jobId`, `jobSha256`, `revision`, `toolchainSha256` | Exact identities of the job, checkout and environment |
| `admission` | Each profile, receipt digest, checked revision, outcome and missing requirements |
| `scope` | Program and context identities, domain, assumptions, observable fields, excluded effects and bounds |
| `search` | Engine, expected, raw, unique, duplicate, missing, extra, stuck, cutoff and open-frontier counts, plan index |
| `execution` | Planned, attempted, completed, unsupported and reproduced counts per program, version and engine |
| `comparisons` | Per pair and projection, eligible, equal, unequal, inapplicable and unresolved counts with first and reduced witnesses |
| `kClaim` | `not-run`, `closed`, `refuted` or `inconclusive` per named K statement, formula and proof graph |
| `anttInstance`, `anttTheorem` | Distinct `not-run`, `checked`, `rejected` or `inconclusive` with exact statement types, inputs, assumptions and kernel records |
| `referenceComparison` | `not-run`, `matched`, `mismatch` or `incomplete` per program against its own references |
| `conclusion` | `blocked`, `incomplete`, `rejected`, `observed-agreement`, `confirmed-difference` or `qualified`, with explicit scope and error list |
| `metrics`, `replay` | Cold and warm time, peak memory, graph size, distinct replays, saved evidence size, versions and replay arguments |

For each projection require `eligible = equal + unequal` and `planned = eligible + inapplicable + unresolved`. Preserve confirmed differences even if other cases remain unresolved. The overall conclusion for an unfinished domain is `incomplete`. Use `qualified` only for successful infrastructure or calibration. Do not propagate this value to the Tolk or WASM report. Keep [`modelProof`, `traceCheck` and `tolkEquivalence`](../tools/tolk/schemas/report.schema.json) unchanged, including `tolkEquivalence=not-proved`. Preserve WASM `proof: unchecked` wherever that is its current scope.

## 10. Acceptance and decision to continue

| Gate | Required regression or negative control |
|---|---|
| K0 | Missing, self-declared, stale and altered receipts fail before any K invocation. Wrong profile, mount or version fails. Ordinary TVM checks still work on a worker without K |
| K1 | Exactly the expected matrix, 1,280 plans, 3,840 complete executions per engine. Detect a missing or duplicated plan, corrupted choice, unexpected KORE constructor, changed observation, fake proof, incomplete search, stuck branch and timeout |
| K2 | S1–S4, nonempty domains, correct boundaries and expected false-claim control. No unresolved leaves in an accepted claim. Replacing a summary under the same name invalidates the link |
| K3 | Original fixture and 1,026 added input keys per build, exact BoC identities, full dispatcher, independently checked inputs and saved paired outputs. Swapped build, missing dictionary key and a changed rate each exercise their own check |
| K4 | All three expected histories, no invented delivery, no residual work. Same final accounting state cannot merge distinct event logs. A missing bounce or out-of-order Ack invalidates the proposed replay |
| K5 | Optional. Four calibrated histories replay on Node and the competing sender experiment reports actual coverage and limitations |

Use a manual workflow during research. Pin dependencies before execution, retain machine-readable evidence and allow offline reproduction. Keep fixture updates in a separate reviewed change. Never regenerate expected observations from the implementation under test. Run the existing Tolk, WASM and TVM regression paths without installing K. Promote only stable, bounded checks to relevant path-filtered CI after review.

K1 is deliberately solvable by a short loop. Its purpose is to check the interface. A permanent dependency needs separate justification. Compare the same domains and replay budgets against the simple baseline. Measure cold setup, warm search, replay cost, memory, confirmed additional behaviors and proof maintenance. Continue to production integration only if at least one later task produces a useful symbolic result beyond the finite baseline, a new reproducible application-level distinction absent from the existing suite, or a measurable reduction in needed concrete replays at the same justified coverage. Document the evidence and ongoing cost. If none does, keep the TVM model, fixtures and independent checks usable and leave K experimental.
