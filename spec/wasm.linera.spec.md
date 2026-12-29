# Linera Wasm applications

Proposed WC/1 profile · `linera-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Select the Wasm application path, pin the Rust toolchain, Linera SDK and validator, Wasm runtime, host interfaces and resource policy, and keep the final contract and service modules from the same build

Check both module roles, digests and deployment order

Bind the published module to the application ID, creation chain, parameters and instantiation arguments, and verify operation and message codecs against the selected application interface

Record contract execution and service queries separately

A service can report an application value, but only a committed block transition can establish a change to it, index each state by both application ID and microchain ID

## Execution and evidence

Use the simulated validator in `linera_sdk::test` with the actual modules and two microchains and record which bytes the validator loads

Unit tests using a mock runtime cannot establish admission

A network claim also needs the corresponding chain histories, committee context and certificates

Retain each chain’s block hash, height, predecessor, incoming bundles, operations, authenticated signer, local application calls, state changes and outgoing messages, and track the originating transaction and message position, destination, authentication forwarding and tracking flags, resource grant and any return path

Check ordered bundles between each pair of chains without imposing a total order on unrelated chains

A message can remain in the destination inbox

Separate acceptance, rejection, bounce creation and execution of the bounce at the origin

A tracked refusal cannot restore credits until the application’s compensation commits

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| LI01 | A has 10 credits and B has 0 in the same application · A sends 4 to B while B’s incoming block is delayed | A has 6 and the transfer remains in flight · After B accepts the bundle B has 4 · A local query on A cannot establish B’s credit |
| LI02 | From the same initial state send a tracked transfer, have B reject it and let A process the bounce | B stays at 0, A has 6 before the bounce and 10 after compensation · Without the origin’s processing record recovery stays open |

## Sources

- [Applications and bundles](https://linera.dev/developers/core_concepts/applications.html) and [deployment artifacts](https://linera.dev/developers/backend/deploy.html)
- [Cross-chain messaging](https://linera.dev/developers/backend/messages.html) and [microchains](https://linera.dev/developers/core_concepts/microchains.html)
- [Simulated validators](https://linera.dev/developers/backend/testing.html)
