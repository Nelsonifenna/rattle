# Arbitrum Stylus contracts

Proposed WC/1 profile · `stylus-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Select a Stylus-enabled Nitro chain

Pin chain ID, genesis, Nitro, ArbOS, Stylus instrumentation version, Rust SDK, Cargo Stylus and ABI generator

Retain the final Wasm, Solidity ABI, deployment input and stored runtime bytes

Inspect `user_entrypoint` and allowed `vm_hooks` imports

Bind Solidity selectors to the reviewed dispatcher

Rust method names alone do not establish the public ABI

At the execution block, resolve the actual code address, native code hash and storage address

For one module using the `0xEFF00000` encoding, remove the prefix and decode the Brotli payload under explicit limits

For a fragmented program on ArbOS 61 or later, bind the root, ordered fragments and assembly rules before decompression

Missing fragments leave executable identity incomplete

Preserve both encoded and decoded digests

Record storage of code, activation, expiry and cache status independently

Check network policy at the selected block

Arbitrum's activation pause notice for One and Nova distinguishes existing active programs from new or expired programs

While the pause applies, limit new-program trials to a local host configured to allow activation

A successful `cargo stylus check` is a dry run

## Execution and evidence

Run a pinned Nitro dev node with the selected ArbOS parameters

Observe the actual Wasm through Nitro

A native SDK mock or EVM-only runner cannot establish this execution

Capture calldata, caller, value, call kind, storage context, ordered nested EVM and Stylus frames, return or revert bytes, logs, balance changes and committed slots

Keep failed child frames even if the caller handles failure

Separate ink usage and conversion, EVM gas, activation costs and any parent-chain fee

A dev node alone cannot establish L1 settlement

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| ST01 | Store a fresh program on a local chain allowing activation, then call before and after activation | First call cannot execute the guest, after activation an ABI call adding 4 to 6 returns 10 and persists 10 |
| ST02 | An EVM parent catches a Stylus child's explicit revert after a write and log, then stores a failure flag | Parent commits the flag, child write and log do not commit, preserve revert bytes |
| ST03 | Supply only the root of a fragmented program | Report missing fragments, never substitute unbound local build output |

## Sources

- [Program format and activation](https://docs.arbitrum.io/stylus/concepts/webassembly), [activation notice](https://docs.arbitrum.io/notices/stylus-activation-pause-notice) and [ArbWasm queries](https://docs.arbitrum.io/arbitrum-essentials/precompiles)
- [Rust SDK](https://docs.arbitrum.io/stylus/quickstart), [Nitro dev node](https://docs.arbitrum.io/run-a-node/run-nitro-dev-node) and [ArbOS execution](https://docs.arbitrum.io/how-arbitrum-works/deep-dives/arbos)
