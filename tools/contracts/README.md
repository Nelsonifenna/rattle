# Check Rust contract evidence

[WC/1](../../spec/wasm-contracts.spec.md) is in development. See the [36 acceptance gates](acceptance/matrix.json) before relying on a result

## Replay the example

Run from `tools/contracts`. Keep both binaries together. The example uses a synthetic six-step trace and an independent Rust reference. It makes no claim about a deployed contract

```sh
cargo build --locked
export PATH="$PWD/target/debug:$PATH"
rattle-contract init --target near-wasm-v1 --template reservation --out reserve
rattle-contract generate --project reserve --check
rattle-contract lock --project reserve --update
rattle-contract compare --project reserve --evidence templates/common/observations.json \
  --bundle saved-run > result.json
rattle-contract replay --bundle saved-run --index-sha256 "$(jq -r .indexSha256 result.json)"
```

Keep the digest outside the bundle. Replay verifies the files and recomputes each step with the installed oracle. It never runs code from the bundle

Use `acki-avm-v2` for the other starter. Both start with open obligations. A fresh `check` exits 3. A matching comparison leaves these obligations open

Use `attach` with the same selection as `inspect` and a fresh `--out` outside the source tree. The sidecar records the source inventory and a copy of the selected bytes. It excludes Git metadata and Cargo target directories. Run `generate` and review the diff before `lock --update`

## Inspect a contract offline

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
| 0 | Requested operation finished |
| 1 | Unexpected build or test failure |
| 2 | Invalid selection or a profile conflict, with inventory when available |
| 3 | Missing or rejected proof |
| 4 | Comparable contradiction |
| 5 | Incomplete input, malformed bytes, digest mismatch or an exceeded limit |

Static inspection never instantiates the guest, executes build hooks or contacts a node. Use an immutable input tree. Limits include 16 MiB per binary, 512 sections, 4096 interface entries, 64 memories, 128 values per signature, 64 workspace members and 4096 account balances

- NEAR checks the [98 env signatures](src/adapters/near.tsv) from the [pinned nearcore interface](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/near-vm-runner/src/imports.rs) under its [MIT license](src/adapters/near.LICENSE). The columns give the host name, Wasm signature and required feature. Keep gated imports conditional. An exported `() -> ()` function outside the `__` namespace is only a method candidate
- AVM checks [SDK exports](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/lib.rs) and [the optional precompile signature](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/crypto.rs). The descriptor, ACAB, execution mode, extra exports and runtime profile remain unverified
- Both profiles record hashes of the original bytes. Runtime admission, network identity, source correspondence and model proofs remain open. No result establishes implementation equivalence

## Reproduce the checks

```sh
cargo test --locked
python3 acceptance/schedules.py
python3 acceptance/audit.py
cargo clippy --locked --all-targets -- -D warnings
```

[Integration tests](tests/inspect.rs) cover C02, C03, the static part of C11 and A01. The [21 readback cases](tests/fixtures/avm/account-readback-vectors.json) come from the [pinned AVM SDK](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/examples/wallet/account-readback-vectors.json) under its [MIT license](tests/fixtures/avm/LICENSE.md)

## Check the model

Use the prebuilt Rattle 1.0.0-alpha.2 and its matching sources with Bazel 9.3.1

```sh
cd model
ln -s "$HOME/.local/share/rattle/1.0.0-alpha.2/source" .rattle
bazel build //:program
bazel-bin/program 1 2 3 4 5 6
cd ..
python3 acceptance/schedules.py --rattle
```

The columns are command, decision, free credit, completed credit, A, B and send. Decision 2 leaves the handler uncommitted. Decision 3 leaves a terminal ticket unchanged

[AnTT](model/specs/Lib.antt) checks the debit and settlement rules, a conservation theorem by induction and a positive witness. The [Rattle contracts](model/src/main.rt) link the two arithmetic functions to those rules. The two-slot command decoder, beneficiary mapping, history construction and SDK wrappers remain trusted

## Run the hosts

- [NEAR](adapters/near/) builds both guests with Rust 1.99.1 and near-sdk 5.33.0. Set `NEAR_SANDBOX_BIN_PATH` to the Linux x86_64 sandbox 2.13.0 binary, protocol 86. With the locked Cargo dependencies cached, run `adapters/near/run.sh /tmp/near-evidence`. It saves the deployed Wasm, receipt outcomes and raw storage reads. Use a fresh directory
- [AVM](acceptance/avm-stand.sh) checks the SDK manifest, builds the official contract A example, deploys to an isolated local stand and replays its journal. Set `SDK_SOURCE` to the extracted Linux x86_64 SDK 0.7.7. Run `acceptance/avm-stand.sh /tmp/avm-evidence` with Rust 1.99.1, the Wasm target and jq installed

The local sandbox and stand do not establish network identity, historical execution or delivery guarantees
