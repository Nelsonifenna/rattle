# Secret Network contracts

Proposed WC/1 profile · `secret-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Limit the first adapter to synthetic local cases

Secret Network uses a CosmWasm fork and its own `compute` module

Bind the Secret SDK revision, Rust target, build flags, optional optimizer, final `contract.wasm` and compressed `contract.wasm.gz` upload

Inventory actual imports and entrypoints

A pass under [standard CosmWasm](wasm.cosmwasm.spec.md) cannot qualify this guest

Run a disposable LocalSecret image pinned by digest with a matching SecretJS client

Lock local genesis, chain ID, node version and execution mode

Record code storage and instantiation as separate operations

Resolve the local contract address to its code ID, retrieve the module with `Code` and compare the uncompressed bytes with the build

Cross-check `CodeHashByContractAddress` and `CodeHashByCodeId` against the host code hash for those bytes

Bind every call to the current mapping

A code hash identifies no private state

## Execution and evidence

Use only the fixture's public test inputs and disposable local actors

Use the isolated fixture client for local transactions

Keep all credentials out of evidence and checking processes

Never collect production inputs, viewing keys, permits, wallet material, encryption seeds, private logs or memory dumps

Exclude credentials even for synthetic actors

Restrict the evidence bundle to reviewed fixture fields and public local observations

Stop before serialization if a prohibited field would be required

Compare caller role, target, funds, transaction outcome, charges and the fixture client's observable responses

Distinguish public events, encrypted fields and client-visible results

Compare synthetic application values independently of randomized transport bytes

A missing result remains unknown

A getter cannot establish the complete storage delta

LocalSecret uses software simulation for SGX

This profile establishes no hardware attestation, confidentiality, hidden-state invariant or historical network execution

Keep `claim` local

A property requiring private evidence stays incomplete

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| SE01 | Initialize the starter counter at 6, increment once, then have the owner reset to 4 | Successive count queries return 6, 7 and 4 |
| SE02 | From 4, a different local actor attempts to reset to 9 | Execution refuses, the next query returns 4, report charges separately |
| SE03 | Omit the client result or request a complete private storage comparison | Report the missing observation or unsupported scope, never infer a zero value or unchanged hidden state |

## Sources

- [Secret Rust dependencies](https://github.com/scrtlabs/secret-template/blob/master/Cargo.toml), [build](https://github.com/scrtlabs/secret-template/blob/master/Makefile) and [counter](https://github.com/scrtlabs/secret-template/blob/master/src/contract.rs)
- [LocalSecret](https://github.com/scrtlabs/LocalSecret) and [simulation build](https://github.com/scrtlabs/SecretNetwork/blob/master/Makefile)
- [Compute queries](https://github.com/scrtlabs/SecretNetwork/blob/master/proto/secret/compute/v1beta1/query.proto), [code storage](https://github.com/scrtlabs/SecretNetwork/blob/master/x/compute/internal/keeper/keeper.go) and [SecretJS](https://github.com/scrtlabs/secret.js)
