# Inspect a Rust contract offline

[WC/1, first stage](../../spec/wasm-contracts.spec.md#9-implementation-plan) inventories a prebuilt Wasm module or a saved Acki Nacki account from local files

Run from `tools/contracts` with Rust and Cargo. The example uses WABT to assemble a fixture whose start function would trap if called

```sh
cargo build --locked
wat2wasm tests/fixtures/near.wat -o target/near.wasm
target/debug/rattle-contract inspect --target near-wasm-v1 --wasm target/near.wasm
```

Expect two imports, five exports, `reserve` as a candidate method and `sha3_host_fns` as a required host feature. Inspect the same bytes with `--target acki-avm-v2` to see the incompatible imports and missing exports

## Select a workspace output

```sh
target/debug/rattle-contract inspect --target near-wasm-v1 \
  --source ../workspace --package vault --features none --methods reserve,cancel \
  --wasm target/near/vault.wasm
```

Use a root package or literal workspace members. Supply the package name, comma-separated features or `none`, method exports and exact workspace-relative output. The driver reads manifests and records the selection without invoking Cargo. It cannot establish which flags or sources produced the bytes

## Read a saved account

Supply the decoded bytes of the `boc` field and the expected 32-byte account ID as lowercase hex

```sh
target/debug/rattle-contract inspect --target acki-avm-v2 \
  --readback account.boc --account-id "$ACCOUNT_ID"
```

The AVM reader checks field lengths, option tags, account ID, ascending ECC IDs, code state and the BLAKE3 data digest. A native BoC routes to `acki-tvm` for separate inspection. Only its envelope is checked, including the space for an optional checksum. Cell contents, checksum validity and account identity require a TVM codec

## Read the evidence

Read the [JSON report](schemas/inspect.json) on stdout and the summary on stderr. Invalid CLI syntax prints usage on stderr

| Exit | Meaning |
|---|---|
| 0 | Static inventory or readback finished |
| 2 | Invalid selection or a profile conflict, with inventory when available |
| 5 | Incomplete input, malformed bytes, digest mismatch or an exceeded limit |

The driver never instantiates the guest, executes build hooks or contacts a node. Use an immutable input tree. Limits include 16 MiB per binary, 512 sections, 4096 interface entries, 64 memories, 128 values per signature, 64 workspace members and 4096 account balances

- NEAR checks the [98 env signatures](src/adapters/near.tsv) from the [pinned nearcore interface](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/near-vm-runner/src/imports.rs) under its [MIT license](src/adapters/near.LICENSE). The columns give the host name, Wasm signature and required feature. Keep gated imports conditional. An exported `() -> ()` function outside the `__` namespace is only a method candidate
- AVM checks [SDK exports](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/lib.rs) and [the optional precompile signature](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/crypto.rs). The descriptor, ACAB, execution mode, extra exports and runtime profile remain unverified
- Both profiles record hashes of the original bytes. Runtime admission, network identity, source correspondence and model proofs remain open. No result establishes implementation equivalence

## Reproduce the checks

```sh
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
```

[Integration tests](tests/inspect.rs) cover C02, C03, the static part of C11 and A01. The [21 readback cases](tests/fixtures/avm/account-readback-vectors.json) come from the [pinned AVM SDK](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/examples/wallet/account-readback-vectors.json) under its [MIT license](tests/fixtures/avm/LICENSE.md)
