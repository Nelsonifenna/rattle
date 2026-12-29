# Oasis Cipher contracts

Proposed WC/1 profile · `cipher-wasm-v1` · [Shared requirements](wasm-contracts.spec.md)

## Artifact and admission

Limit the first adapter to public inputs, outputs and storage on Oasis Cipher

Use local execution and read-only Cipher Testnet references

Exclude Sapphire EVM, confidential state, encrypted calls and enclave attestation

If a claim depends on hidden data, mark it incomplete

Never collect secrets or request private state to complete a trace

Pin the network context, ParaTime ID, runtime bundle, contracts module, parameters, Rust toolchain, Oasis Contract SDK and ABI

Cipher Testnet 3.8.0-testnet with Runtime SDK 0.19.0 is a reference pair

Select the actual versions for the observed round

Keep three distinct artifacts for `contracts.Upload` under this pair

1

The final Rust-built Wasm, checked against the decompressed payload
2

The Snappy-framed wire bytes with the selected ABI and instantiation policy
3

The validated, gas-instrumented module emitted by the runtime

Reproduce the transformation with upload-time parameters

Compute the native `Hash::digest_bytes` over these stored bytes and compare it with `contracts.Code` and the module returned by `contracts.CodeStorage`

A fast check that skips execution cannot establish admission

Missing upload evidence limits source binding even if the stored module is available

## Execution and evidence

Run a public-only fixture through the SDK's `simple-contracts` test runtime and end-to-end harness

Exercise the actual contracts module via `contracts.Upload`, `contracts.Instantiate` and `contracts.Call`

Record differences from Cipher's runtime configuration

This path establishes local behavior only

At each call resolve `contracts.Instance` to the active code ID and upgrade policy

Bind the code hash, ABI subversion, round and transaction position, including intervening upgrades

Capture caller, CBOR payload and response, attached tokens by denomination, gas, events, subcalls, replies and committed public changes

Read keys from the public store via `contracts.InstanceStorage`

Distinguish an absent key from an unavailable observation

## Acceptance

| ID | Fixture | Required observation |
|---|---|---|
| CI01 | Instantiate the same public counter twice at 10 · Increment only the first by 4 | Require values 14 and 10 under separate instance IDs sharing one code ID · Swapping the instances must fail |
| CI02 | Use a fixture whose stored module differs from the original build | Require the reproduced transformation to match storage · Substituting the digest of the original build for the stored code hash must fail · Removing the required public poststate must yield incomplete evidence |

## Sources

- [Cipher Testnet example](https://docs.oasis.io/build/tools/other-paratimes/cipher/hello-world/) and [runtime dependency pin](https://github.com/oasisprotocol/cipher-paratime/blob/v3.8.0-testnet/runtime/Cargo.toml)
- [Upload and queries](https://github.com/oasisprotocol/oasis-sdk/blob/8d1e915499f5d9a9e8cad417b5380e863dada877/runtime-sdk/modules/contracts/src/lib.rs) and [ABI instrumentation](https://github.com/oasisprotocol/oasis-sdk/blob/8d1e915499f5d9a9e8cad417b5380e863dada877/runtime-sdk/modules/contracts/src/abi/oasis/mod.rs)
- [Test runtime](https://github.com/oasisprotocol/oasis-sdk/blob/8d1e915499f5d9a9e8cad417b5380e863dada877/tests/runtimes/simple-contracts/src/lib.rs) and [end-to-end harness](https://github.com/oasisprotocol/oasis-sdk/blob/8d1e915499f5d9a9e8cad417b5380e863dada877/tests/e2e/contracts/tests.go)
