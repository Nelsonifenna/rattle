# Massa contracts

Proposed WC/1 profile · `massa-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Start with a prebuilt AssemblyScript contract, then pin the Massa node, VM and ABI revisions, enabled Wasm features, SDK and serializer, and record the exact bytes for each role

An `ExecuteSC` operation supplies bytecode and an operation datastore, while a `CallSC` names a target address, function and argument bytes

When an installer creates a persistent contract, bind the resulting address and installed bytecode independently of the installer

Verify the chosen export and raw parameters, resolve active bytecode and datastore at each call

Preserve the original operation, slot, block, sender, maximum gas, fee and transferred coins

Separate speculative execution, read-only simulation and finalized ledger effects

## Execution and evidence

Use a pinned Massa sandbox network with known initial ledger, rolls, start time, thread count and execution limits

Observe the actual VM and record slot order as period and thread

Capture the address stack, storage edits by address and raw key, balance changes, events, return bytes, errors and resource charges

A read-only invocation alone cannot witness persistent changes

For an async call capture its sender, destination, handler, validity interval, filter address and key, payload, gas, fee and coins, distinguish scheduling, eligibility, execution and expiry, and follow a triggered call to its own outcome

A deferred call has separate booking and cancellation semantics, exclude it from this initial async fixture

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| MA01 | Schedule a filtered async increment from 6 to 7, change the selected key within the window and allow the eligible message to execute with sufficient resources | Scheduling alone leaves 6 · The matching handler runs once and commits 7 · Link the call to the trigger and execution slots |
| MA02 | Repeat with changes only to an unrelated key and observe the entire window through expiry | The counter remains 6 · Require evidence of expiry without handler execution · A truncated observation before expiry leaves the outcome open |

## Sources

- [AssemblyScript and Wasm](https://docs.massa.net/docs/build/smart-contract/intro) and [local network](https://docs.massa.net/docs/build/networks-faucets/local-network)
- [Operation format](https://docs.massa.net/docs/learn/operation-format-execution) and [address stack](https://as-sdk.docs.massa.net/functions/addressStack.html)
- [Async and deferred calls](https://docs.massa.net/docs/build/smart-contract/async)
