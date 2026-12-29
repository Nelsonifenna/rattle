# MultiversX contracts

Proposed WC/1 profile · `multiversx-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Select one output of the Rust `multiversx-sc` project, pin the framework, `sc-meta`, contract variant, feature set, optimizer and VM environment interface, and retain the final `.wasm`, generated ABI and build metadata

When the build emits a `.mxsc.json` package, decode its code field and require byte equality with the selected Wasm

Compare selected endpoints, initialization, upgrade and callback exports against that variant

A source tree can produce several contracts with different endpoint sets

Check imports and limits under the selected VM, gas schedule and active epoch rules

Bind the execution address, owner, shard, code hash, exact code and code metadata at each call, and check upgrade, read and payment flags separately from endpoint payment rules

An upgrade between request and callback requires a new code binding

## Execution and evidence

Run binary scenarios with the pinned Go VM scenario runner

Use a configured local network with the required shards for cross-shard claims

A Rust debugger run alone cannot establish Wasm execution and a single VM scenario cannot establish delivery between shards

Record original transaction data, endpoint, ordered argument buffers and decoded values

Preserve EGLD and each ESDT payment by token identifier, nonce and amount, and record built-in transfer processing and the effective sender and receiver seen by the guest

Distinguish synchronous same-shard calls, asynchronous calls with a registered callback and transfer-and-execute without one

Link each smart contract result to its original transaction and causal predecessor

Retain shard and block context, call type, return code, output buffers, callback closure, logs, storage changes, transfers, gas and refunds

Account for destination execution and callback commitment independently

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| MX01 | Start a counter at 7, have a caller increment it and propagate a synchronous same-shard callee’s failure | Require rollback to 7 · In the successful control require 8 and exactly one committed peer update |
| MX02 | Reserve 4 of 10 credits and send an async request with a callback to another shard · Have the peer return a typed refusal | Require 6 free and 4 pending before the callback, then 10 free and zero pending when compensation commits · Removing callback evidence leaves settlement incomplete even if the original transaction succeeded |

## Sources

[Build outputs and VM runners](https://docs.multiversx.com/welcome/terminology/) ·
[Contract variants](https://docs.multiversx.com/developers/meta/sc-config/) ·
[Code metadata](https://docs.multiversx.com/developers/data/code-metadata/) ·
[Call semantics](https://docs.multiversx.com/developers/developer-reference/sc-to-sc-calls/) ·
[Transaction results](https://docs.multiversx.com/sdk-and-tools/rest-api/transactions/)
