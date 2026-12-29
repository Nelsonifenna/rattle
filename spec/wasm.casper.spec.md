# Casper VM V1 contracts

Proposed WC/1 profile · `casper-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Select Casper's V1 Wasm engine independently of the network protocol version and transaction format

Pin the Rust toolchain, `casper-contract`, `casper-types`, build flags, postprocessing, engine version and chainspec

Require a supported V1 execution path

Exclude VM V2 and native system operations from guest equivalence claims

Classify each input by its role

Session Wasm runs through `call` in the initiating account's context and may install or invoke stored code

For installation, retain both the installer bytes and resulting stored Wasm

For invocation, resolve the selected contract or entity, its bytecode record and registered entrypoints

Check V1 bytecode kind where state uses tagged bytecode records

Compare actual stored bytes against the build or reproduced installation result

Neither a package identifier nor the installer digest establishes this binding

## Execution and evidence

Run a pinned `casper-engine-test-support` harness with the matching execution engine, genesis configuration and isolated global state

Execute the installer, commit successful effects, query the resulting keys, then exercise direct and session-mediated calls

Identify payment or finalization phases omitted by the harness

Claims about total charges require those phases

For each call retain the block and prestate root, initiator, immediate caller, requested target, resolved package version, entrypoint, access rules, named arguments with CL types and raw bytes, and return value or error

Resolve versionless package calls against eligible enabled versions at execution

Capture named keys, URef access rights, dictionary items, purse changes in motes, committed transforms and gas separately

Preserve the call stack and first failing frame when observed

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| CS01 | Install two enabled versions in one package under the same protocol major · Let their `version` entrypoints return 1 and 2 | Require 1 for an explicit first-version call and 2 for the default package call · Disable the second version and require 1 for the next default call · An explicit disabled selection must fail without falling back |
| CS02 | Begin with a stored counter of 5 · A session calls an increment and then invokes `runtime::revert` with a known user error | Require that error and a committed counter of 5 · The same session returning normally leaves 6 · Do not infer zero fees from rollback |

## Sources

[V1 bytecode kind](https://github.com/casper-network/casper-node/blob/v2.0.0/types/src/byte_code.rs) ·
[Session and contract contexts](https://docs.casper.network/developers/writing-onchain-code/contract-vs-session) ·
[Engine tests](https://docs.casper.network/developers/writing-onchain-code/testing-contracts) ·
[Version selection](https://docs.casper.network/developers/cli/calling-contracts) ·
[Package upgrades](https://docs.casper.network/developers/writing-onchain-code/upgrading-contracts) ·
[Revert](https://docs.rs/casper-contract/latest/casper_contract/contract_api/runtime/fn.revert.html)
