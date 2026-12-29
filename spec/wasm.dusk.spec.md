# DuskVM contracts

Proposed WC/1 profile · `dusk-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Select Dusk L1 and its Wasmtime-based DuskVM

Route DuskEVM bytecode separately

Pin Rusk, DuskVM, host queries and gas configuration, Rust toolchain, Dusk ABI, Forge and Cargo features

Lock the final contract compiled for `wasm32-unknown-unknown`

If the project also produces a Wasm data driver, retain it separately and label it as off-chain tooling

A successful round trip through its JSON codec establishes no execution of the contract

Inventory contract exports and host imports

Compare selected methods, argument and result layouts, registered event types and raw `rkyv` encodings with an independently reviewed interface

Treat a supplied data driver as untrusted code and isolate it from the checker

Bind the contract ID to bytecode, deployment nonce and deployer's public key

Preserve initialization arguments and outcome separately

Use the actual state root and code at each call for any network comparison

## Execution and evidence

Use an ephemeral `dusk_vm::VM` with pinned host functions

Start a session from a known root, deploy the exact guest, apply the selected calls and open a fresh session on each committed root

Observe persistent Wasm memory across calls

Capture caller context, contract ID, method, raw arguments and results, child calls, event topics and bytes, gas limit, gas spent and committed changes

Discard failed writes

Keep query results apart from committed transitions

Limit the first fixture to a public counter

Record missing transaction processing or fee phases

A VM session alone cannot establish settlement on Dusk L1

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| DU01 | Initialize at 6, add 4, then call a method that writes 11 and traps | A fresh session reads 10 · Preserve the failed execution · Replacing the contract with its data driver fails identity checks |
| DU02 | Start from the committed counter at 10 in DU01 · Call the exported initializer again under a single-initialization rule | The fixture must reject reinitialization and preserve 10 · Derive this requirement from the application and check its guard explicitly |

## Sources

- [DuskVM and DuskEVM](https://docs.dusk.network/learn/deep-dive/dusk-vm/)
- [Forge, ABI, memory and deployment identity](https://docs.dusk.network/developer/duskvm/reference/)
- [DuskVM sessions](https://docs.rs/dusk-vm/latest/dusk_vm/struct.VM.html)
