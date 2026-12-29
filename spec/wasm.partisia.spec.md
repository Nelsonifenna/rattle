# Partisia Blockchain contracts

Proposed WC/1 profile · `partisia-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Scope this adapter to public on-chain Rust contracts

Pin the Rust toolchain, PBC SDK, `cargo-pbc`, features and network rules

Retain the final `.wasm` and `.abi` from `cargo pbc build --release`

Bind the initialization entry, action and callback shortnames, RPC encoding and state layout to this pair

Exclude MPC packages (`.zkwa`) and off-chain handlers

A public Wasm component in either flow cannot cover the remaining computation

Deploy the pair to an isolated local blockchain with a pinned PBC `JunitContractTest` harness

Require evidence that the final Wasm ran

A native instrumented coverage runner alone gives no execution evidence for those bytes

For network comparisons, resolve the contract address, shard and active code at each relevant action

Check the ABI binding separately

Retain code or interface changes while events are outstanding

## Execution and evidence

Compare one atomic action at a time

Capture caller, contract context, raw input, gas, prior and returned state, committed state and each emitted `EventGroup`

Index interactions by originating action, group and position

Record destination, shortname, payload, callback registration and return data

Identify the receiving action and its own commit status before resolving a dependency

Reconstruct the callback from the originating group

Compare `CallbackContext.success`, each indexed result's status and optional bytes, then the callback's own outcome and effects

A failed group can contain successful committed interactions, preserve those effects

A missing result leaves the corresponding claim incomplete

Local tests establish only schedules observed in the harness

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| PB01 | Send requests to peers P and Q in one group with a callback, have P commit a four-unit credit and Q fail | Require P's credit to persist, Q's balance to stay unchanged, group success to be false and the callback to record only P's credit, swapping result identities must fail even if aggregate success is unchanged |
| PB02 | Make both peers succeed and the callback panic before committing | Require both peer changes to persist and the caller's pending records to remain, removing the callback record must yield incomplete evidence, never automatic reimbursement or settlement |

## Sources

- [Public build](https://partisiablockchain.gitlab.io/documentation/smart-contracts/compile-and-deploy-contracts.html) and [deployment formats](https://partisiablockchain.gitlab.io/documentation/smart-contracts/access-and-use-the-testnet.html)
- [Local contract tests](https://partisiablockchain.gitlab.io/documentation/smart-contracts/testing-contracts/testing-a-smart-contract.html)
- [Event groups and callbacks](https://partisiablockchain.gitlab.io/documentation/smart-contracts/programmers-guide-to-smart-contracts.html) and [atomicity](https://partisiablockchain.gitlab.io/documentation/smart-contracts/smart-contract-interactions-on-the-blockchain.html)
