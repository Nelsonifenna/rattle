# Rust smart contracts with Rattle and AnTT

**Proposed specification WC/1 · Ever Guild · 23 December 2026**<br>
**Targets** · Acki Nacki AVM and NEAR Protocol<br>
**Status** · Design for review. The driver, adapters and proof obligations below are proposed. No release number is reserved.

Write ordinary Rust against the chain SDK. Give each public promise a named property, implement an independent model in Rattle, check its properties in AnTT and compare the final Wasm under the appropriate host with that model. A project can start from source, a binary, a saved snapshot, a historical execution or a read-only account reference.

[Decision](#1-decision) · [Workflows](#2-developer-workflows) · [Project](#3-project-and-lock) · [Semantics](#4-model-and-evidence) · [AVM](#5-acki-nacki-profile) · [NEAR](#6-near-profile) · [Results](#7-results-and-replay) · [Acceptance](#8-acceptance-matrix) · [Delivery](#9-implementation-plan)

## 1. Decision

One driver owns evidence, property declarations, independent comparison, proof accounting and offline replay. Two separately versioned adapters own language bindings, admission, execution, state projection, ordering, fees and finality. They can ship independently. The common type for a native effect is a tagged union. Unknown effects remain in the record and block every claim that needs their meaning.

| Target ID | Unit of execution | Public interface | Authority for local observation |
|---|---|---|---|
| `acki-avm-v2` | Admitted message or explicit batch, including host settlement | ACAB methods and descriptor routed through guest entrypoints | Exact AVM distribution, Wasmtime profile and stateful local stand |
| `near-wasm-v1` | Ordered actions in an action receipt and its dependent receipts | Method exports plus the protocol's `env` interface | Matching nearcore sandbox and runtime configuration |

Target IDs name adapter revisions. Record protocol and tool versions separately. Legacy TVM contracts, TVM `RUNWASM` components and AVM↔TVM bridge edges have explicit routing rules in section 5.7. They are outside the two Wasm execution profiles.

### Existing work and scope

* Start with the [prebuilt Rattle 1.0.0-alpha.2](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.2) compiler and matching sources. Use the [Tolk driver's scope, registry and replay pattern](https://github.com/ever-guild/rattle/blob/3ee6ddf58e7b55464127d04871f5e58752524617/tools/tolk/README.md). Its TON addresses, cells, wire format, Acton runner and closure rules stay in that driver.
* [PR 9 at 4063b25](https://github.com/ever-guild/rattle/blob/4063b25637b99fbd8ea35b1726a9683597e012c3/spec/wasm.spec.md) compiles Rattle to Wasm. Its restricted `credit` theorem assumes a synchronous host. WC/1 can run its oracle as a Linux program with no dependency on that PR. Rust compiler MIR and Rattle MIR have distinct semantics.
* No verified Rust compiler, general decompiler, SDK replacement, wallet connection, published transaction, key custody, universal deployment guarantee or liveness guarantee is part of WC/1. Preserve [Rattle's trust boundary](https://github.com/ever-guild/rattle/blob/3ee6ddf58e7b55464127d04871f5e58752524617/rattle/docs/THREAT_MODEL.md). No third-party guest, build hook, downloaded proof or user-supplied executable may run in the proof-checking process.

In this document **must** defines an acceptance condition. All `rattle-contract` commands are proposed. Commands named after upstream tools describe their respective pinned interfaces.

## 2. Developer workflows

### 2.1 Write a new contract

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

Substitute `acki-avm-v2` for the AVM variant. Generate a native Rust project, SDK wrapper, pure domain module, explicit serializers, scope, model skeleton, proof obligations and positive and negative scenarios. Bind `./saved-run` and `DIGEST` to the directory and digest returned by `check`. Never overwrite handwritten Rust, Rattle or AnTT. Mark missing property bodies `unproved`. A placeholder, tautological generator test or empty registry must prevent a passing check.

The developer should first state who may initiate a change, what is spent, when an obligation becomes final, what survives failure and which earlier states can be migrated. Model errors as observable alternatives. Require a positive witness for each successful branch and one negative control per property. Generate unit tests and integration inputs from the same **input** vectors. Generate expected outputs only from the reviewed specification and its checked model.

For each change, show added and removed entrypoints, caller classes, codecs, state prefixes or schema IDs, effects, gas bounds, dependencies, assumptions, tests and proof coverage. `generate --check` detects drift without writing. `lock --update` emits the before/after diff, invalidates dependent evidence and never approves new semantics. CI uses the checked-in lock with no implicit update.

### 2.2 Check an existing project

```sh
rattle-contract inspect --target acki-avm-v2 --source ./contract
rattle-contract inspect --target near-wasm-v1 --wasm ./contract.wasm
rattle-contract attach --source ./contract --out ./review
rattle-contract build --project ./review
rattle-contract compare --project ./review
rattle-contract check --project ./review
```

`inspect` is static by default. `attach` writes a sidecar outside the target, records its original tree and requires an unambiguous target or an explicit selection. An existing repository need not adopt a new build system. In a workspace require the selected package, features, method set and output path. Never resolve two possible modules by filename order. Permit prebuilt mode with no source execution.

| Available input | First useful result | Blocked conclusion |
|---|---|---|
| Source + reviewed build | Rebuild, extract interface, run exact output and test properties | Deployed identity until a network binding is present |
| Raw Wasm only | Module inventory, host requirements, observed raw behaviour if the host admits it | Rust source, parameter names or typed storage from exports alone |
| Wasm + interface + projection | Check declared transitions on supplied inputs and state | Unobserved entrypoints and arbitrary executions |
| Account only | Identify code or code reference, context, state availability and missing inputs | Behaviour when no executable or usable history is available |
| Trace or archive only | Compare a stated projection of observed facts with a model | Re-execution without a complete executable, prestate and context |

Existing projects require an expectation source independent of the implementation. Record its origin, revision, exact scope and interpretation. Accept a protocol standard, a published promise, a reviewed invariant or a reference implementation with declared trust. Record inferred rules as `candidate` until reviewed. A trace learned from the same implementation cannot certify that implementation. A candidate may drive exploration but cannot satisfy a required checked property.

### 2.3 Bind a deployed instance or history

```sh
rattle-contract capture --target near-wasm-v1 --network mainnet --account "$ACCOUNT" --block final --out ./snapshot
rattle-contract capture --target acki-avm-v2 --network shellnet --account "$DAPP:$ACCOUNT_ID" --out ./snapshot-avm
rattle-contract bind --project ./review --snapshot ./snapshot-avm
rattle-contract compare --project ./review --evidence ./observations
rattle-contract check --project ./review --claim deployed
```

`capture` permits only allowlisted read operations. Freeze network identity including genesis or equivalent network discriminator, adapter, node/API identity, observation time, block or explicit absence of one, relevant shard/partition, every request and response, and the trust source. Separate a network assertion from independently checked inclusion and finality. Never use a later block to fill an earlier missing field. Treat a network reset as a new chain even if its display name survives.

Resolve the active code **at execution** for each actor. Bind the input, code, version, runtime, dependencies and state touched at every upgrade boundary. A snapshot of the end of a block alone cannot establish the state before an arbitrary receipt inside the block. Store transaction and receipt/message order, state deltas or a trustworthy prestate witness. Record the first unrecoverable gap. Label a sandbox execution from imported state `fork`. It cannot retroactively become a historical execution.

## 3. Project and lock

Proposed paths are `tools/contracts/`, `tools/contracts/adapters/{acki,near}/` and `skills/rattle-contract/`. Keep `spec/wasm.spec.md` and the Tolk schemas independently readable. The project root contains `rattle-contract.json`, `rattle-contract.lock.json`, `verification/{scope,obligations,projection}.json`, `verification/model/`, `verification/cases/` and `verification/negative/`. Private outputs live under `.rattle-contract/runs/<id>/`.

The generated NEAR project can start with this manifest.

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

For AVM select `acki-avm-v2`, `avm-local-stand` and per-actor `wasm`, `acab`, `descriptor` or a source build producing them. A raw-only input may omit companion files for inventory. An active check must supply what its adapter and property require. Actors may be `observed`, `local` or `assumed` peers. A mock peer's guarantee is conditional on its recorded interface contract. Do not mix targets in one local execution. A cross-target evidence graph can join separately qualified runs with a reviewed mapping.

**Lock requirements**

1. Use SHA-256 over unmodified file bytes for bundle integrity. Store chain-specific identities with their algorithm, domain, encoding and byte range separately. Include the source tree, submodules, build recipe, lockfiles, dependencies, compilers, flags, features, scripts, generated files, environment allowlist, image digest, postprocessors and final deployed bytes. Record independently rebuilt outputs and first difference. A stripped or normalized binary can be diagnostic only.
2. Pin the host executable, configuration, SDK, target ISA/features, limits, adapter, interface, schema, model, proof graph, checker, scenario corpus, negative controls and projection. Pin seeds, clocks, protocol, phase, accounts, initial balances, storage, identities, external reads, dependency assumptions, delivery policy and all resource bounds. Distinguish absent, unavailable, zero and empty values.
3. Require relative confined paths in a bundle, unique sorted file entries, sizes and digests. Reject duplicate keys, links, traversal, extra executables, unbounded decompression and unknown critical fields. Use UTF-8 JSON with RFC 8785 canonicalization for index digests. Keep raw payloads untouched. Encode unsigned machine values as canonical decimal strings with an explicit range and unit. Structural indices are nonnegative safe JSON integers. Encode bytes as standard padded base64 or fixed lowercase hex specified by field.
4. Enforce independent budgets for input bytes, Wasm sections, decoding depth, memory, wall time, stored evidence, host calls and scheduler exploration. Record the requested and actual limits. A killed worker or exhausted search leaves an incomplete obligation. A witnessed in-protocol out-of-gas outcome can be an expected successful test.

## 4. Model and evidence

### 4.1 Independent oracle

Use a typed, length-limited, versioned data protocol (`wc/step/1`). One request/response per step. No shell dispatch. The following signatures describe the logical interface.

```text
predict(profile, model_state, command, pre_context, dependency_inputs)
    -> allowed { decision, projected_after, ordered_effects, commitments, next_state }
observe(raw_execution, projection) -> actual, completeness, raw_refs
compare(allowed, actual) -> matched | mismatch(pointer, expected, actual) | incomplete(reason)
```

An allowed set must be finite or have a checked membership predicate. Prove progress for valid inputs, explicit refusal for invalid inputs inside the declared domain and an invariant for every permitted successor. For nondeterminism, report which alternative matched and prove that every permitted alternative preserves the invariant. An unrestricted predicate or always-refuse implementation cannot pass the positive witnesses.

Initialize the oracle once from verified or explicitly assumed prestate. Advance from its own prior result. For a known peer, derive its reply from the separate peer model. An observed unmodelled peer's incoming result may be a new input only on the next step, marked conditional. Never pass the same step's observed status, poststate, event, effect list, gas result or expected fields to `predict`. For resource-dependent branches, use a separately checked cost model or state a conditional property with the meter in the trusted base. Never compare a measured cost with itself.

A property declaration starts with an origin, a review status and an unset proof result. Treat all proof hints in a manifest as requests. Accept proof results only from the current checker record. The minimum proof registry links `propertyId → actor/version → methods → predicate → Rattle definition → AnTT theorem(s) → assumptions → case IDs → negative controls → source locations`. Record checked, missing and rejected obligations separately. Verify actual theorem dependencies, domain, preconditions, absence of unapproved axioms, adapter coverage and executable identity. Explicitly mark the serializer and any unproved driver glue trusted. `--unproved` can support comparison only.

For a new project prove at least initialization, preservation under one step, a sequence invariant by induction, rejection of unauthorized requests and a successful non-vacuity case. For inter-contract flows prove preservation through send, pending, result and compensation. Proving eventual delivery additionally requires an explicit fairness model and a separate theorem. WC/1 reports no liveness result by default.

### 4.2 Starter specification for both SDKs

The example tracks **application credits**. Never add native gas, SHELL or deposit refunds to this ledger. Let `free`, `pending[id].amount` and `done` be nonnegative bounded values. `issued = free + Σpending + done` holds per asset. Store a durable consumed-ID set or a proved equivalent. Define `reserve(id, amount, peer)` for a fresh authorized request with `0 < amount ≤ free`. Move the amount to pending and emit exactly one request with a bound peer and operation identity. Commit both or neither under the target's local rules.

An authenticated matching success removes the pending entry and increases `done` once. A definitive business refusal removes it and restores `free` once. A handler that fails to commit leaves the local pending entry intact. A timeout, missing response, ordinary user input or unverified remote failure is insufficient to reimburse. Require an authenticated final result or a reviewed recovery path. For a duplicate business notification, the example policy leaves balances unchanged. Do not assume a duplicated network receipt is a valid protocol schedule.

| Step | Input | Free | Pending | Done | Expected observation |
|---|---|---:|---|---:|---|
| 0 | Initialize | 10 | empty | 0 | No request |
| 1 | Reserve A for 4 | 6 | A=4 | 0 | One request to P |
| 2 | Reserve B for 3 | 3 | A=4, B=3 | 0 | One request to Q |
| 3 | B succeeds | 3 | A=4 | 3 | B consumed |
| 4 | Handler for A fails to commit | 3 | A=4 | 3 | No automatic local repair |
| 5 | Authorized resolution of A with definitive refusal | 7 | empty | 3 | A consumed |
| 6 | Duplicate resolution for A | 7 | empty | 3 | No second credit |

Step 5 is an application operation, not a second automatic callback. Require the recovery evidence to identify the operation, peer, disposition and version. If recovery is absent, terminate at step 4 with a pending obligation. Test `0`, `1`, maximum, over-limit, rounding, changed peer, reused ID, wrong sender, reversed independent results and migration with outstanding A. A control that credits the wrong account while preserving the sum must fail a separate ownership property.

**Implementation contract for the Rust template**

Keep one deterministic domain function of the form `transition(ledger, verified_command) → Result<(next_ledger, effects), refusal>`. Use checked integer operations and explicit units. The SDK layer validates the caller and native context, decodes wire data, constructs the verified command and materializes the returned effects. It owns no second copy of the financial rule. Test that wrappers cannot bypass or silently discard a refusal. Commit an operation identifier before exposing an asynchronous dependency. Never allocate the same identifier twice across an upgrade.

For AVM the wrapper maps an outbound intent and its callback index to the operation, then checks the causal fields and expected peer when processing the result. For NEAR the wrapper records the pending entry, schedules a peer promise and a private self-callback carrying the operation ID, and validates the expected result count and encoding. Both adapters compare the business rule over the same projection. Keep fees, deposits and host rollback in separate target properties.

Write the proof obligations against bounded amounts using a mathematical sum for the invariant. The following obligations relate a ledger L to its successor L′.

* `total(L′) = total(L)` for the fixed-supply example, including pending funds.
* For every peer other than the ticket's bound beneficiary, its completed amount is unchanged. For the bound peer, the increase is exactly the pending amount on successful resolution and zero otherwise.
* Any terminal ticket stays terminal. A rejected or repeated resolution has no application effect. A request accepted once produces one corresponding intent. A refused request produces none.
* For at least one valid fresh request the specification requires acceptance. For every valid fresh request satisfying the complete guard and resource assumptions, the model must accept. This excludes a model that permits every request to fail.

These are mathematical obligations for the proposed AnTT definitions. No theorem is claimed here.

### 4.3 Observations and ordering

* Each record binds run, case, step, actor, target, code ID, raw input, prestate reference, native block/receipt/message IDs, causal parents with edge kind and index, pre-context, phase, runtime status, return bytes, committed state delta, emitted effects, fee ledger, resource evidence, projection hash and raw references. Separate attempted guest effects from committed host effects. Preserve failed attempts and events even when reverted.
* A projection declares required fields, types, units, presence, source and exact comparison rules. Preserve untouched raw bytes beside decoded values. Include a frame condition for keys or accounts that must remain unchanged. Extra writes cannot disappear behind a getter. Mark every unknown required value incomplete. Absence of an effect in a complete list differs from absence of that list.
* Establish causal order from the native protocol and state conflicts. Preserve order inside an ordered list. Never sort transfers by amount or results by wall time. Compare raw IDs inside one run. Across executions use a bijective map by parent, action/output index, actor, role and payload, with an explicit ambiguity check. Hash differences must remain visible. Exact historical replay also requires authentic native identities.
* Explore the recorded schedule first. Generate bounded alternative orders only from protocol-permitted independent edges. Record explored, skipped and truncated schedules. A case may stop at send only if its declared property ends there. A settlement claim requires closure of all relevant value movements and explicit terminal or allowed pending states.
* Compare in manifest case order, causal step order with stable IDs for ties, then declared field order. Report a JSON Pointer, typed expectation, observation, raw byte reference and the shortest known valid prefix. A shrinker must preserve admission, dependencies, balances and reproduced failure. A synthetic counterfactual stays labelled synthetic.

## 5. Acki Nacki profile

Baseline [AVM SDK 0.7.7](https://github.com/gosh-sh/avm-sdk/releases/tag/avm-dev-7df503c0d9af-sdk-da280e8cb8c6), [SDK source da280e8](https://github.com/gosh-sh/avm-sdk/tree/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc), [runtime provenance and change history](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/release-notes.md). The distribution keeps the 0.7.5 runtime source identity `7df503c0d9af53bc5a152e534224969fdb291c5e`. The production implementation is private. Treat the runtime, codec and host observations as explicit trust assumptions. Qualify the local stand and Shellnet separately. Mainnet activation and historical compatibility require independent evidence.

### 5.1 Build and admit

Use one verified release bundle for the host tools, profile and SDK. The pinned build uses Rust/Cargo 1.99.1 for the guest, Rust/Cargo 1.98.0 for the native host and Wasmtime 48.0.8. The `.v1` filename identifies a profile encoding. Require the internal `wasm_profile_id=2` and its digest. Core-WASM V2 includes `i64.add128`, `i64.sub128`, `i64.mul_wide_s` and `i64.mul_wide_u`. Select a parser with this feature or stop with an unsupported-feature diagnostic. Do not silently lower these instructions.

```sh
avm-contract-build build --manifest-path Cargo.toml
avm-contract-build abi --acab target/avm/contract.acab --json
avm-local-stand inspect --state "$STATE" --wasmtime-profile "$PROFILE" --account "$ADDRESS"
avm-local-stand replay --state "$STATE" --wasmtime-profile "$PROFILE"
```

Run the build inside the chosen contract directory. Inspection and replay require an initialized and populated local stand. Pin `avm-contract.toml`, workspace `Cargo.lock`, measured `avm-memory.json` or explicit stack/arena/maximum settings, generated bindings, compiler flags including `+wide-arithmetic` and `target/avm-build-provenance.txt`. A measurement build from `--for-testing` cannot be treated as the final target.

Capture `target/avm/contract.wasm`, `contract.acab` and `contract.descriptor` from the same directory and build. Verify raw BLAKE3 of Wasm and descriptor separately and canonical `AVM_ABI` domain hashing of ACAB with the SDK codec. Compare the exact triple on independent rebuild. Record whether each companion artifact has an authenticated link to the deployed instance. A matching code hash alone cannot bind a supplied descriptor.

For the SDK path require exported linear memory, `avm_guest_alloc(i32)→i32`, `avm_guest_free(i32,i32)→()`, `init(i32,i32)→i64` and `process_message(i32,i32)→i64`. `AccountBatch` also requires `process_batch` and the isolated fallback. Decode successful packed spans as upper 32-bit pointer and lower 32-bit length. Validate live allocation, range and overflow, status and output format. Follow the pinned guest codec for no-output and failure. Audit all additional exports against the profile. The only optional admitted import in this baseline is `avm.precompile` with the pinned signature. Require runtime admission as a separate step, including feature, memory and resource limits.

Resolve ACAB methods to `u64` IDs and explicit caller kinds, where declared. Check actual dispatch and codecs, length, tag and UTF-8 rules, type IDs, trailing bytes, body boundaries and opaque bytes. A manual dispatcher may implement different checks. Distinguish VM statuses below 1000 from application codes starting at 1000. Bind the descriptor's execution mode, state schema and owner-key location. See [SDK tooling](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/tooling-preview.md), [exports](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/lib.rs) and [packing](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/runtime.rs).

### 5.2 Model the actual message

Store network identity, `(dapp_id, account_id)` as two 32-byte values, owner ID, package ID, selected code ID, code hash, version, block and transaction logical time, routing partition, pre-block key, nonce state, balances per ECC ID, rent, message envelope, sender, method, transfer, reserve, callbacks and internal event reads. Represent external deploy, external call, internal message, callback and protocol refund distinctly.

* For ordinary external calls require the correct 32-byte key at `owner_key_offset` in the pre-block data, a nonce strictly above the last accepted nonce for that destination/key and no `extra`. Model expiry and network binding. A zero key disables ordinary owner calls. Key rotation changes admission from the next block. Test that unrelated writes preserve the slot. Separate deploy signer, owner ID, package owner and call authority.
* Reject wrong-key admission before charging, executing or consuming the nonce. A failed external call that reached guest execution commits the applicable charge and consumes the nonce while discarding guest effects. The stand's nonzero process exit, `state_committed`, VM status and guest-state change are four distinct facts.
* For internal calls check the full source address, binding and method-specific authorization. A derived address alone does not establish a sender's selected code version. Verify indexed callback intent, handler, `cause_msg_hash`, `cause_address`, caller, status and body against the native message relation and application operation. Do not infer the remote callee from the cause-address field alone.
* Separate attempted output, accepted intent, created message, delivery, handler execution and application settlement. A callback is terminal in this profile. A failed handler on a normal active account can still leave returned value credited. A callback or protocol refund to a frozen account follows the documented burn rule. Never create an automatic retry to close the graph.

References · [Owner key](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/owner-key-and-external-calls.md) · [Status codes](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/statuses-and-errors.md) · [A callback example](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/examples/contract-a-v1/src/lib.rs)

### 5.3 Reconstruct state and upgrades

Apply admission, rent and possible freeze before ordinary guest execution where specified. Keep protocol metadata separate from guest bytes. `init` requires `FullReplace`. For active accounts use `required_state_output_mode` and check the host chose it correctly. In the baseline the previous canonical image, including headers and balances, selects `FullReplace` through 65,536 bytes and `DataPatchList` above it. For patches check canonical ordering, disjoint ranges, bounds, resulting size, unchanged regions and protected key. Reconstruct the full postimage before projecting.

Record the initial package and address derivation using the SDK's exact byte encodings. For ordinary accounts this binds UI name, package, owner, salt and canonical init-data hash. DApp routing remains separate. An external deploy starts a DApp with matching DApp and account IDs. An internal deploy uses committed code within the sender's DApp. System reservations need a dedicated rule. Pin `publish-version`, default changes, deprecation, explicit upgrade, migration payloads, caller and pending work. A default change alone cannot be treated as an account upgrade. Re-check the active version after each transition. Validate both old and new storage readers and the handling of outstanding callbacks.

The network path for new code includes `Uninit`, `Verify`, finalization and initialization before `Active`. Treat the local single-command deploy as a reduced model. Track uninitialized, rejected, frozen and no-code accounts without executing missing code. Preserve the batch request's ordered inputs, combined prestate, per-message results, whole-batch outcome and any isolated fallback. Do not count effects twice. Require equality with sequential execution only under an explicit property and named scheduling assumptions.

References · [Limits, addresses and rent](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/runtime-limits.md) · [Deploy phases](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/contract-deploy.md)

### 5.4 Account for resources

Preserve sorted unique ECC entries with `u32` ID, `u128` amount and explicit zero entries. ID 0 is ordinary. Track transferred SHELL (`extra[2]`), prepaid `fuel_fee_shells`, fixed charges, rent, compute, page charges, refunds, mint and burn separately. Use the actual scale for each field. FUEL is a meter. Bind the active routing view. Local-free ordinary internal calls require the same DApp and active partition, isolated execution and a message that is itself not a callback. Requesting a future callback is distinct from delivering one. The free execution cap still applies.

For a paid isolated execution after prerequisites, let `R` be the reserve, `F>0` FUEL per reserve unit, `P` ending pages, `M` the configured page price and `U` metered FUEL. Compute with checked wide arithmetic.

```text
budget = min(R × F, message_cap)
required = ceil((U + P × M) / F)
charged = min(R, required)
unused = R − charged
```

Test initial-page admission independently. Insufficient initial reserve can fail before execution with status 56 and no compute charge. If the final charge would exceed the reserve on an otherwise successful paid call, the outcome becomes status 56 with no guest effects and the reserve charged. Preserve existing failures according to the host. The callback's fixed fee covers computation and ending pages (1 SHELL, 1,000,000 FUEL in this bundle). AccountBatch pays for ending pages once per batch. A failed batch leaves the unused pooled reserve available to the isolated fallback. Never apply this formula to all message types.

For an ordinary successful internal execution under the 0.7.5–0.7.7 stand, unused reserve belongs to the receiver, including the full reserve on local-free success. On ordinary failure the unused part can return through a requested callback, otherwise it burns. Keep callback budget and transferred ECC separate. Test a synthetic paid case `R=8, F=100, U=201, P=2, M=10` with adequate initial cover. Charge 3 and allocate 5. Refuse an apparently balanced observation that gives the 5 to the wrong party. These are fixture values.

Use [detailed settlement rules](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/fuel-and-fees.md) and the pinned release change over the older shorthand in `docs/concepts.md`. A conflicting runtime observation is a profile discrepancy to investigate.

### 5.5 Collect execution evidence

Use the [stand command reference](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/cli-reference.md) with an isolated stand state and recorded DApp IDs, identities, times and balances. Build, quote, fund, deploy, invoke, inspect the actors and events, then replay the journal from a clean copy. Capture all JSON receipts, stderr, status, code, resource details and raw guest input/output where exposed. `check-contract-tests` checks captured guest vectors without maintaining the stand's state. It cannot replace this stateful pass. Do not infer hidden intermediate writes or exact message queues from two endpoint reads. If necessary add a trusted observation adapter with its own acceptance tests, or declare those properties incomplete. The stand's logical times can differ from network times.

Use [contract-a-v1, contract-b, contract-a-v2 and contract-batch-patch](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/examples/README.md) for dispatch, callbacks, upgrades and large-state regression. The patch example is message-isolated. Supply a separate true `AccountBatch` fixture. Add a reviewed multi-party escrow after the minimal reservation passes.

### 5.6 Bind existing AVM accounts

1. For the documented Shellnet read path use `GET /v2/account?account_id=<hex>&dapp_id=<hex>` on the Block Manager. Preserve response and query. Decode `boc` as base64. Validate the entire `02000000` AVM layout, bounded little-endian lengths, strict options, ID, ECC ordering, state, code-hash presence, matching init/code hash under this codec, data presence, BLAKE3 data hash and exact end. `0` means no code, `1` active, `2` frozen. A 404 is no AVM observation at this reader. A well-framed TVM BoC routes separately. Reject truncated or ambiguous data.
2. This format returns a latest finalized observation by the provider. It does not carry the full Wasm, ACAB, descriptor, version history or a self-contained block proof. Set `anchor=latest-only` unless stronger evidence binds it. Do not join several latest reads into a common cut. A matching separately supplied module earns `codeBinding=hash-match` at that observation, with companion bindings still separate.
3. Filter `blockchain.avm_events` by both source IDs, follow pagination and preserve `chain_order`, block, transaction, logical time and sequence. `avm.account.init` can identify initial package and selected code. Require upgrade evidence for later selection. Missing indexed events do not prove non-delivery. A queued or consumed message alone cannot prove finality.
4. Where available, verify the AVM block part against the block's commitment (leaf 9 of 16 for this SDK), parse it with the matching configuration and extract the relevant messages and events. Check the trusted block anchor, attestation and finality separately. Never promote event inclusion to proof of an unrelated account state. Missing history limits the result to the captured facts.

References · [Network reads](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/network.md) · [Block verification](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/host-libraries.md) · [Limitations](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/known-limitations.md)

### 5.7 Legacy and mixed systems

Route a TVM BoC to `acki-tvm` inventory. Validate the complete account via the matching TVM codec before making semantic statements. Distinguish deployment `.tvc`/StateInit, current code and data, ABI and network configuration. A separate executor must implement Acki-specific instructions, currencies, authorization and message phases. Reuse the Tolk driver's comparison design only. A later adapter may use [tvmlabs/tvm-sdk](https://github.com/tvmlabs/tvm-sdk/blob/18ae647620ad75dd0bc1da20e413e8c0c60b682f/tvm_cli/README.md) against frozen inputs.

A TVM `RUNWASM` operation carries a nested component with its own arguments, interface and result. Require the [matching TVM instruction semantics and WIT contract](https://github.com/tvmlabs/tvm-sdk/blob/18ae647620ad75dd0bc1da20e413e8c0c60b682f/tvm_vm/WASM.md). Do not admit it as an AVM module. For a [Shellnet bridge](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/shellnet.md) model both legs, transfer ID or proven correspondence, fees, scales and final credit. A missing TVM leg leaves the end-to-end property incomplete. A requested unsupported standalone target exits 2.

## 6. NEAR profile

Reference revisions · [near-sdk-rs 5.33.0](https://github.com/near/near-sdk-rs/tree/55ca2fe054928ab3befcc9725966db05a6dac6a5) · [cargo-near 0.24.1](https://github.com/near/cargo-near/tree/a2f97edd0bb4fd3df109518ca301521db83a75c2) · [nearcore b93ea84](https://github.com/near/nearcore/tree/b93ea8499e8956462f72a60fa9ecdb68b2ef042a). These are source baselines. Do not equate any source revision with activation on a network.

### 6.1 Rebuild and inventory

```sh
cargo near check
cargo near build non-reproducible-wasm --locked
cargo near abi
cargo near build reproducible-wasm
```

Follow the [cargo-near build reference](https://github.com/near/cargo-near/blob/a2f97edd0bb4fd3df109518ca301521db83a75c2/README.md). Run each applicable step with the selected package and explicit features. The last command requires a committed build recipe and compatible container environment. Pin `wasm32-unknown-unknown`, `--cfg near` for relevant SDK versions, rustc, Cargo, SDK/macros, allocator, features, panic, overflow, optimization mode, ABI embedding and postprocessors such as `wasm-opt`. Record the emitted path and final bytes. A native unit build and `cargo near check` do not produce deployment evidence.

For a reproducible build use the committed revision, `Cargo.lock`, `[package.metadata.near.reproducible_build]`, image digest, named variant, explicit input environment and command. Flag dirty changes ignored by the builder. Parse [NEP-330](https://github.com/near/NEPs/blob/master/neps/nep-0330.md) source metadata as an untrusted hint. Use a reviewed [near-verify-rs](https://github.com/near/near-verify-rs) workflow or equivalent offline builder. Refuse unreviewed container commands, mounts and environment forwarding. Recompute final bytes. Record source correspondence independently of any publisher or explorer badge.

Inventory imports, exports and signatures before running the module. Validate against the [feature-gated host](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/near-vm-runner/src/imports.rs) and [protocol preparation](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/near-vm-runner/src/prepare/prepare_v3.rs). Bind memory normalization, metering and limits to the actual VM kind. Record the deployed raw hash before code preparation or instrumentation. Treat private helper exports, memory, globals and allocator helpers separately from application methods. `env` imports alone establish no chain identity.

### 6.2 Check the wrapper and storage

* Rust SDK entrypoints commonly export `()→()`. Input, registers, results, promise construction and storage flow through the host. A Wasm function type alone does not determine the serializer. Bind generated ABI, `__contract_abi` when present, external schema and raw exports independently. Decode compressed ABI in a bounded isolated process. Never call an unknown export as a discovery shortcut on a live network.
* Cover the generated wrapper, including caller and deposit checks, decoding inputs and callback results, init or migration guards, default state, body, result serialization, error mapping, persistent writes and effects materialized at drop. Test caller roles, nonpayable versus payable, accidental reinitialization, and migration-only initialization. `#[private]` checks predecessor equals current account in this SDK. Prove the expected operation and dependency binding separately.
* Pin distinct argument and return codecs. JSON is the common default. Borsh is selectable. Preserve raw bytes, typed decimal wrappers such as `U128`, enum variants, optional values and schema version. Use the actual storage layout. `STATE` is a default root key, overrideable in the SDK. Collections can live under separate prefixes and flush when dropped. Include deletions, key collisions, serialized sizes and change of storage usage. Testing only the root record cannot establish a collection invariant.
* For ordinary internal execution keep current account, immediate predecessor, original signer, optional signer public key and refund recipient distinct. Record input bytes, attached yoctoNEAR, pre-call amount and locked balance, storage usage, code identity, prepaid gas, time in nanoseconds, height, epoch, randomness and promise data in dependency order. Avoid crediting the attached deposit twice. Distinguish `Internal`, `View` and, if enabled, `External` execution. A successful view is evidence only for that mode. The [external context](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/runtime/src/external_call.rs#L870-L915) has no signer, predecessor or refund receiver. The host can substitute current account or reject access. Attached deposit and prepaid gas are zero. The contract pays on acceptance. Require a dedicated adapter capability for that mode.

References · [Wrapper generator](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-sdk-macros/src/core_impl/code_generator/impl_item_method_info.rs) · [Callback decoding](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-sdk-macros/src/core_impl/code_generator/attr_sig_info.rs) · [State](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-sdk/src/state.rs) · [VM context](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/near-vm-runner/src/logic/context.rs) · [Serialization](https://docs.near.org/smart-contracts/anatomy/serialization)

### 6.3 Reconstruct the receipt graph

1. Preserve request, transaction outcome, action receipts, ordered actions per receiver, data dependencies, refund receipts, outcome status, logs, gas burnt, tokens burnt and return value or returned promise. Use the receipt and data IDs plus input position to associate responses. A returned promise can forward a result. A detached promise can still create an effect.
2. Model the action receipt as a commit boundary, including the final storage-stake check. Capture a failure at action index `i` with rollback of application state in that receipt. Retain protocol charges and required refund processing. A later receipt failure cannot erase an earlier committed action receipt. An event log alone cannot prove a committed state change.
3. For `then` distinguish successful bytes, failure, malformed successful bytes and size-exceeded handling. A typed callback can fail before entering its body. The pinned generator has a special unbounded `Result<(), PromiseError>` status-only path. For `and`, verify the number and order of results by dependency index even when response arrival is reversed. For yield/resume pin the resumption ID and protocol timeout, testing success, timeout and late resolution. Reject an unsupported feature rather than simulating a normal callback.
4. Independently check authorization, pending operation state, failure compensation and idempotent application recovery. A callback with insufficient gas may fail before creating any compensation promise. Keep that debt visible. Include concurrent requests, one unrelated mutation, an upgrade or global-code switch before callback and an already settled ID.
5. Keep application-token amounts, attached deposit, storage stake, gas and fees separate. Verify deposit refund destination using the actual receipt's balance refund receiver, including configured overrides. Verify gas refund destination against signer and key rules for this version. Record the separate receipts and their outcomes. Never assume a refund to an intermediate contract reached its user.

Use [near-sandbox with near-api](https://docs.near.org/smart-contracts/testing/integration-test) to exercise final Wasm. Bind the binary SHA, genesis configuration, runtime version, accounts, simulated peers and schedule. Native unit tests and `near-mock` are useful additional lanes. Label their evidence separately. If the sandbox cannot expose the required intermediate state, add a pinned runtime observer or restrict the claim. An instrumented rebuild only covers its own bytes unless independently related to the final target.

References · [Receipt processing](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/runtime/src/lib.rs) · [Promise construction](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-sdk/src/promise.rs) · [Callback failures](https://docs.near.org/smart-contracts/security/cross-contract-calls/callback-failures) · [Yield](https://docs.near.org/smart-contracts/anatomy/yield-resume)

### 6.4 Bind code, state and history

Choose a finalized block hash `B` once. Pin chain ID, genesis, shard and `EXPERIMENTAL_protocol_config` at `block_id=B`. Require every snapshot response carrying a block identifier to agree with B. In a history bind each outcome to its own block hash and actual order within the shard. Preserve the active protocol version and runtime configuration at every receipt. The [pinned feature table](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/core/primitives-core/src/version.rs) includes a minimum supported version of 85 and external contract calls at 89. Where a viewer clamps historical versions to its minimum, it cannot establish exact historical execution. Use a matching historical runtime or mark the claim incomplete.

| Account reference from `view_account` | Required resolution |
|---|---|
| Local `code_hash` | Fetch `view_code` on the executing account and compare the reported hash and decoded bytes |
| `global_contract_hash` | Resolve `view_code` on the executing account and cross-check `view_global_contract_code` with the referenced hash |
| `global_contract_account_id` | Resolve `view_code` on the executing account and cross-check `view_global_contract_code_by_account_id` at B. Re-resolve at each execution including callbacks, even when the reference is unchanged |
| No code or uninitialized | Preserve the state and explain the missing executable. Never infer this solely from zero local hash |

Compute `base58(SHA-256(base64decode(code_base64)))`, compare with `hash` and the applicable reference. Compare the raw bytes with the independent build. A publisher's own `view_code` need not be the globally published code. Global code is replicated, account state is separate. A conflicting shard observation is inconclusive until resolved. Never substitute whichever answer matches the source. Save the original Wasm for binary-only checks.

Read `view_state` by relevant prefixes. Where supported, continue `last_key` with `after_key_base64` and the same block, requiring progress, key uniqueness and explicit completion. Record the queried key space. Paginated state and `include_proof` cannot be requested together on this API. A partial response cannot establish absent keys outside the witnessed set. Validate a claimed state proof independently against the corresponding root and anchor. Otherwise mark that field provider-only.

For history use `tx_status` with `wait_until=FINAL` where supported or the earlier `EXPERIMENTAL_tx_status`. Reconcile `transaction_outcome`, `receipts_outcome`, receipt bodies and descendant IDs. When signer equals receiver the first converted receipt may be omitted. A nontracking node can omit the list. Reconstruct only from sufficient authentic data. End-of-block reads and a single top-level `SuccessValue` cannot establish all intermediate state and refunds.

References · [Contract queries](https://docs.near.org/api/rpc/contracts) · [Global contracts](https://docs.near.org/smart-contracts/global-contracts) · [Resolution](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/runtime/src/state_viewer/mod.rs) · [Shard routing](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/chain/client/src/view_client_actor.rs) · [Protocol config](https://docs.near.org/api/rpc/protocol) · [Transaction queries](https://docs.near.org/api/rpc/transactions)

### 6.5 Applied example for an existing Rust contract

Test a local fixture built from [the pinned fungible token resolver](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-contract-standards/src/fungible_token/core_impl.rs). Check `ft_transfer_call → ft_on_transfer → ft_resolve_transfer`. Derive a property for that version only. If the receiver reports unused amount `u` for transfer `a` and currently holds `b`, the candidate refund is `r=min(a,u,b)`. For the SDK's failed, oversized or undecodable result path use `u=a`. Compare the balance **at resolution**, sender registration, supply, events and returned used amount separately.

With `a=10, u=8, b=3` a registered sender gets 3 back and the resolver returns 7 used. If the sender is unregistered at resolution, the same 3 are burned, supply drops by 3 and the resolver returns 10 used. A failed resolver receipt is a third outcome. Do not apply either success rule to it. This is a specification derived from the named SDK implementation, not a result about an arbitrary FT or the binary in the inventory experiment.

## 7. Results and replay

Return a JSON record and short human report per actor, property and code version. Include schedules, assumptions, unsupported features, uncovered methods, omitted fields and completed/required counts. Preserve discrepancies alongside gaps. No single score.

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

Attach a trust map to each network fact (`provider`, `checked-inclusion` or `verified-anchor` plus the method and trust root). Inclusion and finality have independent checks. `deployed` means the exact executable selected at an authenticated anchor was tested under the declared local host assumptions. It makes no claim that the test cases ran on-chain. `historical` additionally requires the original ordered inputs, actual contexts, relevant code and causally complete state and outcome evidence. A local host unable to reproduce the relevant network semantics cannot establish historical execution.

Strict `check` requires `proved` for every mandatory model property, `matched`, `complete`, all required controls, a valid tool/lock binding, approved assumptions and no gaps in the declared projection. A source claim additionally needs `exact-bytes`. A typed claim needs a bound interface or an expressly conditional local assumption. For `fork` require a consistent pinned snapshot with stated trust. For `deployed` and `historical` require a verified anchor, executable binding and verified relevant network facts. For hash-only binding independently acquire the actual module, recompute its native digest and bind relevant metadata. A missing ABI can still permit a reviewed raw-byte property.

`inspect`, `build`, `capture` and `compare` may complete without a theorem. Report the operation that finished. Never print `pass` for comparison alone. Record each missing proof, changed source, partial inventory, missing witness, tool error, unsupported feature and counterexample with a diagnostic code. A rebuild discrepancy is an identity result and carries no financial severity.

| Exit | Meaning |
|---:|---|
| 0 | Requested operation finished. Only strict `check` can return a scoped pass |
| 1 | Target build or test harness assertion failed unexpectedly |
| 2 | Invalid configuration, ambiguous target, unsupported selected profile or interface drift |
| 3 | Missing, stale or rejected required proof |
| 4 | Complete and trustworthy observations contradict a declared expectation |
| 5 | Inconclusive evidence, invalid bundle, worker failure, resource interruption or missing anchor |

Validate integrity first. Preserve all independent diagnostics. Primary exit precedence is invalid bundle, invalid configuration, build failure, required proof failure, comparable contradiction, remaining incompleteness. `compare` requires no proofs. Exit 4 requires complete evidence for the disputed prefix. Mark unrelated missing cases as partial coverage. A required missing poststate is 5. A complete effect array missing a promised effect is 4. A guest rejection expected by a case is a normal observed result.

### 7.1 Offline evidence

The run index must bind `report.json`, `scope.json`, proof inputs and outputs, tool manifests, canonical projection, ordered case list, negative controls, raw observations and normalized graph. Include `expected` and `actual` separately. `index.json` lists all bundle payloads except itself. Publish its digest outside the bundle. Without an independent trust channel a local digest detects corruption only. Exclude credentials, auth headers, private keys, wallet state and unnecessary personal data.

* `replay` validates the index and referenced files, reconstructs the projection and re-runs the trusted local oracle pinned by digest. Never fetch, rebuild, invoke a bundled executable or trust the saved verdict. Preserve proof status and first mismatch. A missing local tool gives `REPLAY_TOOL_MISSING` and exit 5.
* `reexecute` starts a fresh, isolated target host from pinned input and compares a newly produced execution. Keep both runs. Distinguish partial rerun, oracle replay and exact historical execution.
* Separate network acquisition, untrusted builds, contract execution and trusted checking into workers. Use read-only inputs, an ephemeral work area, reviewed tool images, resource limits and a network-disabled execution phase. No credentials or host sockets. Keep untrusted code out of Rattle. Transfer only bounded data through a checked parser and review any imported oracle. Name the host, selected toolchain, SDK, projection, collector, assumptions, checker and any unchecked code bridges in the trust list.

## 8. Acceptance matrix

All rows are future integration requirements. A passing parser or arithmetic probe covers only its own subclaim. Run refusal and mutation tests with isolated synthetic fixtures. Record seeds, coverage and first differences.

| ID | Input or controlled change | Required outcome |
|---|---|---|
| C01 | Fresh template for each SDK | Unfilled model blocks check with 3. Completed template builds, proves and matches |
| C02 | Existing workspace with two possible outputs | Require explicit selection, preserve original files |
| C03 | Binary without ABI, source or projection | Inventory available. No invented parameter names or typed pass |
| C04 | Correct receipt log, wrong first storage write | Exit 4 at first changed key even when final state agrees |
| C05 | Omit effect evidence vs observe empty effects | 5 for unknown list, 4 for a missing required action in an observed list |
| C06 | Remove positive case, keep rejections | No pass. Detect vacuous registry or missing coverage |
| C07 | Reserve A/B, reverse completion, fail A handler, resolve twice | Table in 4.2, accounting and ownership preserved |
| C08 | Truncate scheduler run or kill worker | Exit 5 with explored and omitted cases |
| C09 | Swap model, host, projection or saved mismatch | Detect changed proof input or bundle integrity failure before replay |
| C10 | Dirty rebuild, changed optimization or metadata | Record byte difference and withhold source claim |
| C11 | Identical file supplied to wrong chain adapter | Explicit admission result per host, no target selection by magic alone |
| C12 | Clean offline replay, then trusted oracle removed | Same first mismatch, then 5. No automatic download or bundled execution |
| A01 | Official 21 readback vectors plus malformed lengths | Exact labels including data hash mismatch. Two native envelopes route to TVM inventory |
| A02 | Missing descriptor, ACAB from another build, unsupported import | Preserve partial inventory. Block dependent admission or typed checks |
| A03 | Wrong key, replayed nonce, external value, post-admission failure | Distinguish pre-admission refusal from spent nonce and charged failure |
| A04 | Rotate owner key and send before/after block boundary | Correct pre-block key. Preserve key across unrelated writes |
| A05 | Previous image sizes 65,535 / 65,536 / 65,537 | Full / full / patch. Refuse overlapping patches and wrong mode |
| A06 | Same-DApp split and unsplit, failed remote, failed callback, frozen recipient | Correct payer, meter, reserve destination, value and terminal status |
| A07 | Paid page charges cross reserve boundary | Show preflight vs end-of-call status 56 and correct charge |
| A08 | True batch succeeds or falls back to isolated execution | Account for exactly one committed set of effects |
| A09 | Publish, change default, upgrade with pending operation | Bind actual selected code per step and storage migration |
| A10 | Two latest reads, event-only data, consumed status | No common finalized snapshot or historical pass |
| A11 | TVM, nested component, bridge with only one observed leg | Correct routing and explicit cross-VM gap |
| A12 | Same source under 0.7.4 and 0.7.5 profiles | Separate state and observations. No reuse of incompatible cached state |
| N01 | Local, global-by-hash, global-by-ID and no-code accounts | Correct executing bytes and separate receiver state |
| N02 | Global-by-ID changes between receipts or shards disagree | Per-receipt resolution or 5. No substitution by publisher's local code |
| N03 | Mix state pages from two blocks, truncate prefix or omit receipt | Reject cross-block join. Report exact missing evidence |
| N04 | Nonpayable call with deposit, unauthorized caller, repeated init | Correct wrapper rejection and unchanged application state |
| N05 | JSON U128 boundary, Borsh override, nondefault key, lazy write | Byte-accurate round trip and post-drop projection |
| N06 | Second action in receipt fails vs later remote receipt fails | Distinct rollback boundaries and refund outcomes |
| N07 | `then` failure, malformed success, over-limit result, callback out of gas | Preserve earlier commits and distinguish decoder, host and business failures |
| N08 | Parallel join under both arrival orders, detached and returned promises | Dependency-index order, correct result forwarding and all effects |
| N09 | Yield success, timeout and late resume | One allowed terminal transition under pinned protocol |
| N10 | FT resolver with 10/8/3, registered and unregistered sender | Refund 3 or burn 3 respectively. Used amounts 7 and 10 |
| N11 | Upgrade between send and callback, storage stake shortfall | Correct version and atomic state handling per receipt |
| N12 | Final success with failed child or absent refund evidence | Inspect every required branch. Do not infer settlement |

## 9. Implementation plan

| PR | Deliverable | Gate |
|---|---|---|
| 01 | Propose public interface, schemas, trust boundaries and frozen corpus. Create driver outside compiler | C02–03, C11, A01, static NEAR inventory |
| 02 | Sidecar generator, checked reservation and ownership model, obligation registry, replay and mutation controls | C04–09, C12 on deterministic offline fixtures |
| 03 | NEAR source and binary adapters, sandbox, two actors, receipts, FT resolver | C01 for NEAR, N04–08, N10–11 on local fixtures |
| 04 | AVM triple, isolated stand, lifecycle and resource adapter | C01 for AVM, A02–07, A09, A12 on local fixtures |
| 05 | Read-only capture, byte binding, global references, per-fact trust and constrained fork | C10, A10–11, N01–03, N12. Missing proofs stay incomplete |
| 06 | Batch, yield, history, upgrades and completeness controls | A08, N09 and all retained regressions. Independently qualify supported capabilities |
| 07 | Installable bundles, documentation, agent routing, CI and release decision | Run installed artifacts offline. Test missing components, negative controls, rollback and old replay |

PR 03 and PR 04 can proceed in parallel. For one team start with NEAR for an existing deployed binary and AVM for a new local contract. Ship only capabilities with completed gates. Keep network attestations, legacy TVM execution and unproved adapters visibly separate. Choose a SemVer tag after release readiness review.

### Future proof of a deployed function

First select one pure, total integer function with bounded memory, explicit overflow and no imports. Bind exact exported index, signature, decoded body, reachable callees, memory, globals and data segments. Check the decoder and prove totality and equality of results, traps and allowed effects against the independently specified function. Test that changing a covered instruction invalidates that certificate. Then add one specified host operation and prove the composition with its preconditions. Only a separate theorem over each runtime's dispatch, state, resource and asynchronous transition semantics could justify wider implementation equivalence. Retain the narrower claim until that theorem exists.
