# CosmWasm contracts

Proposed WC/1 profile · `cosmwasm-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Start with two Rust contracts on [LocalOsmosis](https://docs.osmosis.zone/build/developer-environment/localtesting/)

Qualify each chain separately

Osmosis, Injective, Juno, Archway and Neutron share the CosmWasm interface but can differ in upload permissions, host capabilities, module bindings and gas accounting

Pin the chain ID, genesis, application binary, Cosmos SDK, actual `x/wasm` fork, `wasmvm`, feature set and consensus parameters at the selected height

A generic `wasmd` node covers its own configuration only

Retain the optimizer image and platform, optimized Wasm, optional compressed upload and JSON schemas

Check the interface marker, imports, required capabilities and exports against the selected host

Record store, instantiate and execute outcomes separately

For each executing address resolve the active code ID through contract metadata and migration history

Fetch the code and compare the SHA-256 of uncompressed Wasm with `data_hash`

Retain the admin, instantiate permissions and instance storage separately

Two instances may share code

## Execution and evidence

Use an isolated chain application with the actual Wasm VM

A Rust `cw-multi-test` run alone covers native wrappers

Pin block context, transaction and message indices, immediate sender, attached coins, raw JSON payload, queried state and native module responses

Compare ordered storage edits, bank deltas by denomination, attributes, events, return data and gas

Track transaction fees and account sequences separately from contract writes

Follow each `SubMsg` through nested dispatch and any `reply` before advancing to the next sibling

Bind the parent path, message index, ID, reply policy, gas limit and version-dependent payload

A failed child loses its writes

An error handled by the parent can still commit the parent's changes

An unhandled failure aborts the transaction's message effects

An IBC packet requires separate evidence for acknowledgement or timeout

Leave cross-chain settlement open in this first profile

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| CW01 | From empty storage, parent writes A, child writes B then fails, `reply_on_error` writes C and succeeds | A and C commit, B is absent · One reply carries the child ID and error |
| CW02 | Repeat CW01 from empty storage with a failing reply | A, B and C are absent · Preserve the attempted call tree and transaction charges |
| CW03 | Migrate one of two instances sharing code | Resolve new bytes only for the migrated instance · Missing execution-time mapping leaves the binding incomplete |

## Sources

- [Osmosis development](https://docs.osmosis.zone/build/cosmwasm/) and [upload policy](https://docs.osmosis.zone/build/cosmwasm/submit-wasm-proposal/)
- [Injective](https://docs.injective.network/developers-cosmwasm), [Juno](https://docs.junonetwork.io/developer-guides/cosmwasm-contracts/deploy-a-contract), [Archway](https://docs.archway.io/developers/getting-started/compile-contract) and [Neutron app](https://github.com/neutron-org/neutron/blob/main/app/app.go)
- [Code queries](https://github.com/CosmWasm/wasmd/blob/main/proto/cosmwasm/wasm/v1/query.proto), [checksum](https://github.com/CosmWasm/wasmvm/blob/main/lib.go) and [dispatch and reply](https://github.com/CosmWasm/wasmd/blob/main/x/wasm/keeper/msg_dispatcher.go)
