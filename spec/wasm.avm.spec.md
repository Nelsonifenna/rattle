# Acki Nacki AVM contracts

WC/1 profile in development · `acki-avm-v2` · [Shared requirements](wasm-contracts.spec.md) · [Acceptance](#acceptance)

[Inspect messages](../tools/contracts/README.md#inspect-avm-messages) · [Check payments](../tools/contracts/README.md#check-avm-payments)

Baseline [AVM SDK 0.7.7](https://github.com/gosh-sh/avm-sdk/releases/tag/avm-dev-7df503c0d9af-sdk-da280e8cb8c6), [SDK source da280e8](https://github.com/gosh-sh/avm-sdk/tree/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc), [runtime provenance and change history](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/release-notes.md)

- The distribution keeps the 0.7.5 runtime source identity [`7df503c0d9af53bc5a152e534224969fdb291c5e`](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/release-notes.md#L7-L12)
- The production implementation is private
- Treat the runtime, codec and host observations as explicit trust assumptions
- Qualify the local stand and Shellnet separately
- Mainnet activation and historical compatibility require independent evidence

<a name="51-build-and-admit"></a>

## Build and admit

Use one verified release bundle for the host tools, profile and SDK

- The pinned build uses Rust and Cargo 1.99.1 for the guest, Rust and Cargo 1.98.0 for the native host and Wasmtime 48.0.8
- The `.v1` filename identifies a profile encoding
- Require the internal `wasm_profile_id=2` and its digest
- Core-WASM V2 includes `i64.add128`, `i64.sub128`, `i64.mul_wide_s` and `i64.mul_wide_u`
- Select a parser with this feature or stop with an unsupported-feature diagnostic
- Do not silently lower these instructions

```sh
avm-contract-build build --manifest-path Cargo.toml
avm-contract-build abi --acab target/avm/contract.acab --json
avm-local-stand inspect --state "$STATE" --wasmtime-profile "$PROFILE" --account "$ADDRESS"
avm-local-stand replay --state "$STATE" --wasmtime-profile "$PROFILE"
```

Run the build inside the chosen contract directory

- Inspection and replay require an initialized and populated local stand
- Pin `avm-contract.toml`, workspace `Cargo.lock`, measured `avm-memory.json` or explicit stack, arena and maximum settings, generated bindings, compiler flags including `+wide-arithmetic` and `target/avm-build-provenance.txt`
- A measurement build from `--for-testing` cannot be treated as the final target

Capture `target/avm/contract.wasm`, `contract.acab` and `contract.descriptor` from the same directory and build

- Verify raw BLAKE3 of Wasm and descriptor separately and canonical `AVM_ABI` domain hashing of ACAB with the SDK codec
- Compare the exact triple on independent rebuild
- Record whether each companion artifact has an authenticated link to the deployed instance
- A matching code hash alone cannot bind a supplied descriptor

For the SDK path require exported linear memory, `avm_guest_alloc(i32)→i32`, `avm_guest_free(i32,i32)→()`, `init(i32,i32)→i64` and `process_message(i32,i32)→i64`

- `AccountBatch` also requires `process_batch` and the isolated fallback
- Decode successful packed spans as upper 32-bit pointer and lower 32-bit length
- Validate live allocation, range and overflow, status and output format
- Follow the pinned guest codec for no-output and failure
- Audit all additional exports against the profile
- The only optional admitted import in this baseline is `avm.precompile` with the pinned signature
- Require runtime admission as a separate step, including feature, memory and resource limits

Resolve ACAB methods to `u64` IDs and explicit caller kinds, where declared

- Check actual dispatch and codecs, length, tag and UTF-8 rules, type IDs, trailing bytes, body boundaries and opaque bytes
- A manual dispatcher may implement different checks
- Distinguish VM statuses below 1000 from application codes starting at 1000
- Bind the descriptor's execution mode, state schema and owner-key location
- See [SDK tooling](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/tooling-preview.md), [exports](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/lib.rs) and [packing](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/runtime.rs)

<a name="52-model-the-actual-message"></a>

## Model the actual message

Store network identity, `(dapp_id, account_id)` as two 32-byte values, owner ID, package ID, selected code ID, code hash, version, block and transaction logical time, routing partition, pre-block key, nonce state, balances per ECC ID, rent, message envelope, sender, method, transfer, reserve, callbacks and internal event reads

Represent external deploy, external call, internal message, callback and protocol refund distinctly

### Owner calls

For ordinary external calls require the correct 32-byte key at `owner_key_offset` in the pre-block data, a nonce strictly above the last accepted nonce for that destination and key pair and no `extra`

- Model expiry and network binding
- A zero key disables ordinary owner calls
- Key rotation changes admission from the next block
- Test that unrelated writes preserve the slot
- Separate deploy signer, owner ID, package owner and call authority

### Admission failures

Reject wrong-key admission before charging, executing or consuming the nonce

- A failed external call that reached guest execution commits the applicable charge and consumes the nonce while discarding guest effects
- The stand's nonzero process exit, `state_committed`, VM status and guest-state change are four distinct facts

### Internal calls

For internal calls check the full source address, binding and method-specific authorization

- A derived address alone does not establish a sender's selected code version
- Verify indexed callback intent, handler, `cause_msg_hash`, `cause_address`, caller, status and body against the native message relation and application operation
- Do not infer the remote callee from the cause-address field alone

### Callbacks

Separate attempted output, accepted intent, created message, delivery, handler execution and application settlement

- A callback is terminal in this profile
- A failed handler on a normal active account can still leave returned value credited
- A callback or protocol refund to a frozen account follows the documented burn rule
- Never create an automatic retry to close the graph

References · [Owner key](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/owner-key-and-external-calls.md) · [Status codes](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/statuses-and-errors.md) · [A callback example](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/examples/contract-a-v1/src/lib.rs)

<a name="53-reconstruct-state-and-upgrades"></a>

## Reconstruct state and upgrades

Apply admission, rent and possible freeze before ordinary guest execution where specified

- Keep protocol metadata separate from guest bytes
- `init` requires `FullReplace`
- For active accounts use `required_state_output_mode` and check the host chose it correctly
- In the baseline the previous canonical image, including headers and balances, selects `FullReplace` through 65,536 bytes and `DataPatchList` above it
- For patches check canonical ordering, disjoint ranges, bounds, resulting size, unchanged regions and protected key
- Reconstruct the full postimage before projecting

Record the initial package and address derivation using the SDK's exact byte encodings

- For ordinary accounts this binds UI name, package, owner, salt and canonical init-data hash
- DApp routing remains separate
- An external deploy starts a DApp with matching DApp and account IDs
- An internal deploy uses committed code within the sender's DApp
- System reservations need a dedicated rule
- Pin `publish-version`, default changes, deprecation, explicit upgrade, migration payloads, caller and pending work
- A default change alone cannot be treated as an account upgrade
- Re-check the active version after each transition
- Validate both old and new storage readers and the handling of outstanding callbacks

The network path for new code includes `Uninit`, `Verify`, finalization and initialization before `Active`

- Treat the local single-command deploy as a reduced model
- Track uninitialized, rejected, frozen and no-code accounts without executing missing code
- Preserve the batch request's ordered inputs, combined prestate, per-message results, whole-batch outcome and any isolated fallback
- Do not count effects twice
- Require equality with sequential execution only under an explicit property and named scheduling assumptions

References · [Limits, addresses and rent](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/runtime-limits.md) · [Deploy phases](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/contract-deploy.md)

<a name="54-account-for-resources"></a>

## Account for resources

Preserve sorted unique ECC entries with `u32` ID, `u128` amount and explicit zero entries

- ID 0 is ordinary
- Track transferred SHELL (`extra[2]`), prepaid `fuel_fee_shells`, fixed charges, rent, compute, page charges, refunds, mint and burn separately
- Use the actual scale for each field
- FUEL is a meter
- Bind the active routing view
- Local-free ordinary internal calls require the same DApp and active partition, isolated execution and a message that is itself not a callback
- Requesting a future callback is distinct from delivering one
- The free execution cap still applies

For a paid isolated execution after prerequisites, let `R` be the reserve, `F>0` FUEL per reserve unit, `P` ending pages, `M` the configured page price and `U` metered FUEL

Compute with checked wide arithmetic

```text
budget = min(R × F, message_cap)
required = ceil((U + P × M) / F)
charged = min(R, required)
unused = R − charged
```

Test initial-page admission independently

- Insufficient initial reserve can fail before execution with status 56 and no compute charge
- If the final charge would exceed the reserve on an otherwise successful paid call, the outcome becomes status 56 with no guest effects and the reserve charged
- Preserve existing failures according to the host
- The callback's fixed fee covers computation and ending pages (1 SHELL, 1,000,000 FUEL in this bundle)
- AccountBatch pays for ending pages once per batch
- A failed batch leaves the unused pooled reserve available to the isolated fallback
- Never apply this formula to all message types

For an ordinary successful internal execution under the 0.7.5–0.7.7 stand, unused reserve belongs to the receiver, including the full reserve on local-free success

- On ordinary failure the unused part can return through a requested callback, otherwise it burns
- Keep callback budget and transferred ECC separate
- Test a synthetic paid case `R=8, F=100, U=201, P=2, M=10` with adequate initial cover
- Charge 3 and allocate 5
- Refuse an apparently balanced observation that gives the 5 to the wrong party

Use [detailed settlement rules](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/fuel-and-fees.md) and the pinned release change over the older shorthand in [`docs/concepts.md`](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/concepts.md)

A conflicting runtime observation is a profile discrepancy to investigate

<a name="55-collect-execution-evidence"></a>

## Collect execution evidence

Use the [stand command reference](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/cli-reference.md) with an isolated stand state and recorded DApp IDs, identities, times and balances

- Build, quote, fund, deploy, invoke, inspect the actors and events, then replay the journal from a clean copy
- Capture all JSON receipts, stderr, status, code, resource details and raw guest input and output where exposed
- `check-contract-tests` checks captured guest vectors without maintaining the stand's state
- Keep the stateful stand run mandatory
- Do not infer hidden intermediate writes or exact message queues from two endpoint reads
- If necessary add a trusted observation adapter with its own acceptance tests, or declare those properties incomplete
- The stand's logical times can differ from network times

Use [contract-a-v1, contract-b, contract-a-v2 and contract-batch-patch](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/examples/README.md) for dispatch, callbacks, upgrades and large-state regression

- The patch example is message-isolated
- Supply a separate true `AccountBatch` fixture
- Add a reviewed multi-party escrow after the minimal reservation passes

<a name="56-bind-existing-avm-accounts"></a>

## Bind existing AVM accounts

### Read the account

For the documented Shellnet read path use `GET /v2/account?account_id=<hex>&dapp_id=<hex>` on the Block Manager

- Preserve response and query
- Decode `boc` as base64
- Validate the entire `02000000` AVM layout, bounded little-endian lengths, strict options, ID, ECC ordering, state, code-hash presence, matching init and code hashes under this codec, data presence, BLAKE3 data hash and exact end
- `0` means no code, `1` active, `2` frozen
- A 404 is no AVM observation at this reader
- A well-framed TVM BoC routes separately
- Reject truncated or ambiguous data

### Record the provider’s claim

This format returns a latest finalized observation by the provider

- The response omits the full Wasm, ACAB, descriptor, version history or a self-contained block proof
- Set `anchor=latest-only` unless stronger evidence binds it
- Do not join several latest reads into a common cut
- A matching separately supplied module earns `codeBinding=hash-match` at that observation, with companion bindings still separate

### Collect events

Filter `blockchain.avm_events` by both source IDs, follow pagination and preserve `chain_order`, block, transaction, logical time and sequence

- `avm.account.init` can identify initial package and selected code
- Require upgrade evidence for later selection
- Missing indexed events do not prove non-delivery
- A queued or consumed message alone cannot prove finality

### Verify the block commitment

Where available, verify the AVM block part against the block's commitment (leaf 9 of 16 for this SDK), parse it with the matching configuration and extract the relevant messages and events

- Check the trusted block anchor, attestation and finality separately
- Never promote event inclusion to proof of an unrelated account state
- Missing history limits the result to the captured facts

References · [Network reads](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/network.md) · [Block verification](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/host-libraries.md) · [Limitations](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/known-limitations.md)

<a name="57-legacy-and-mixed-systems"></a>

## Legacy and mixed systems

Route a TVM BoC to `acki-tvm` inventory

- Validate the complete account via the matching TVM codec before making semantic statements
- Distinguish deployment `.tvc`/StateInit, current code and data, ABI and network configuration
- A separate executor must implement Acki-specific instructions, currencies, authorization and message phases
- Reuse the Tolk driver's comparison design only
- A later adapter may use [tvmlabs/tvm-sdk](https://github.com/tvmlabs/tvm-sdk/blob/18ae647620ad75dd0bc1da20e413e8c0c60b682f/tvm_cli/README.md) against frozen inputs

A TVM `RUNWASM` operation carries a nested component with its own arguments, interface and result

- Require the [matching TVM instruction semantics and WIT contract](https://github.com/tvmlabs/tvm-sdk/blob/18ae647620ad75dd0bc1da20e413e8c0c60b682f/tvm_vm/WASM.md)
- Do not admit it as an AVM module
- For a [Shellnet bridge](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/shellnet.md) model both legs, transfer ID or proven correspondence, fees, scales and final credit
- A missing TVM leg leaves the end-to-end property incomplete
- A requested unsupported standalone target exits 2

## Acceptance

Apply the [shared gates](wasm-contracts.spec.md#8-acceptance-matrix) as well

The [evidence matrix](../tools/contracts/acceptance/matrix.json) records the current scope and outstanding checks

| ID | Input or controlled change | Required outcome |
|---|---|---|
| A01 | Official 21 readback vectors plus malformed lengths | Match every label including data hash mismatch and route both native envelopes to TVM inventory |
| A02 | Missing descriptor, ACAB from another build, unsupported import | Preserve partial inventory and block dependent admission or typed checks |
| A03 | Wrong key, replayed nonce, external value, post-admission failure | Distinguish pre-admission refusal from spent nonce and charged failure |
| A04 | Rotate owner key and send before and after the block boundary | Use the pre-block key and preserve it across unrelated writes |
| A05 | Previous images of 65,535, 65,536 and 65,537 bytes | Require full images for the first two and a patch for the third, rejecting overlaps and the wrong mode |
| A06 | Same-DApp split and unsplit, failed remote, failed callback, frozen recipient | Correct payer, meter, reserve destination, value and terminal status |
| A07 | Paid page charges cross reserve boundary | Show preflight vs end-of-call status 56 and correct charge |
| A08 | True batch succeeds or falls back to isolated execution | Account for exactly one committed set of effects |
| A09 | Publish, change default, upgrade with pending operation | Bind actual selected code per step and storage migration |
| A10 | Two latest reads, event-only data, consumed status | No common finalized snapshot or historical pass |
| A11 | TVM, nested component, bridge with only one observed leg | Correct routing and explicit cross-VM gap |
| A12 | Same source under 0.7.4 and 0.7.5 profiles | Isolate state and observations and reject incompatible cached state |
