# Wasm contracts with Rattle and AnTT

<a name="rust-smart-contracts-with-rattle-and-antt"></a>

WC/1 · Ever Guild · 29 December 2026 · [Driver guide](../tools/contracts/README.md) · [Evidence matrix](../tools/contracts/acceptance/matrix.json)

Choose the VM that runs the deployed contract, then compare its execution with an independent Rattle model checked in AnTT

The [driver](../tools/contracts/src/main.rs) recognizes two targets in development, [Acki Nacki AVM](wasm.avm.spec.md) and [NEAR](wasm.near.spec.md)

The 18 proposed profiles define 41 acceptance cases for future adapters and add no CLI targets

- For a Rust project, build the contract with the chain SDK
- For an existing deployment, start with the actual module, a snapshot, a historical execution or a read-only account reference
- State each public promise as a property and check the final Wasm under the selected host

[Profiles](#1-decision) · [Workflows](#2-developer-workflows) · [Project](#3-project-and-lock) · [Semantics](#4-model-and-evidence) · [Results](#7-results-and-replay) · [Acceptance](#8-acceptance-matrix) · [Delivery](#9-implementation-plan)

<a name="1-decision"></a>

## Choose a profile

The driver records evidence, property declarations and proof coverage, compares results independently and replays saved runs offline

Each versioned adapter handles language bindings, admission, execution, state projection, ordering, fees and finality

Represent native effects as a tagged union and retain unknown effects in the record, blocking any claim that depends on their meaning

Use one profile per contract execution environment

A chain can expose several VMs and several chains can share a profile, but each chain must qualify its own runtime, host extensions and network configuration

The target ID identifies the adapter revision, so pin the protocol and tool versions separately

### Profiles in development

Check the [scope of each gate](../tools/contracts/acceptance/matrix.json) before relying on a result

| Profile | Target ID | Unit of execution | Public interface | Local host |
|---|---|---|---|---|
| [Acki Nacki AVM](wasm.avm.spec.md) | `acki-avm-v2` | Admitted message or explicit batch, including host settlement | ACAB methods and descriptor routed through guest entrypoints | Exact AVM distribution, Wasmtime profile and stateful local stand |
| [NEAR Protocol](wasm.near.spec.md) | `near-wasm-v1` | Ordered actions in an action receipt and its dependent receipts | Method exports plus the protocol's `env` interface | Matching nearcore sandbox and runtime configuration |

### Proposed profiles for Rust contracts

Each proposal lists the artifact, admission rules, execution evidence, expected observations and upstream references

| Profile and candidate networks | Proposed ID | First distinction to test |
|---|---|---|
| [CosmWasm](wasm.cosmwasm.spec.md) · Osmosis, Injective, Juno, Archway, Neutron | `cosmwasm-wasm-v1` | A handled submessage failure can preserve the parent's writes |
| [Soroban](wasm.soroban.spec.md) · Stellar | `soroban-wasm-v1` | Check authorization along the invocation tree and storage lifetimes by durability |
| [Internet Computer](wasm.icp.spec.md) | `icp-wasm-v1` | An update and its later callback commit separately |
| [Gear](wasm.gear.spec.md) · Vara Network | `gear-wasm-v1` | Other messages can change state while a program waits |
| [MultiversX](wasm.multiversx.spec.md) | `multiversx-wasm-v1` | Same-shard rollback and cross-shard completion have different boundaries |
| [Concordium V1](wasm.concordium.spec.md) | `concordium-wasm-v1` | A self-call after an upgrade can run new code while the outer frame uses old code |
| [Casper VM V1](wasm.casper.spec.md) | `casper-wasm-v1` | Installation and versioned package invocation select different artifacts |
| [Radix Engine](wasm.radix.spec.md) · Scrypto | `radix-wasm-v1` | A committed transaction can contain an application failure |
| [DuskVM](wasm.dusk.spec.md) · Dusk L1 | `dusk-wasm-v1` | The contract and its data driver are separate Wasm builds |
| [Linera](wasm.linera.spec.md) | `linera-wasm-v1` | The same application has distinct state on each microchain |
| [Partisia Blockchain](wasm.partisia.spec.md) · public contracts | `partisia-wasm-v1` | One event group can contain committed and failed interactions |
| [Stylus](wasm.stylus.spec.md) · Arbitrum One and Nova | `stylus-wasm-v1` | Stored bytes, activation and the executing storage context are separate facts |
| [Substrate pallet-contracts](wasm.pallet-contracts.spec.md) · compatible runtimes only | `pallet-contracts-wasm-v1` | A caller can handle a callee's revert |
| [Secret Network](wasm.secret.spec.md) | `secret-wasm-v1` | Public ciphertext cannot establish a private state transition |
| [Oasis Cipher](wasm.cipher.spec.md) | `cipher-wasm-v1` | One code ID can serve several instances with distinct storage |

### Proposed profiles for prebuilt modules

Start with the existing binary workflow for compiled contracts and their interfaces, leaving source generators for other languages outside the initial scope

| Profile and candidate networks | Proposed ID | First distinction to test |
|---|---|---|
| [Antelope](wasm.antelope.spec.md) · Vaulta and WAX | `antelope-wasm-v1` | Failure in a later action can revert earlier writes |
| [Massa](wasm.massa.spec.md) | `massa-wasm-v1` | An async message can expire without executing |
| [Koinos](wasm.koinos.spec.md) | `koinos-wasm-v1` | A read-only call cannot establish transaction effects |

### Routing limits

Include a host when the user contract itself is a Wasm module or a documented envelope from which the host admits Wasm

- Require a reproducible path from the deployment artifact to the observed execution
- A Rust SDK, an `env` import, a browser build or a node runtime compiled to Wasm cannot select an adapter

- Check the exact network and block
- [Astar](https://docs.astar.network/docs/learn/smart-contracts/) wound down Wasm contracts in October 2026
- Historical executions require an earlier compatible runtime
- [ink! v6](https://use.ink/docs/v6/faq/migrating-from-ink-5-to-6/) targets PolkaVM
- Check [Stylus activation policy](https://docs.arbitrum.io/notices/stylus-activation-pause-notice) independently of code availability
- [Solana programs](https://solana.com/developers/docs/core/programs/program-execution) use sBPF
- [Tezos L1 contracts](https://docs.tezos.com/smart-contracts/languages/michelson) use Michelson
- A [Smart Rollup kernel](https://docs.tezos.com/architecture/smart-rollups) needs a separate rollup model
- Route conventional EVM bytecode to the [EVM design](evm.spec.md)
- For Acki Nacki TVM, nested `RUNWASM` and bridge legs follow [the mixed-system rules](wasm.avm.spec.md#57-legacy-and-mixed-systems)
- A missing leg keeps a cross-VM claim incomplete

### Existing work and scope

- Use the [project setup](../docs/llms.txt) for the prebuilt compiler and matching sources
- Pin the contract driver separately
- The [Tolk driver's scope, registry and replay pattern](https://github.com/ever-guild/rattle/blob/3ee6ddf58e7b55464127d04871f5e58752524617/tools/tolk/README.md) informs WC/1
- Its TON addresses, cells, wire format, Acton runner and closure rules stay in that driver
- [Compiling Rattle to Wasm](wasm.spec.md) is a separate workflow
- The [original credit theorem](https://github.com/ever-guild/rattle/blob/4063b25637b99fbd8ea35b1726a9683597e012c3/spec/wasm.spec.md) assumes a synchronous host
- WC/1 can run its oracle as a Linux program independently
- Rust compiler MIR and Rattle MIR have distinct semantics
- No verified Rust compiler, general decompiler, SDK replacement, wallet connection, published transaction, key custody, universal deployment guarantee or liveness guarantee is part of WC/1
- Preserve [Rattle's trust boundary](https://github.com/ever-guild/rattle/blob/3ee6ddf58e7b55464127d04871f5e58752524617/rattle/docs/THREAT_MODEL.md)
- No third-party guest, build hook, downloaded proof or user-supplied executable may run in the proof-checking process

In WC/1, `must` marks an acceptance condition

The CLI examples describe the intended NEAR and AVM workflows

Check the [driver guide](../tools/contracts/README.md) at the pinned revision for available commands and flags, and use each upstream tool’s pinned interface

<a name="2-developer-workflows"></a>

## Developer workflows

<a name="21-write-a-new-contract"></a>

### Write a new contract

```sh
rattle-contract init --target near-wasm-v1 --template reservation --out ./reserve
cd reserve
rattle-contract doctor
rattle-contract generate
rattle-contract lock --update
rattle-contract prove
rattle-contract check
rattle-contract replay --bundle ./saved-run --index-sha256 "$DIGEST"
```

Substitute `acki-avm-v2` for the AVM variant

- Generate a native Rust project, SDK wrapper, pure domain module, explicit serializers, scope, model skeleton, proof obligations and positive and negative scenarios
- Bind `./saved-run` and `DIGEST` to the directory and digest returned by `check`
- Never overwrite handwritten Rust, Rattle or AnTT
- Mark missing property bodies `unproved`
- A placeholder, tautological generator test or empty registry must prevent a passing check

First state who may initiate a change, what is spent, when an obligation becomes final, what survives failure and which earlier states can be migrated

- Model errors as observable alternatives
- Require a positive witness for each successful branch and one negative control per property
- Generate unit tests and integration inputs from the same input vectors
- Generate expected outputs only from the reviewed specification and its checked model

For each change, show added and removed entrypoints, caller classes, codecs, state prefixes or schema IDs, effects, gas bounds, dependencies, assumptions, tests and proof coverage

- `generate --check` detects drift without writing
- `lock --update` emits the diff between the previous and updated locks, invalidates dependent evidence and never approves new semantics
- CI uses the checked-in lock with no implicit update

<a name="22-check-an-existing-project"></a>

### Check an existing project

```sh
rattle-contract inspect --target acki-avm-v2 --source ./contract
rattle-contract inspect --target near-wasm-v1 --wasm ./contract.wasm
rattle-contract attach --source ./contract --out ./review
rattle-contract build --project ./review
rattle-contract compare --project ./review
rattle-contract check --project ./review
```

`inspect` is static by default

- `attach` writes a sidecar outside the target, records its original tree and requires an unambiguous target or an explicit selection
- An existing repository need not adopt a new build system
- In a workspace require the selected package, features, method set and output path
- Never resolve two possible modules by filename order
- Permit prebuilt mode with no source execution

| Available input | First useful result | Blocked conclusion |
|---|---|---|
| Source + reviewed build | Rebuild, extract interface, run exact output and test properties | Deployed identity until a network binding is present |
| Raw Wasm only | Module inventory, host requirements, observed raw behaviour if the host admits it | Rust source, parameter names or typed storage from exports alone |
| Wasm + interface + projection | Check declared transitions on supplied inputs and state | Unobserved entrypoints and arbitrary executions |
| Account only | Identify code or code reference, context, state availability and missing inputs | Behaviour when no executable or usable history is available |
| Trace or archive only | Compare a stated projection of observed facts with a model | Re-execution without a complete executable, prestate and context |

Existing projects require an expectation source independent of the implementation

- Record its origin, revision, exact scope and interpretation
- Accept a protocol standard, a published promise, a reviewed invariant or a reference implementation with declared trust
- Record inferred rules as `candidate` until reviewed
- A trace learned from the same implementation cannot certify that implementation
- A candidate may drive exploration but cannot satisfy a required checked property

<a name="23-bind-a-deployed-instance-or-history"></a>

### Bind a deployed instance or history

```sh
rattle-contract capture --target near-wasm-v1 --network mainnet --account "$ACCOUNT" --block final --out ./snapshot
rattle-contract capture --target acki-avm-v2 --network shellnet --account "$DAPP:$ACCOUNT_ID" --out ./snapshot-avm
rattle-contract bind --project ./review --snapshot ./snapshot-avm
rattle-contract compare --project ./review --evidence ./observations
rattle-contract check --project ./review --claim deployed
```

`capture` permits only allowlisted read operations

- Freeze network identity including genesis or equivalent network discriminator, adapter, node and API identity, observation time, block or explicit absence of one, relevant shard or partition, every request and response, and the trust source
- Separate a network assertion from independently checked inclusion and finality
- Never use a later block to fill an earlier missing field
- Treat a network reset as a new chain even if its display name survives

Resolve the active code at execution for each actor

- Bind the input, code, version, runtime, dependencies and state touched at every upgrade boundary
- A snapshot of the end of a block alone cannot establish the state before an arbitrary receipt inside the block
- Store transaction and receipt or message order, state deltas or a trustworthy prestate witness
- Record the first unrecoverable gap
- Label a sandbox execution from imported state `fork` and keep it separate from historical execution

<a name="3-project-and-lock"></a>

## Project and lock

The driver lives in [`tools/contracts/`](../tools/contracts/) with host harnesses under [`tools/contracts/adapters/`](../tools/contracts/adapters/) and guidance in [`skills/rattle-contract/`](../skills/rattle-contract/)

- Keep [`spec/wasm.spec.md`](../spec/wasm.spec.md) and the Tolk schemas independently readable
- The project root contains `rattle-contract.json`, `rattle-contract.lock.json`, `verification/{scope,obligations,projection}.json`, `verification/model/`, `verification/cases/` and `verification/negative/`
- Private outputs live under `.rattle-contract/runs/<id>/`

The generated NEAR project can start with this manifest

```json
{
  "schema": "wc/project/1",
  "target": "near-wasm-v1",
  "claim": "local",
  "actors": [
    {"id":"vault","source":"./contracts/vault","package":"vault","code":"local"},
    {"id":"worker","source":"./contracts/worker","package":"worker","code":"local"}
  ],
  "runtime": {"kind":"near-sandbox","config":"./runtime.json"},
  "scope": "verification/scope.json",
  "obligations": "verification/obligations.json",
  "projection": "verification/projection.json",
  "cases": ["reserve-ok","reserve-failed","callback-failed","interleaved"],
  "bounds": {"maxSteps":64,"maxActors":4,"maxPending":8,"maxSchedules":16}
}
```

For AVM select `acki-avm-v2`, `avm-local-stand` and per-actor `wasm`, `acab`, `descriptor` or a source build producing them

- A raw-only input may omit companion files for inventory
- An active check must supply what its adapter and property require
- Actors may be `observed`, `local` or `assumed` peers
- A mock peer's guarantee is conditional on its recorded interface contract
- Do not mix targets in one local execution
- A cross-target evidence graph can join separately qualified runs with a reviewed mapping

### Lock requirements

#### File identity

Use SHA-256 over unmodified file bytes for bundle integrity

- Store chain-specific identities with their algorithm, domain, encoding and byte range separately
- Include the source tree, submodules, build recipe, lockfiles, dependencies, compilers, flags, features, scripts, generated files, environment allowlist, image digest, postprocessors and final deployed bytes
- Record independently rebuilt outputs and first difference
- A stripped or normalized binary can be diagnostic only

#### Toolchain and inputs

Pin the host executable, configuration, SDK, target ISA and features, limits, adapter, interface, schema, model, proof graph, checker, scenario corpus, negative controls and projection

- Pin seeds, clocks, protocol, phase, accounts, initial balances, storage, identities, external reads, dependency assumptions, delivery policy and all resource bounds
- Distinguish absent, unavailable, zero and empty values

#### Bundle layout

Require relative confined paths in a bundle, unique sorted file entries, sizes and digests

- Reject duplicate keys, links, traversal, extra executables, unbounded decompression and unknown critical fields
- Use UTF-8 JSON with RFC 8785 canonicalization for index digests
- Keep raw payloads untouched
- Encode unsigned machine values as canonical decimal strings with an explicit range and unit
- Structural indices are nonnegative safe JSON integers
- Encode bytes as standard padded base64 or fixed lowercase hex specified by field

#### Resource limits

Enforce independent budgets for input bytes, Wasm sections, decoding depth, memory, wall time, stored evidence, host calls and scheduler exploration

- Record the requested and actual limits
- A killed worker or exhausted search leaves an incomplete obligation
- A witnessed in-protocol out-of-gas outcome can be an expected successful test

<a name="4-model-and-evidence"></a>

## Model and evidence

<a name="41-independent-oracle"></a>

### Independent oracle

Use a typed, length-limited, versioned data protocol (`wc/step/1`)

- Record one request and response per step
- No shell dispatch
- The following signatures describe the logical interface

```text
predict(profile, model_state, command, pre_context, dependency_inputs)
    -> allowed { decision, projected_after, ordered_effects, commitments, next_state }
observe(raw_execution, projection) -> actual, completeness, raw_refs
compare(allowed, actual) -> matched | mismatch(pointer, expected, actual) | incomplete(reason)
```

An allowed set must be finite or have a checked membership predicate

- Prove progress for valid inputs, explicit refusal for invalid inputs inside the declared domain and an invariant for every permitted successor
- For nondeterminism, report which alternative matched and prove that every permitted alternative preserves the invariant
- An unrestricted predicate or always-refuse implementation cannot pass the positive witnesses

Initialize the oracle once from verified or explicitly assumed prestate

- Advance from its own prior result
- For a known peer, derive its reply from the separate peer model
- An observed unmodelled peer's incoming result may be a new input only on the next step, marked conditional
- Never pass the same step's observed status, poststate, event, effect list, gas result or expected fields to `predict`
- For resource-dependent branches, use a separately checked cost model or state a conditional property with the meter in the trusted base
- Never compare a measured cost with itself

A property declaration starts with an origin, a review status and an unset proof result

- Treat all proof hints in a manifest as requests
- Accept proof results only from the current checker record
- The minimum proof registry links `propertyId → actor/version → methods → predicate → Rattle definition → AnTT theorem(s) → assumptions → case IDs → negative controls → source locations`
- Record checked, missing and rejected obligations separately
- Verify actual theorem dependencies, domain, preconditions, absence of unapproved axioms, adapter coverage and executable identity
- Explicitly mark the serializer and any unproved driver glue trusted
- `--unproved` can support comparison only

For a new project prove at least initialization, preservation under one step, a sequence invariant by induction, rejection of unauthorized requests and a successful non-vacuity case

- For inter-contract flows prove preservation through send, pending, result and compensation
- Proving eventual delivery additionally requires an explicit fairness model and a separate theorem
- WC/1 reports no liveness result by default

<a name="42-starter-specification-for-both-sdks"></a>

### Starter specification for both SDKs

The NEAR and AVM example tracks application credits

- Never add native gas, SHELL or deposit refunds to this ledger
- Let `free`, `pending[id].amount` and `done` be nonnegative bounded values
- `issued = free + Σpending + done` holds per asset
- Store a durable consumed-ID set or a proved equivalent
- Define `reserve(id, amount, peer)` for a fresh authorized request with `0 < amount ≤ free`
- Move the amount to pending and emit exactly one request with a bound peer and operation identity
- Commit both or neither under the target's local rules

An authenticated matching success removes the pending entry and increases `done` once

- A definitive business refusal removes it and restores `free` once
- A handler that fails to commit leaves the local pending entry intact
- A timeout, missing response, ordinary user input or unverified remote failure is insufficient to reimburse
- Require an authenticated final result or a reviewed recovery path
- For a duplicate business notification, the example policy leaves balances unchanged
- Do not assume a duplicated network receipt is a valid protocol schedule

| Step | Input | Free | Pending | Done | Expected observation |
|---|---|---:|---|---:|---|
| 0 | Initialize | 10 | empty | 0 | No request |
| 1 | Reserve A for 4 | 6 | A=4 | 0 | One request to P |
| 2 | Reserve B for 3 | 3 | A=4, B=3 | 0 | One request to Q |
| 3 | B succeeds | 3 | A=4 | 3 | B consumed |
| 4 | Handler for A fails to commit | 3 | A=4 | 3 | No automatic local repair |
| 5 | Authorized resolution of A with definitive refusal | 7 | empty | 3 | A consumed |
| 6 | Duplicate resolution for A | 7 | empty | 3 | No second credit |

Step 5 is an application operation, not a second automatic callback

- Require the recovery evidence to identify the operation, peer, disposition and version
- If recovery is absent, terminate at step 4 with a pending obligation
- Test `0`, `1`, maximum, over-limit, rounding, changed peer, reused ID, wrong sender, reversed independent results and migration with outstanding A
- A control that credits the wrong account while preserving the sum must fail a separate ownership property

#### Rust template requirements

Keep one deterministic domain function of the form `transition(ledger, verified_command) → Result<(next_ledger, effects), refusal>`

- Use checked integer operations and explicit units
- The SDK layer validates the caller and native context, decodes wire data, constructs the verified command and materializes the returned effects
- Keep the financial rule in the domain function alone
- Test that wrappers cannot bypass or silently discard a refusal
- Commit an operation identifier before exposing an asynchronous dependency
- Never allocate the same identifier twice across an upgrade

For AVM the wrapper maps an outbound intent and its callback index to the operation, then checks the causal fields and expected peer when processing the result

- For NEAR the wrapper records the pending entry, schedules a peer promise and a private self-callback carrying the operation ID, and validates the expected result count and encoding
- Both adapters compare the business rule over the same projection
- Keep fees, deposits and host rollback in separate target properties

Write the proof obligations against bounded amounts using a mathematical sum for the invariant

The following obligations relate a ledger L to its successor L′

- `total(L′) = total(L)` for the fixed-supply example, including pending funds
- For every peer other than the ticket's bound beneficiary, its completed amount is unchanged
- For the bound peer, the increase is exactly the pending amount on successful resolution and zero otherwise
- Any terminal ticket stays terminal
- A rejected or repeated resolution has no application effect
- A request accepted once produces one corresponding intent
- A refused request produces none
- For at least one valid fresh request the specification requires acceptance
- For every valid fresh request satisfying the complete guard and resource assumptions, the model must accept
- Reject a model that permits every request to fail

These are mathematical obligations for the proposed AnTT definitions

No theorem is claimed here

<a name="43-observations-and-ordering"></a>

### Observations and ordering

#### Execution records

Each record binds run, case, step, actor, target, code ID, raw input, prestate reference, native block, receipt and message IDs, causal parents with edge kind and index, pre-context, phase, runtime status, return bytes, committed state delta, emitted effects, fee ledger, resource evidence, projection hash and raw references

- Separate attempted guest effects from committed host effects
- Preserve failed attempts and events even when reverted

#### Projection

A projection declares required fields, types, units, presence, source and exact comparison rules

- Preserve untouched raw bytes beside decoded values
- Include a frame condition for keys or accounts that must remain unchanged
- Extra writes cannot disappear behind a getter
- Mark every unknown required value incomplete
- Absence of an effect in a complete list differs from absence of that list

#### Causal order

Establish causal order from the native protocol and state conflicts

- Preserve order inside an ordered list
- Never sort transfers by amount or results by wall time
- Compare raw IDs inside one run
- Across executions use a bijective map by parent, action or output index, actor, role and payload, with an explicit ambiguity check
- Hash differences must remain visible
- Exact historical replay also requires authentic native identities

#### Schedules

Explore the recorded schedule first

- Generate bounded alternative orders only from protocol-permitted independent edges
- Record explored, skipped and truncated schedules
- A case may stop at send only if its declared property ends there
- A settlement claim requires closure of all relevant value movements and explicit terminal or allowed pending states

#### First difference

Compare in manifest case order, causal step order with stable IDs for ties, then declared field order

- Report a JSON Pointer, typed expectation, observation, raw byte reference and the shortest known valid prefix
- A shrinker must preserve admission, dependencies, balances and reproduced failure
- A synthetic counterfactual stays labelled synthetic

<a name="5-acki-nacki-profile"></a>

## Acki Nacki profile

The [AVM specification](wasm.avm.spec.md) covers the Wasm, ACAB and descriptor triple, message admission, lifecycle, settlement and account binding

See [A01–A12](wasm.avm.spec.md#acceptance) for its acceptance criteria

- <a name="51-build-and-admit"></a>[Build and admit](wasm.avm.spec.md#51-build-and-admit)
- <a name="52-model-the-actual-message"></a>[Model the actual message](wasm.avm.spec.md#52-model-the-actual-message)
- <a name="53-reconstruct-state-and-upgrades"></a>[Reconstruct state and upgrades](wasm.avm.spec.md#53-reconstruct-state-and-upgrades)
- <a name="54-account-for-resources"></a>[Account for resources](wasm.avm.spec.md#54-account-for-resources)
- <a name="55-collect-execution-evidence"></a>[Collect execution evidence](wasm.avm.spec.md#55-collect-execution-evidence)
- <a name="56-bind-existing-avm-accounts"></a>[Bind existing AVM accounts](wasm.avm.spec.md#56-bind-existing-avm-accounts)
- <a name="57-legacy-and-mixed-systems"></a>[Legacy and mixed systems](wasm.avm.spec.md#57-legacy-and-mixed-systems)

<a name="6-near-profile"></a>

## NEAR profile

The [NEAR specification](wasm.near.spec.md) covers the final Wasm, SDK wrappers, receipt graph, global code and the fungible token resolver

See [N01–N12](wasm.near.spec.md#acceptance) for its acceptance criteria

- <a name="61-rebuild-and-inventory"></a>[Rebuild and inventory](wasm.near.spec.md#61-rebuild-and-inventory)
- <a name="62-check-the-wrapper-and-storage"></a>[Check the wrapper and storage](wasm.near.spec.md#62-check-the-wrapper-and-storage)
- <a name="63-reconstruct-the-receipt-graph"></a>[Reconstruct the receipt graph](wasm.near.spec.md#63-reconstruct-the-receipt-graph)
- <a name="64-bind-code-state-and-history"></a>[Bind code, state and history](wasm.near.spec.md#64-bind-code-state-and-history)
- <a name="65-applied-example-for-an-existing-rust-contract"></a>[Applied example for an existing Rust contract](wasm.near.spec.md#65-applied-example-for-an-existing-rust-contract)

<a name="7-results-and-replay"></a>

## Results and replay

Return JSON and a short report for each actor, property and code version

Include schedules, assumptions, unsupported features, uncovered methods, omitted fields and separate counts for completed and required checks

Show discrepancies alongside gaps and keep the individual results visible without a single score

| Field | Allowed values |
|---|---|
| `claim` | `local`, `fork`, `deployed`, `historical` |
| `sourceBinding` | `exact-bytes`, `different`, `missing`, `not-requested` |
| `codeBinding` | `exact-bytes`, `hash-match`, `different`, `unknown`, `local-only` |
| `interfaceBinding` | `bound`, `assumed`, `raw-only`, `conflict`, `unknown` |
| `anchor` | `local`, `latest-only`, `block-pinned`, `verified`, `conflict` |
| `modelProof` | `proved`, `unproved`, `rejected`, `not-run` |
| `traceCheck` | `matched`, `mismatch`, `incomplete`, `not-run` |
| `coverage` | `complete`, `partial`, `none` relative to a locked, nonempty scope |
| `implementationEquivalence` | `not-proved` for every WC/1 result |

Attach a trust map to each network fact (`provider`, `checked-inclusion` or `verified-anchor` plus the method and trust root)

- Inclusion and finality have independent checks
- `deployed` means the exact executable selected at an authenticated anchor was tested under the declared local host assumptions
- A `deployed` result does not establish that the tests ran on-chain
- `historical` additionally requires the original ordered inputs, actual contexts, relevant code and causally complete state and outcome evidence
- A local host unable to reproduce the relevant network semantics cannot establish historical execution

Strict `check` requires `proved` for every mandatory model property, `matched`, `complete`, all required controls, a valid binding between the tools and the lock, approved assumptions and no gaps in the declared projection

- A source claim additionally needs `exact-bytes`
- A typed claim needs a bound interface or an expressly conditional local assumption
- For `fork` require a consistent pinned snapshot with stated trust
- For `deployed` and `historical` require a verified anchor, executable binding and verified relevant network facts
- For hash-only binding independently acquire the actual module, recompute its native digest and bind relevant metadata
- A missing ABI can still permit a reviewed raw-byte property

`inspect`, `build`, `capture` and `compare` may complete without a theorem

- Report the operation that finished
- Never print `pass` for comparison alone
- Record each missing proof, changed source, partial inventory, missing witness, tool error, unsupported feature and counterexample with a diagnostic code
- A rebuild discrepancy is an identity result and carries no financial severity

| Exit | Meaning |
|---:|---|
| 0 | Operation complete, with a scoped pass available only from strict `check` |
| 1 | Target build or test harness assertion failed unexpectedly |
| 2 | Invalid configuration, ambiguous target, unsupported selected profile or interface drift |
| 3 | Missing, stale or rejected required proof |
| 4 | Complete and trustworthy observations contradict a declared expectation |
| 5 | Inconclusive evidence, invalid bundle, worker failure, resource interruption or missing anchor |

Validate integrity first

- Preserve all independent diagnostics
- Primary exit precedence is invalid bundle, invalid configuration, build failure, required proof failure, comparable contradiction, remaining incompleteness
- `compare` requires no proofs
- Exit 4 requires complete evidence for the disputed prefix
- Mark unrelated missing cases as partial coverage
- A required missing poststate is 5
- A complete effect array missing a promised effect is 4
- A guest rejection expected by a case is a normal observed result

<a name="71-offline-evidence"></a>

### Offline evidence

The run index must bind `report.json`, `scope.json`, proof inputs and outputs, tool manifests, canonical projection, ordered case list, negative controls, raw observations and normalized graph

- Include `expected` and `actual` separately
- `index.json` lists all bundle payloads except itself
- Publish its digest outside the bundle
- Without an independent trust channel a local digest detects corruption only
- Exclude credentials, auth headers, private keys, wallet state and unnecessary personal data

- `replay` validates the index and referenced files, reconstructs the projection and re-runs the trusted local oracle pinned by digest
- Never fetch, rebuild, invoke a bundled executable or trust the saved verdict
- Preserve proof status and first mismatch
- A missing local tool gives `REPLAY_TOOL_MISSING` and exit 5
- `reexecute` starts a fresh, isolated target host from pinned input and compares a newly produced execution
- Keep both runs
- Distinguish partial rerun, oracle replay and exact historical execution
- Separate network acquisition, untrusted builds, contract execution and trusted checking into workers
- Use read-only inputs, an ephemeral work area, reviewed tool images, resource limits and a network-disabled execution phase
- No credentials or host sockets
- Keep untrusted code out of Rattle
- Transfer only bounded data through a checked parser and review any imported oracle
- Name the host, selected toolchain, SDK, projection, collector, assumptions, checker and any unchecked code bridges in the trust list

<a name="8-acceptance-matrix"></a>

## Acceptance matrix

The [machine-readable matrix](../tools/contracts/acceptance/matrix.json) tracks the twelve shared gates below, [AVM A01–A12](wasm.avm.spec.md#acceptance) and [NEAR N01–N12](wasm.near.spec.md#acceptance)

- Its evidence and status apply only to the scopes recorded there
- A passing parser or arithmetic probe covers only its own subclaim
- Run refusal and mutation tests with isolated synthetic fixtures
- Record seeds, coverage and first differences

| ID | Input or controlled change | Required outcome |
|---|---|---|
| C01 | Fresh template for each SDK | Require exit 3 for the unfilled model, then build, prove and match the completed template |
| C02 | Existing workspace with two possible outputs | Require explicit selection, preserve original files |
| C03 | Binary without ABI, source or projection | Report inventory without inventing parameter names or claiming a typed pass |
| C04 | Correct receipt log, wrong first storage write | Exit 4 at first changed key even when final state agrees |
| C05 | Omit effect evidence vs observe empty effects | 5 for unknown list, 4 for a missing required action in an observed list |
| C06 | Remove positive case, keep rejections | Block a pass on a vacuous registry or missing coverage |
| C07 | Reserve A and B, reverse completion, fail A handler, resolve twice | Match the [reservation trace](#42-starter-specification-for-both-sdks) and preserve accounting and ownership |
| C08 | Truncate scheduler run or kill worker | Exit 5 with explored and omitted cases |
| C09 | Swap model, host, projection or saved mismatch | Detect changed proof input or bundle integrity failure before replay |
| C10 | Dirty rebuild, changed optimization or metadata | Record byte difference and withhold source claim |
| C11 | Identical file supplied to wrong chain adapter | Explicit admission result per host, no target selection by magic alone |
| C12 | Clean offline replay, then trusted oracle removed | Reproduce the first mismatch, then exit 5 without an automatic download or bundled execution |

### Qualifying another host

Qualify each capability independently for the locked host and revision

A proposed profile adds no passing rows to the matrix and stays unavailable until implemented

An explicitly requested unsupported target exits 2 without falling back to another adapter

#### Inventory

Supply the exact upload and executable, an incompatible module and a changed companion file or envelope

- Record each transformation, native code identity and interface binding
- Apply C02 and C10 where source is available
- Always exercise C03 and C11 on binary input

#### Local execution

Run each profile case on the specified isolated host with the final bytes

- Keep native unit tests separate
- Use `compare` with an independently reviewed model
- Change one required value in a complete fixture before sealing the bundle and require exit 4
- Remove a required observation in a separate fixture and require exit 5
- Tampering with a sealed bundle is an integrity failure
- Apply C05, C06, C08, C09 and C12
- For C04 check the first storage write
- If the profile exposes only interface results, leave C04 open and test a changed intermediate response with the same final result
- Limit the resulting claim to the interface

#### Templates and proofs

Apply C01 to each offered SDK template

- Apply C07 to the reservation workflow where supported
- For a synchronous host use a nested commit and rollback case instead of inventing a network callback
- Keep C07 unclaimed there
- Record unsupported capabilities explicitly
- Strict checks still require every obligation in [Results and replay](#7-results-and-replay)

#### Network binding

For profiles that claim network coverage, start with read-only captures

- Replay one code change or two instances sharing code and a conflicting or absent binding
- An address or code ID alone never upgrades a local observation to a deployed claim
- Require the [results and replay evidence](#7-results-and-replay) for each actor
- Keep historical execution separate

#### Integration

Before advertising support, link each implemented case to its fixture and evidence

- Extend the [matrix audit](../tools/contracts/acceptance/audit.py) alongside any new machine-readable rows
- Register an implemented profile under `contract` in [the CI graph](../ci.bzl)
- Recheck both original profiles and old offline bundles
- Document the implemented subset, missing cases and exact runtime revisions

<a name="9-implementation-plan"></a>

## Implementation plan

Use the [evidence matrix](../tools/contracts/acceptance/matrix.json) to track progress against the original NEAR and AVM work packages

| Stage | Deliverable | Gate |
|---|---|---|
| 01 | Propose public interface, schemas, trust boundaries and frozen corpus, then create the driver outside the compiler | C02–03, C11, A01, static NEAR inventory |
| 02 | Sidecar generator, checked reservation and ownership model, obligation registry, replay and mutation controls | C04–09, C12 on deterministic offline fixtures |
| 03 | NEAR source and binary adapters, sandbox, two actors, receipts, FT resolver | C01 for NEAR, N04–08, N10–11 on local fixtures |
| 04 | AVM triple, isolated stand, lifecycle and resource adapter | C01 for AVM, A02–07, A09, A12 on local fixtures |
| 05 | Read-only capture, byte binding, global references, per-fact trust and constrained fork | C10, A10–11, N01–03, N12, with missing proofs marked incomplete |
| 06 | Batch, yield, history, upgrades and completeness controls | A08, N09 and all retained regressions, with independent qualification for each supported capability |
| 07 | Installable bundles, documentation, agent routing, CI and release decision | Run installed artifacts offline and test missing components, negative controls, rollback and old replay |

Stages 03 and 04 can proceed in parallel

- If one team handles both, start with NEAR for an existing deployed binary and AVM for a new local contract
- Ship only capabilities with completed gates
- Keep network attestations, legacy TVM execution and unproved adapters visibly separate
- Choose a SemVer tag after the release readiness review

### Suggested order for new profiles

Start with [CosmWasm](wasm.cosmwasm.spec.md) on LocalOsmosis

- In [CW01 and CW02](wasm.cosmwasm.spec.md#acceptance), vary only the reply to the same child failure and check which attempted writes commit
- Use [CW03](wasm.cosmwasm.spec.md#acceptance) to test code selection after migration
- Repeat with a second chain before sharing any chain-specific assumptions

[Stellar](wasm.soroban.spec.md) adds authorization and expiring storage

- [Internet Computer](wasm.icp.spec.md) and [Vara](wasm.gear.spec.md) can reuse the pending-credit model while testing distinct message schedules
- Keep those native graphs separate
- The remaining profiles can proceed independently once their host fixtures and reviewers are available

### Future proof of a deployed function

First select one pure, total integer function with bounded memory, explicit overflow and no imports

- Bind exact exported index, signature, decoded body, reachable callees, memory, globals and data segments
- Check the decoder and prove totality and equality of results, traps and allowed effects against the independently specified function
- Test that changing a covered instruction invalidates that certificate
- Then add one specified host operation and prove the composition with its preconditions
- Only a separate theorem over each runtime's dispatch, state, resource and asynchronous transition semantics could justify wider implementation equivalence
- Retain the narrower claim until that theorem exists
