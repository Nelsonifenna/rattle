# Substrate Wasm contracts

Proposed WC/1 profile · `pallet-contracts-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Require a runtime that exposes Wasm `pallet-contracts` at the selected block

A Substrate runtime compiled to Wasm says nothing about the format of its user contracts

Exclude `pallet-revive` and ink! v6 targeting RISC-V on PolkaVM

Treat ink! v5 as a legacy Rust toolchain and pin a compatible `cargo-contract`

For an ink! build, retain the final Wasm, JSON metadata and `.contract` bundle

Compare embedded `source.wasm` and its declared hash with the selected artifact

Validate `deploy` and `call`, versioned host imports, constructor and message selectors, payable flags, SCALE types and storage layout

Bind the genesis hash, block, runtime code, metadata, contracts schedule, enabled extensions and determinism settings

Recompute the runtime code hash and resolve each instance and delegated code hash at execution time

## Execution and evidence

Use an isolated `substrate-contracts-node` with its exact runtime for local fixtures

Record unstable host functions enabled by the development node

A chain-specific claim requires the target runtime, including its chain extensions

Record upload, instantiation, salt, input and address separately

Several accounts can share code while owning distinct storage

Distinguish dry runs from included extrinsics

Capture dispatch status, each frame's caller, storage context, transferred value, weight budget and usage, return flags, bytes, traps, events and committed changes

Track reference time, proof size, storage deposit changes and transaction fees separately

A callee can revert while its caller handles the error and commits

If the host omits nested outcomes, mark properties that need them incomplete

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| PC01 | Instantiate the same counter code twice at 0 with distinct salts, then increment one instance by 4 | Require two different addresses, one code hash and counter values 4 and 0, substituting the other instance's storage must fail |
| PC02 | Have a child write then return with `REVERT`, let its caller catch the failure and persist a refusal marker | Require unchanged child storage and the committed caller marker, repeat with the caller propagating the revert and require both changes to disappear, a dry run alone cannot satisfy either commit check |

## Sources

- [Contracts pallet and nested rollback](https://docs.rs/pallet-contracts/latest/pallet_contracts/) and [return flags](https://docs.rs/pallet-contracts-uapi/latest/pallet_contracts_uapi/struct.ReturnFlags.html)
- [ink! v5 metadata](https://use.ink/docs/v5/basics/metadata/) and [v6 target change and maintenance status](https://use.ink/docs/v6/faq/migrating-from-ink-5-to-6/)
- [Local contracts node and default features](https://github.com/paritytech/substrate-contracts-node)
