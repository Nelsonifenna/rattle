# Stellar Soroban contracts

Proposed WC/1 profile · `soroban-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Pin the Rust SDK, Stellar CLI, package, target and optimizer settings for `stellar contract build`

Keep the final Wasm

Decode `contractenvmetav0` for the environment interface version and `contractspecv0` for typed functions and values when present

Validate imports and exports against the ledger protocol

A missing spec leaves typed decoding conditional on an independently bound interface

Separate upload of contract code from creation of a contract instance

At the selected ledger, resolve the contract ID to its instance entry and executable, then retrieve the matching code entry and compare the Wasm SHA-256

Resolve each upgrade and nested call independently

A built-in Stellar Asset Contract has native semantics and no user Wasm to certify

## Execution and evidence

Run a pinned Stellar Core and RPC in local Quickstart mode

Fix the network passphrase, ledger sequence, close time, protocol, cost settings, initial entries and live-until ledgers

Keep SDK tests using registered Rust types and RPC simulations separate from transactions applied in a closed ledger

Simulation can propose authorizations, resources and a footprint

It cannot witness a committed write

Capture the XDR envelope, result and transaction metadata

For `InvokeHostFunctionOp`, bind the transaction and operation sources, actual credentials, authorized invocation trees, nonce and expiration where applicable

Compare required authorization by address, invocation path, function and arguments

Distinguish the authorization tree from the complete call tree

Retain the read-only and read-write footprint, actual ledger changes, return value, ordered contract events and diagnostic events separately

Project instance, persistent and temporary data with durability and TTL

Record restoration of archived data, resource consumption, rent, fees and refunds

Missing execution metadata leaves dependent claims incomplete

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| SO01 | A vault requires Alice's authorization for the full transfer of 4 from a balance of 10 to Bob at 0, a separate account pays fees | Balances become 6 and 4, one transfer event identifies both parties and the amount |
| SO02 | Change the recipient in SO01’s prestate and use a valid footprint and budget · Keep Alice’s authorization for Bob with a fresh nonce and valid expiry · Re-sign only the envelope as fee payer | Require an authorization error without a transfer or committed transfer event · Treat footprint or budget failure as inconclusive · Report fees separately |
| SO03 | Let a temporary marker and persistent balance expire while keeping code and instance live | Marker disappears, restore the balance before use or record failure, never initialize an archived balance to zero |

## Sources

- [Stellar CLI](https://developers.stellar.org/docs/tools/cli/stellar-cli), [host interface](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0046-01.md) and [spec reader](https://github.com/stellar/rs-soroban-sdk/blob/main/soroban-spec/src/read.rs)
- [Local Quickstart](https://developers.stellar.org/docs/tools/quickstart), [authorization](https://developers.stellar.org/docs/learn/fundamentals/contract-development/authorization) and [storage lifetimes](https://developers.stellar.org/docs/build/guides/storage/choosing-the-right-storage)
- [Wasm upload](https://developers.stellar.org/docs/tools/cli/cookbook/upload-wasm) and [transaction metadata](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction)
