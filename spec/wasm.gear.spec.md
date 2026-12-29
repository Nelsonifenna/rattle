# Gear contracts on Vara Network

Proposed WC/1 profile · `gear-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Scope this profile to programs on Vara Network

Vara.eth has separate publication and settlement rules, and the chain runtime’s Wasm is a distinct artifact

Pin Rust, the Gear builder, target, optimizer, `gstd` and any Sails generator

Preserve the selected upload bytes, normally `.opt.wasm`, separately from the intermediate module and runtime-instrumented code

Record the runtime version, import allowlist, memory limits and available dispatch exports such as `init`, `handle`, `handle_reply` and `handle_signal`

Bind typed routes to a matching IDL or reviewed codec and retain raw payloads for programs using byte-oriented messaging

Bind the original code and code ID to each program ID at the selected block, record creation origin, salt, initialization payload, value, gas limit and initialization outcome, reusing code for another program creates a separate state history

## Execution and evidence

Use `gtest` with the actual Wasm for bounded local message scenarios

Use `gclient` with an isolated Vara development node running the selected runtime for claims about its queue, block limits or charging, and record harness limitations

A simulated mailbox cannot establish network delivery

Follow each dispatch by message ID, source, destination, entrypoint and block

Preserve payload, attached value, gas, persistent memory changes, outbound messages, replies, reply codes and the ID each reply answers

Track waits, wakeups, delayed delivery and resumed processing separately

A waiting message may span multiple blocks and other calls may change program state

Record gas and storage charges independently of application credits

A missing reply leaves the dependent result incomplete

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| GE01 | Initialize two programs with the same code, distinct salts and counters of 0, then send one increment to the first program | Require a successful dispatch, counters (1, 0) on the next reads and two separate program identities · A projection keyed only by code ID must fail |
| GE02 | Start with 10 free credits, reserve 4 for A and await a reply, then reserve 3 for B with another peer and complete B first | Free, pending and completed balances must be 3, 4 and 3 after B, then 3, 0 and 7 after A succeeds · Require one outbound request per operation · Missing reply links block settlement |

## Sources

[Build](https://wiki.vara.network/docs/vara-network/quick-start) ·
[Program identity](https://wiki.vara.network/docs/vara-network/api/upload-program) ·
[Persistent memory and queue](https://wiki.vara.network/docs/gear/state) ·
[Awaiting replies](https://docs.rs/gstd/latest/gstd/msg/struct.MessageFuture.html) ·
[Delayed messages](https://wiki.vara.network/docs/developing/build/gstd/delayed-messages) ·
[Simulator](https://wiki.vara.network/docs/developing/build/testing-gtest) ·
[Node tests](https://wiki.vara.network/docs/developing/build/testing-gclient)
