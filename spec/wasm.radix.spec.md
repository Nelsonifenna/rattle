# Radix Engine contracts

Proposed WC/1 profile · `radix-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Target Scrypto packages compiled from Rust

Pin the builder image, Rust and Scrypto versions, features, network, Radix Engine revision and protocol configuration

Retain the final Wasm with its Radix package definition (`.rpd`)

Compare both on rebuild

Decode the definition and check blueprint names, callable exports, SBOR schemas, dependencies and authorization rules against the selected package

Exclude native blueprints from guest code claims

Use a fresh `scrypto-test` `LedgerSimulator` and supply the recorded code and decoded package definition directly to package publication

Retain the publication receipt

Resolve each component to its package address and blueprint at the selected ledger state version

Bind the definition to the code selected there

A local package address or schema match alone cannot establish that binding

## Execution and evidence

Execute the entire transaction manifest, including instructions after the target call

Record the network, initial ledger state, authorization context, fee locks, manifest bytes, blobs, ordered calls and instruction outputs

Track resources by address and amount or non-fungible local ID through buckets, the worktop and vaults

Track proofs separately from resource movement

Use exact decimal units

Distinguish `Reject`, `Abort` and `Commit`

For a commit, check inner success or failure, application events, changed substates, balance changes and fee summary

Compare persistent effects separately from attempted calls

State explicitly when execution uses simulated signers, faucet funding or free execution

A simulator receipt cannot establish live authorization, inclusion or finality

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| RX01 | Publish a dispenser and create two components from its blueprint with 10 tokens each · Prove badge ownership to transfer 4 from the first to the recipient | Vault balances must be 6 and 10 · The recipient gains 4 of the specified resource and the badge stays put · Reject swapped component IDs even when totals agree |
| RX02 | Repeat from fresh state with a sufficient non-contingent fee lock, after the withdrawal require five tokens on the worktop when only four are present | Expect a committed failure, unchanged application balances and a separately recorded fee charge, a collector reporting success from the withdrawal alone must fail |

## Sources

- [Deterministic builder and package outputs](https://docs.radixdlt.com/docs/scrypto-builder/) and [blueprint identity](https://docs.radixdlt.com/docs/blueprints-and-components/)
- [Manifest execution](https://docs.radixdlt.com/docs/manifest/) and [ledger simulator](https://docs.radixdlt.com/docs/learning-to-test-a-multi-blueprint-package/)
- [Engine receipt types](https://github.com/radixdlt/radixdlt-scrypto/blob/develop/radix-engine/src/transaction/transaction_receipt.rs)
