# Concordium V1 contracts

Proposed WC/1 profile · `concordium-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Pin `concordium-std`, the Rust toolchain, `cargo-concordium`, optimizer and schema settings

Preserve the `module.wasm.v1` output of `cargo concordium build --out dist/module.wasm.v1`

Parse the four-byte version and four-byte module length, require V1 and consume exactly the declared Wasm bytes

Record the payload digest separately

Compute the native module reference with the SDK's SHA-256 over the serialized `WasmModule`, including version and length

A bare module requires explicit V1 framing before comparison

Exclude V0 modules from this profile

Inventory the `concordium` imports, `init_<contract>` exports, `<contract>.<entrypoint>` exports and any fallback

Bind the embedded or separately supplied schema to the selected contract

Schema and module versions are independent

## Execution and evidence

Use `concordium-smart-contract-testing` with a fresh `Chain`, V1 module deployment, instance initialization and state-changing updates

Pin chain parameters, balances, time, energy limits and the protocol features actually implemented by the harness

The Wasm engine alone omits scheduler operations such as nested calls and transfers

A read-only invocation cannot demonstrate a committed update

At a pinned block, resolve the instance index and subindex, contract name, owner and module reference

Track the active module per invocation, including nested self-calls after an upgrade

Capture the original account invoker, immediate sender, attached microCCD, raw parameter, state key changes, return bytes or rejection code, ordered events, transfers, energy and fees

Keep interrupted and resumed caller frames linked to their children

Distinguish application rejection, trap and energy exhaustion

Account for rolled-back effects separately

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| CC01 | A parent increments its counter, calls a child that writes then rejects, and handles the rejection | From counters (0, 0) require (1, 0) · If the parent propagates the rejection, require (0, 0) · Retain the rejection code in both runs |
| CC02 | Module A upgrades its instance to B and immediately invokes its own migration entrypoint | Require B for migration and A for the continuing outer frame · A successful migration leaves B active · If migration fails and the outer invocation rejects, require A and the original state |

## Sources

[Build](https://docs.concordium.com/en/mainnet/tutorials/counter/counter-contract.html) ·
[Module loaders](https://docs.rs/concordium-smart-contract-testing/latest/concordium_smart_contract_testing/) ·
[Module reference implementation](https://github.com/Concordium/concordium-base/blob/main/rust-src/concordium_base/src/smart_contracts.rs) ·
[V1 engine](https://docs.rs/concordium-smart-contract-engine/latest/concordium_smart_contract_engine/v1/index.html) ·
[Integration tests](https://docs.concordium.com/en/mainnet/how-to/smart-contracts/integration-test-contract.html) ·
[Instance upgrades](https://docs.concordium.com/en/mainnet/how-to/smart-contracts/upgradeable-contract.html)
