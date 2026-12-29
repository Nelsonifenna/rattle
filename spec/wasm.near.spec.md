# NEAR Protocol contracts

WC/1 profile in development · `near-wasm-v1` · [Shared requirements](wasm-contracts.spec.md) · [Acceptance](#acceptance)

[Replay requests](../tools/contracts/README.md#replay-interleaved-near-requests) · [Exercise callbacks](../tools/contracts/README.md#exercise-near-callbacks)

Reference revisions · [near-sdk-rs 5.33.0](https://github.com/near/near-sdk-rs/tree/55ca2fe054928ab3befcc9725966db05a6dac6a5) · [cargo-near 0.24.1](https://github.com/near/cargo-near/tree/a2f97edd0bb4fd3df109518ca301521db83a75c2) · [nearcore b93ea84](https://github.com/near/nearcore/tree/b93ea8499e8956462f72a60fa9ecdb68b2ef042a)

Verify network activation separately for each source revision

<a name="61-rebuild-and-inventory"></a>

## Rebuild and inventory

```sh
cargo near check
cargo near build non-reproducible-wasm --locked
cargo near abi
cargo near build reproducible-wasm
```

Follow the [cargo-near build reference](https://github.com/near/cargo-near/blob/a2f97edd0bb4fd3df109518ca301521db83a75c2/README.md)

- Run each applicable step with the selected package and explicit features
- The last command requires a committed build recipe and compatible container environment
- Pin `wasm32-unknown-unknown`, `--cfg near` for relevant SDK versions, rustc, Cargo, SDK and macros, allocator, features, panic, overflow, optimization mode, ABI embedding and postprocessors such as `wasm-opt`
- Record the emitted path and final bytes
- A native unit build and `cargo near check` do not produce deployment evidence

For a reproducible build use the committed revision, `Cargo.lock`, `[package.metadata.near.reproducible_build]`, image digest, named variant, explicit input environment and command

- Flag dirty changes ignored by the builder
- Parse [NEP-330](https://github.com/near/NEPs/blob/master/neps/nep-0330.md) source metadata as an untrusted hint
- Use a reviewed [near-verify-rs](https://github.com/near/near-verify-rs) workflow or equivalent offline builder
- Refuse unreviewed container commands, mounts and environment forwarding
- Recompute final bytes
- Record source correspondence independently of any publisher or explorer badge

Inventory imports, exports and signatures before running the module

- Validate against the [feature-gated host](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/near-vm-runner/src/imports.rs) and [protocol preparation](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/near-vm-runner/src/prepare/prepare_v3.rs)
- Bind memory normalization, metering and limits to the actual VM kind
- Record the deployed raw hash before code preparation or instrumentation
- Treat private helper exports, memory, globals and allocator helpers separately from application methods
- `env` imports alone establish no chain identity

<a name="62-check-the-wrapper-and-storage"></a>

## Check the wrapper and storage

### Host interface

Rust SDK entrypoints commonly export `()→()`

- Input, registers, results, promise construction and storage flow through the host
- A Wasm function type alone does not determine the serializer
- Bind generated ABI, `__contract_abi` when present, external schema and raw exports independently
- Decode compressed ABI in a bounded isolated process
- Never call an unknown export as a discovery shortcut on a live network

### Wrapper checks

Cover the generated wrapper, including caller and deposit checks, decoding inputs and callback results, init or migration guards, default state, body, result serialization, error mapping, persistent writes and effects materialized at drop

- Test caller roles, nonpayable versus payable, accidental reinitialization, and migration-only initialization
- `#[private]` checks predecessor equals current account in this SDK
- Prove the expected operation and dependency binding separately

### Codecs

Pin distinct argument and return codecs

- JSON is the common default
- Borsh is selectable
- Preserve raw bytes, typed decimal wrappers such as `U128`, enum variants, optional values and schema version
- Use the actual storage layout
- `STATE` is a default root key, overrideable in the SDK
- Collections can live under separate prefixes and flush when dropped
- Include deletions, key collisions, serialized sizes and change of storage usage
- Testing only the root record cannot establish a collection invariant

### Execution context

For ordinary internal execution keep current account, immediate predecessor, original signer, optional signer public key and refund recipient distinct

- Record input bytes, attached yoctoNEAR, pre-call amount and locked balance, storage usage, code identity, prepaid gas, time in nanoseconds, height, epoch, randomness and promise data in dependency order
- Avoid crediting the attached deposit twice
- Distinguish `Internal`, `View` and, if enabled, `External` execution
- A successful view is evidence only for that mode
- The [external context](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/runtime/src/external_call.rs#L870-L915) has no signer, predecessor or refund receiver
- The host can substitute current account or reject access
- Attached deposit and prepaid gas are zero
- The contract pays on acceptance
- Require a dedicated adapter capability for that mode

References · [Wrapper generator](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-sdk-macros/src/core_impl/code_generator/impl_item_method_info.rs) · [Callback decoding](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-sdk-macros/src/core_impl/code_generator/attr_sig_info.rs) · [State](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-sdk/src/state.rs) · [VM context](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/near-vm-runner/src/logic/context.rs) · [Serialization](https://docs.near.org/smart-contracts/anatomy/serialization)

<a name="63-reconstruct-the-receipt-graph"></a>

## Reconstruct the receipt graph

### Receipt order

Preserve request, transaction outcome, action receipts, ordered actions per receiver, data dependencies, refund receipts, outcome status, logs, gas burnt, tokens burnt and return value or returned promise

- Use the receipt and data IDs plus input position to associate responses
- A returned promise can forward a result
- A detached promise can still create an effect

### Commit boundary

Model the action receipt as a commit boundary, including the final storage-stake check

- Capture a failure at action index `i` with rollback of application state in that receipt
- Retain protocol charges and required refund processing
- A later receipt failure cannot erase an earlier committed action receipt
- An event log alone cannot prove a committed state change

### Promise results

For `then` distinguish successful bytes, failure, malformed successful bytes and size-exceeded handling

- A typed callback can fail before entering its body
- The pinned generator has a special unbounded `Result<(), PromiseError>` status-only path
- For `and`, verify the number and order of results by dependency index even when response arrival is reversed
- For yield and resume pin the resumption ID and protocol timeout, testing success, timeout and late resolution
- Reject an unsupported feature rather than simulating a normal callback

### Authorization and retries

Independently check authorization, pending operation state, failure compensation and idempotent application recovery

- A callback with insufficient gas may fail before creating any compensation promise
- Keep that debt visible
- Include concurrent requests, one unrelated mutation, an upgrade or global-code switch before callback and an already settled ID

### Balances and fees

Keep application-token amounts, attached deposit, storage stake, gas and fees separate

- Verify deposit refund destination using the actual receipt's balance refund receiver, including configured overrides
- Verify gas refund destination against signer and key rules for this version
- Record the separate receipts and their outcomes
- Never assume a refund to an intermediate contract reached its user

Use [near-sandbox with near-api](https://docs.near.org/smart-contracts/testing/integration-test) to exercise final Wasm

- Bind the binary SHA, genesis configuration, runtime version, accounts, simulated peers and schedule
- Native unit tests and `near-mock` are useful additional lanes
- Label their evidence separately
- If the sandbox cannot expose the required intermediate state, add a pinned runtime observer or restrict the claim
- An instrumented rebuild only covers its own bytes unless independently related to the final target

References · [Receipt processing](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/runtime/src/lib.rs) · [Promise construction](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-sdk/src/promise.rs) · [Callback failures](https://docs.near.org/smart-contracts/security/cross-contract-calls/callback-failures) · [Yield](https://docs.near.org/smart-contracts/anatomy/yield-resume)

<a name="64-bind-code-state-and-history"></a>

## Bind code, state and history

Choose a finalized block hash `B` once

- Pin chain ID, genesis, shard and `EXPERIMENTAL_protocol_config` at `block_id=B`
- Require every snapshot response carrying a block identifier to agree with B
- In a history bind each outcome to its own block hash and actual order within the shard
- Preserve the active protocol version and runtime configuration at every receipt
- The [pinned feature table](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/core/primitives-core/src/version.rs) includes a minimum supported version of 85 and external contract calls at 89
- Where a viewer clamps historical versions to its minimum, it cannot establish exact historical execution
- Use a matching historical runtime or mark the claim incomplete

| Account reference from `view_account` | Required resolution |
|---|---|
| Local `code_hash` | Fetch `view_code` on the executing account and compare the reported hash and decoded bytes |
| `global_contract_hash` | Resolve `view_code` on the executing account and cross-check `view_global_contract_code` with the referenced hash |
| `global_contract_account_id` | Resolve `view_code` on the executing account and cross-check `view_global_contract_code_by_account_id` at `B` |
| No code or uninitialized | Preserve the state and explain the missing executable without relying on a zero local hash alone |

For each receipt, resolve the code again at its execution block and position, even if `global_contract_account_id` stays the same

If the publisher replaces the code between a call and its callback, bind the call to the original bytes and the callback to the bytes active when it runs

Compute `base58(SHA-256(base64decode(code_base64)))`, compare with `hash` and the applicable reference

- Compare the raw bytes with the independent build
- A publisher's own `view_code` need not be the globally published code
- Global code is replicated, account state is separate
- A conflicting shard observation is inconclusive until resolved
- Never substitute whichever answer matches the source
- Save the original Wasm for binary-only checks

Read `view_state` by relevant prefixes

- Where supported, continue `last_key` with `after_key_base64` and the same block, requiring progress, key uniqueness and explicit completion
- Record the queried key space
- Paginated state and `include_proof` cannot be requested together on this API
- A partial response cannot establish absent keys outside the witnessed set
- Validate a claimed state proof independently against the corresponding root and anchor
- Mark the field provider-only if verification is unavailable

For history use `tx_status` with `wait_until=FINAL` where supported or the earlier `EXPERIMENTAL_tx_status`

- Reconcile `transaction_outcome`, `receipts_outcome`, receipt bodies and descendant IDs
- When signer equals receiver the first converted receipt may be omitted
- A nontracking node can omit the list
- Reconstruct only from sufficient authentic data
- End-of-block reads and a single top-level `SuccessValue` cannot establish all intermediate state and refunds

References · [Contract queries](https://docs.near.org/api/rpc/contracts) · [Global contracts](https://docs.near.org/smart-contracts/global-contracts) · [Resolution](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/runtime/src/state_viewer/mod.rs) · [Shard routing](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/chain/client/src/view_client_actor.rs) · [Protocol config](https://docs.near.org/api/rpc/protocol) · [Transaction queries](https://docs.near.org/api/rpc/transactions)

<a name="65-applied-example-for-an-existing-rust-contract"></a>

## Applied example for an existing Rust contract

Test a local fixture built from [the pinned fungible token resolver](https://github.com/near/near-sdk-rs/blob/55ca2fe054928ab3befcc9725966db05a6dac6a5/near-contract-standards/src/fungible_token/core_impl.rs)

- Check `ft_transfer_call → ft_on_transfer → ft_resolve_transfer`
- Derive a property for that version only
- If the receiver reports unused amount `u` for transfer `a` and currently holds `b`, the candidate refund is `r=min(a,u,b)`
- For the SDK's failed, oversized or undecodable result path use `u=a`
- Compare the balance at resolution, sender registration, supply, events and returned used amount separately

With `a=10, u=8, b=3` a registered sender gets 3 back and the resolver returns 7 used

- If the sender is unregistered at resolution, the same 3 are burned, supply drops by 3 and the resolver returns 10 used
- A failed resolver receipt is a third outcome
- Do not apply either success rule to it
- Limit this specification to the named SDK implementation, with no claim about an arbitrary FT or the binary in the inventory experiment

## Acceptance

Apply the [shared gates](wasm-contracts.spec.md#8-acceptance-matrix) as well

The [evidence matrix](../tools/contracts/acceptance/matrix.json) records the current scope and outstanding checks

| ID | Input or controlled change | Required outcome |
|---|---|---|
| N01 | Local, global-by-hash, global-by-ID and no-code accounts | Correct executing bytes and separate receiver state |
| N02 | Global-by-ID changes between receipts or shards disagree | Resolve per receipt or exit 5 without substituting the publisher's local code |
| N03 | Mix state pages from two blocks, truncate prefix or omit receipt | Reject the cross-block join and identify the missing evidence |
| N04 | Nonpayable call with deposit, unauthorized caller, repeated init | Correct wrapper rejection and unchanged application state |
| N05 | JSON U128 boundary, Borsh override, nondefault key, lazy write | Byte-accurate round trip and post-drop projection |
| N06 | Second action in receipt fails vs later remote receipt fails | Distinct rollback boundaries and refund outcomes |
| N07 | `then` failure, malformed success, over-limit result, callback out of gas | Preserve earlier commits and distinguish decoder, host and business failures |
| N08 | Parallel join under both arrival orders, detached and returned promises | Dependency-index order, correct result forwarding and all effects |
| N09 | Yield success, timeout and late resume | One allowed terminal transition under pinned protocol |
| N10 | FT resolver with `a=10, u=8, b=3`, registered and unregistered sender | Refund 3 and report 7 used for a registered sender, otherwise burn 3 and report 10 used |
| N11 | Upgrade between send and callback, storage stake shortfall | Correct version and atomic state handling per receipt |
| N12 | Final success with failed child or absent refund evidence | Inspect every required branch without inferring settlement |
