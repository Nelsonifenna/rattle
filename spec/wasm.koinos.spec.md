# Koinos contracts

Proposed WC/1 profile · `koinos-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Start with a prebuilt user contract and its JSON ABI

Preserve the uploaded Wasm, contract ID and any supplied Protobuf descriptors, and pin the node, Wasm backend, system contract set and system call mappings at the chosen block

Exclude privileged system contracts from the initial guest scope, resolve the user contract’s actual bytecode at each invocation and record any replacement separately from ABI changes

Check imports and dispatch against the pinned host, then map the numeric entry point, argument type, result type and read-only declaration to reviewed ABI entries

Preserve unknown entry points and raw parameter bytes, an ABI declaration or method name cannot establish which instructions executed

## Execution and evidence

Use an isolated cluster built from the pinned Koinos integration test configuration, and record the genesis, fixture contract installation and service versions

Distinguish a `read_contract` query from a contract call operation included in a transaction

Record the payer, caller, authorization context, target, entry point, raw arguments, system calls and nested calls

For committed changes, record the block, transaction and operation positions

Compare return bytes, failures, emitted events, logs, resource credits and committed database changes

Address each object by its full space (`system`, `zone`, `id`) and key, for the user fixture the zone is the contract address

Distinguish absent keys from empty values, and mark a historical comparison incomplete if the selected system call mapping cannot be recovered

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| KO01 | Install identical code at two user contract addresses with the same initial key at 6, then increment the first in a successful transaction | Read-back values are 7 and 6 · The changed object belongs to the first zone · Exchanging the zones must fail even when totals agree |
| KO02 | Attempt the same write through a read-only host invocation from fresh state | The host refuses the write and the key stays at 6 · A failed query cannot be reported as a committed transaction |

## Sources

- [Wasm VM, object spaces and read-only calls](https://docs.koinos.io/architecture/smart-contracts/)
- [Contract ABI](https://docs.koinos.io/architecture/contract-abi/) and [deployment artifacts](https://docs.koinos.io/developers/deploy-contract/)
- [Koinos integration tests](https://github.com/koinos/koinos-integration-tests)
