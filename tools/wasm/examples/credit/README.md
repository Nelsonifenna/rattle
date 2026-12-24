# Apply one deposit rule in five hosts

[main.rt](main.rt) asks the host for an account limit and returns the balance after a deposit

An account with 60 and a limit of 100 keeps 60 when you try to add 50, then accepts 40

## Build once

Use the [prebuilt adapter and matching example](../../../../docs/index.md#run-a-wasm-library), Node.js 24 and WABT on Linux x86-64 with AVX2

From a copy of this directory run

```bash
rattle-wasm build --library
module="$PWD/.rattle-wasm/program.wasm"
```

[ffi.json](ffi.json) declares the imported `ffi.app::limit(i64) -> i64` and exported `credit(i64, i64, i64) -> i64`

Pass account, balance and amount as unsigned 64-bit values in that order

The compiler still needs an empty `main`, the host calls `credit` directly and keeps one instance across requests

## Choose a host

| Host | Runtime | Command |
|---|---|---|
| [JavaScript](main.mjs) | Node.js | `node main.mjs "$module"` |
| [Go](go/main.go) | wazero | `(cd go && go run . "$module")` |
| [Rust](rust/src/main.rs) | Wasmtime | `cargo run --locked --manifest-path rust/Cargo.toml -- "$module"` |

[Swift](main.swift) and [C++](main.cpp) provide their own limit callbacks through the same [C interface](rust/credit.h) to [Wasmtime](rust/src/lib.rs)

```bash
export CARGO_TARGET_DIR=$(mktemp -d)
cargo build --locked --manifest-path rust/Cargo.toml
lib="$CARGO_TARGET_DIR/debug/libcredit.a"
g++ -std=c++17 main.cpp "$lib" -ldl -lpthread -lm -o "$CARGO_TARGET_DIR/cpp"
swiftc -import-objc-header rust/credit.h main.swift "$lib" -ldl -lpthread -lm -o "$CARGO_TARGET_DIR/swift"
"$CARGO_TARGET_DIR/cpp" "$module"
"$CARGO_TARGET_DIR/swift" "$module"
```

Each host prints four balances

```text
60
60
100
0
```

Run the [comparison](../../tests/hosts.sh) with Go 1.24+, Rust 1.97+, Swift 6 and g++ on PATH

```bash
bash ../../tests/hosts.sh "$(command -v rattle-wasm)"
```

The comparison checks the module digest before each host starts

## Adapt the example

Keep the Rattle function independent of the database, UI and transport

Load the current balance in your application, supply the limit through the callback and persist the result in the same transaction

Use one handle at a time, keep the callback alive and close the handle after the last call

The example uses trusted inputs and synchronous calls on Linux, other platforms need their own runtime and linking checks

The [proof](../../proofs/src/Credit.antt) checks the arithmetic rule for every unsigned limit, including a balance above the limit and a sum that would overflow

The [settlement proof](../../proofs/output/src/Deposit.antt) follows the call to `app::limit` in the MIR machine. With one update to the balance map, a deposit to account 7 leaves account 8 unchanged

The [JavaScript host](main.mjs) checks both balances after the last call. Your application still has to commit the result exactly once. The general translation and actual host callbacks remain unchecked
