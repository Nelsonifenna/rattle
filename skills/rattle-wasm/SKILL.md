---
name: rattle-wasm
description: Build and run a standalone Rattle program as WebAssembly with rattle-wasm. Use for Node.js, browsers, threads, WASI commands and components, FFI callbacks, shared libraries for Go, Rust, Swift or C++, memory checks and AnTT certificates
license: Apache-2.0
---

# Run Rattle as WebAssembly

## Find the guest and the host

Read the [shared instructions](../../docs/llms.txt) and inspect `main.rt`, `ffi.json`, `ffi.mjs`, `wasi.json` and any existing `.rattle-wasm/build.json`

Reuse the agreed release, target runtime, permitted host calls and expected output

Ask only for missing decisions that affect the build, such as whether the host calls an export or the guest calls the host

Work in a trusted, standalone guest directory. Keep the native Bazel project and its proofs intact

Read the [Rattle](../rattle/SKILL.md) and [AnTT](../antt/SKILL.md) skills before editing language code or proofs

## Use a prebuilt tool

Follow [Install the release](../../docs/index.md#install-the-release) on Linux x86-64 with AVX2, Node.js 24 and WABT including `wasm-objdump`

Use the prebuilt `rattle-wasm` from the same release as the compiler. To try `seconds`, `sequence`, `credit` or `echo`, copy that directory from the installed `wasm/examples/` to a new project

Put `"${RATTLE_PREFIX:-$HOME/.local}/share/rattle/$tag/bin"` first on PATH for a pinned project

Older releases may lack `rattle-wasm-linux-x86_64.tar.gz`. Check the asset before installing and stop with the tag and missing name before creating files

Identify a user-supplied candidate separately from a published release

Only [build the adapter from source](../../tools/wasm/README.md#reproduce-the-comparison) on explicit request

Keep the bundled compiler, generator, libraries, checker and host together and leave `RATTLE_WASM_STAGE` unset for installed runs

## Choose one profile

Run commands beside `main.rt`. A build replaces the previous output and certificate in `.rattle-wasm/`, so save any evidence needed for comparison first

| Target | Build | Observe |
|---|---|---|
| Node.js | `rattle-wasm build` | `rattle-wasm run` |
| [Browser](../../tools/wasm/README.md#run-the-same-program-in-a-browser) | `rattle-wasm build` | Serve `.rattle-wasm/` on localhost or HTTPS and open `index.html` |
| Shared memory | `rattle-wasm build --threads` | `rattle-wasm run --threads` or serve the browser page with cross-origin isolation |
| [WASI Preview 1](../../tools/wasm/README.md#run-without-the-js-host) | `rattle-wasm build --wasi` | `wazero run .rattle-wasm/program.wasi.wasm` |
| [Node.js callbacks](../../tools/wasm/README.md#call-a-host-function) | `rattle-wasm build --ffi` | `rattle-wasm run --ffi` with reviewed `ffi.json` and `ffi.mjs` |
| [Library export](../../tools/wasm/examples/credit/README.md) | `rattle-wasm build --library` | Pass `.rattle-wasm/program.wasm` to the host with the imports and exports declared in `ffi.json` |

For browser threads set `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. The host allows up to 16 child workers

Review the [host boundary](../../tools/wasm/SECURITY.md) before running code. A JS binding runs with Node.js privileges

For [WASI](../../tools/wasm/README.md#choose-the-wasi-version) identify the runtime and the interface version. Ask for the host if the project leaves it open. Grant only the agreed arguments, environment and directories

- For Preview 1 check `wasi.json` and run the module directly
- For 0.2 run `rattle-wasm build --wasi --component ADAPTER` with the [pinned Wasmtime adapter](../../tools/wasm/tests/component-tools.sh). Read `program.component.wit` and report the imported interfaces. The adapter maps nonzero exit codes to failure. If the code carries a value, check the runtime range and use Preview 1
- For 0.3 the [pairs example](../../tools/wasm/examples/pairs/) uses its own wrapper. Run `bash build.sh`, check the command world with `wasm-tools component targets` and try one complete and one incomplete pair. Report the proof of `unpaired` separately from the component tests. Other commands need their own bindings

When checking a host call, record the final module digest, call order, replies and changed bytes. For WASI use `program.wasi.wasm` after adaptation and keep stdout, stderr and the exit code separate

In the [nested FFI example](../../tools/wasm/tests/ffi-nested/) the host calls `outer` before `inner` and changes 41 to 42. A different callback order can still return 42. Compare the [trace](../../tools/wasm/tests/foreign.test.mjs) before reporting agreement

## Compare the same bytes across hosts

For the [deposit example](../../docs/index.md#run-a-wasm-library) copy the released credit example to a fresh directory, build once and keep the module digest

Run the selected hosts against those bytes. JavaScript and Go can call the module directly, Rust uses Wasmtime and Swift and C++ share its C interface

Expect balances `60, 60, 100, 0`. Adding 50 to 60 exceeds the limit of 100, so the second call returns 60

Report the host, module digest, expected and observed values and the first difference

## Explain the evidence

For CLI runs read `reason` and `code` together in `.rattle-wasm/run.json` and compare the raw `stdout` file with the expected bytes

For example, `fn main() -> u8 { 20 + 22 }` returns 42 with empty stdout. The shell also sees exit code 42

For [arithmetic faults](../../spec/wasm.spec.md#strict-integer-arithmetic), report the operation, types, inputs, earlier output and `reason`. Keep the dialect and the requested arithmetic. Changing `x + 1` to `x.wrapping_add(1)` would return 0 at the upper limit

For `lossy-cast`, identify the conversion and report the input value when known. The [byte example](../../tools/wasm/tests/casts/loss.rt) prints `before` and stops on `256u32` because `u8` ends at 255. Keep the project dialect and ask how to handle out-of-range values if the contract leaves that open

After building, run `rattle-wasm prove` followed by `rattle-wasm verify` for one of the following scopes. Report the scope and [assumptions](../../tools/wasm/proofs/contracts.json) with the result

- `u8-entry` checks a literal or a non-overflowing sum of two literals
- `counter` checks the [original Counter](../../tools/wasm/README.md#check-every-counter-path) from `$release/wasm/examples/counter` with the default Node.js host. For a quick run use `build` and `run`. Allow hours for a full proof. Expect 77 paths, 69 distinct traces and 73 AnTT modules. Report the single-worker assumption
- `echo` checks the [installed call to JavaScript](../../tools/wasm/README.md#check-a-call-to-javascript). Build and run with `--ffi`. Expect one call with `1.0`, no stdout and exit 0. Check the exact source, manifest and binding. Report the assumption that the host returns the same bits synchronously and leaves the store unchanged
- `word-u32` checks two `u32` arguments per export. Use the [sequence example](../../tools/wasm/README.md#track-a-packet-sequence-across-zero) only when the rule wraps at 2³². Keep the existing arithmetic unless the user asks for a change. Build with `--library` and check `advance`, `distance` and `stride`. Run `node main.mjs` and expect `4294967294 to 4, 6 packets`
- `credit` checks the exact deposit example. It assumes a fixed limit per account and one host commit per returned balance
- `pure-u32` checks every declared function for all `u32` inputs. Use [the supported expressions](../../tools/wasm/README.md#check-your-own-u32-exports) and the [seconds manifest](../../tools/wasm/examples/seconds/ffi.json). Keep source order, key order and an empty import list. Report the export names and check the host stops on `rattle.abort(5)` for a lossy cast or `rattle.abort(6)` for overflow in `x + k` or `x - k`

When the agreed starting point is the compiler’s MIR, use `rattle-wasm prove --from-mir` and `rattle-wasm verify --from-mir` on the default Node.js build. Keep the source checks when the user asks for a source claim. Report [the limits](../../spec/wasm.spec.md#finite-programs-from-mir), the exit reason, code and any stdout digest

Try the [fare calculation](../../tools/wasm/README.md#check-a-fare-from-mir) from `$release/wasm/examples/tickets/main.rt`. Expect `Fare 42`, a newline and exit 0. With a price of 1.25 expect `Fare 35`. Rebuild after the edit. The `finite-mir` certificate assumes the compiler produced the right MIR

For an [allocation failure](../../tools/wasm/README.md#check-an-order-when-memory-runs-out) use `$release/wasm/examples/order/main.rt`. Check with `--from-mir`. All 77 paths print `Order 17`. Nine run out of memory before the total. Check the order of writes and refusals even if two runs print the same text. This proof covers one heap initialization

For a [declined order](../../tools/wasm/README.md#check-a-declined-order) change the balance from 50 to 35 and rebuild. Expect `Order 17`, `Short 7` and `reason: user-abort`. The shell also sees code 1 for an ordinary return of 1. Keep the two outcomes distinct. Both streams use the output budget. A timeout or output limit during certification leaves the claim unproved

For the [seconds example](../../tools/wasm/examples/seconds/), copy the directory from the matching release, build with `--library`, check both exports and run `node main.mjs`. Expect `125s = 2m 5s`

For an independent check, use `rattle-wasm verify --emit-antt review` with a new private directory. For `finite-mir` put `--from-mir` before `--emit-antt`. [Check every module](../../tools/wasm/README.md#check-the-proof-with-antt) with the AnTT shipped with this adapter and no cache. Compare the module hashes with `modules` in the certificate. To check a changed program, start again with a fresh build

If a library has an unsupported function, keep it in the project and report the gap. A certificate for a reduced example would cover only that example

Use `rattle-wasm check-memory` on a generator module before WASI conversion to inspect address checks. Report the covered instructions separately from whole-program behavior

Read the translation verdict from the report. Keep `proof: unchecked` whenever it appears, even after a successful scoped check

Report unsupported guests or certificates explicitly. The tool takes Rattle source and its own build outputs
