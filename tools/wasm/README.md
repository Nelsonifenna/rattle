# Run a Rattle program as WebAssembly

Build a trusted, standalone `main.rt` on Linux x86-64 with AVX2 and run it offline with Node.js 24 and WABT (`wasm-objdump`)

The adapter is an experimental [alpha.3 candidate](../../spec/wasm.spec.md) and alpha.2 supplies the compiler and matching sources for this experiment

## Try the installed candidate

With the candidate on PATH, copy the [Counter](tests/counter/main.rt) into an empty directory as `main.rt`

```bash
rattle-wasm build
rattle-wasm run
```

The program accepts request 1, rejects its duplicate and accepts request 2

```text
request=1 accepted=true last=1 count=7
request=1 accepted=false last=1 count=7
request=2 accepted=true last=2 count=8
```

Change `self.last = q;` to `self.last = q + 1;` and repeat both commands

The interpreter, native executable and Node.js all exit successfully with the wrong first write, the [independent trace](tests/counter/expected.txt) expects `last=1` where each runner reports `last=2`

## Run the same program in a browser

Serve the generated `.rattle-wasm` directory on localhost or HTTPS and open `index.html`

The page checks the module digest, runs the program in a worker and shows stdout and the exit reason

For a program that spawns threads, use `rattle-wasm build --threads` and `rattle-wasm run --threads` or serve the bundle with both response headers

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The main worker and up to 16 child workers share one memory, a single output budget and a deadline

The engine has its own call stack limit, Chromium exhausted it at 6,000 nested calls in the [thread diagnostic](vendor/diagnostic/threads/main.rs)

The browser test runs 600 nested calls and checks the corresponding output, Node.js runs all 6,000

## Run without the JS host

With WABT and wazero on PATH, run the same Counter as a WASI Preview 1 command

```bash
rattle-wasm build --wasi
wazero run .rattle-wasm/program.wasi.wasm
```

The module imports only `fd_write` and `proc_exit`, the runtime controls output and time limits

The adapter rejects live floating point remainder calls and uses the first 12 bytes of the generator's reserved page for the write request

## Call a host function

Copy the three files from [the FFI example](tests/ffi/) to an empty directory

```bash
rattle-wasm build --ffi
rattle-wasm run --ffi
```

Rattle passes 21 and a callback to JS, the callback doubles the value and a second JS function swaps the fields of a pair

The program prints `42 7`

Declare each symbol and its WASM parameter and result types in `ffi.json`

The generator derives the import from the MIR forwarder, the driver checks it against the declarations and records both file digests

The default export of `ffi.mjs` receives an object with the guest memory and callback table available at call time

A callback in this example points to a little endian 64-bit table index in guest memory

Use only reviewed bindings, this module executes with Node.js privileges and can access resources outside the guest

The interface uses the generator's WASM calling convention and requires explicit JS bindings for native libraries

## Read the evidence

`build` writes ordinary MIR, `program.wasm`, the matched `host.mjs` and `build.json` in `.rattle-wasm`

`run` checks the source, stage, module, host and limits, uses the installed host and writes raw `stdout` and `run.json`

Read `reason` alongside `code` to distinguish a return, user abort, overflow, trap, timeout, output limit and host error

A build or bundle error exits with 2 before running the guest

By default the guest has one thread, an 8 MiB linear stack, at most 256 MiB of linear memory, a combined 1 MiB output budget and 10 seconds of execution

The default [host](host.mjs) counts diagnostic writes against that budget and returns only stdout, with no guest access to files, environment variables, sockets or WASI

The driver accepts one source file and rejects unsupported imports and generated fallback traps even on paths the example never takes

Use trusted code and a trusted local installation, the local hashes detect drift and cannot authenticate a replacement of both a file and its report

The [Linux compiler](../../rattle/docs/THREAT_MODEL.md) stays unchanged, linking the generator and the native control uses `--unproved` and the WASM translation has no correctness theorem

Every report retains `proof: unchecked`

The [AnTT proof](proofs/src/Lib.antt) shows that the model of the address guard preserves every in-range address and traps on the same out-of-range inputs

The connection to the [emitted instructions](vendor/src/operand.rs), the rest of the translation and the host semantics remain open

Publication stays blocked under the [five release requirements](../../spec/wasm.spec.md#required-for-alpha3)

## Reproduce the comparison

From the repository root with the [alpha.2 installation](../../docs/install) at its default prefix, Node.js 24, GNU tools and WABT including `wat2wasm`

```bash
set -euo pipefail
root=$PWD
work=$(mktemp -d)
bash tools/wasm/prepare.sh "$HOME/.local/share/rattle/1.0.0-alpha.2/source" "$work/stage"
bash tools/wasm/package.sh "$work/stage" "$work/assets"
mkdir "$work/installed" "$work/project"
tar -xzf "$work/assets/rattle-wasm-linux-x86_64.tar.gz" -C "$work/installed"
cp tools/wasm/tests/counter/main.rt "$work/project/"
cd "$work/project"
"$work/installed/bin/rattle-wasm" build
"$work/installed/bin/rattle-wasm" run
export RATTLE_WASM_STAGE="$work/installed/stage"
node --test "$root"/tools/wasm/tests/{counter/test,profile.test,threads.test,ffi.test,wasi.test}.mjs
node "$root/tools/wasm/tests/acceptance.mjs"
node --test "$root/tools/wasm/tests/results.test.mjs"
```

The [suite](tests/acceptance.mjs) checks the 26 reference outputs and declared stops, 13 diagnostics against [pilot observations](../../spec/wasm/pilot.tsv) and both Counter traces

In the default profile a passing diagnostic can mean an expected refusal, `floats` requests fused operations, `threads` requests threading and `generics` emits 1,925 fallback traps

## Upstream and local changes

[The upstream revision](https://github.com/mikamika06/rattle-wasm/tree/eddf482896cb6552ec5566c951a60f856d181f8c) supplies the [MIR generator](vendor/src/), [diagnostic programs](vendor/diagnostic/), [license](vendor/LICENSE) and [notices](vendor/NOTICE)

The [import commit](https://github.com/ever-guild/rattle/commit/58a120af35de65d6cb24e016f6ea9da997239cf4) keeps the upstream history as its second parent, including the original authors and commit IDs

Follow the original paths to review the generator and diagnostic changes before the import

```bash
git log eddf482896cb6552ec5566c951a60f856d181f8c -- src tests/rattle
git diff 58a120af3 HEAD -- tools/wasm/vendor
```

The [build script](prepare.sh) adapts the upstream crate order and builds the generator with Rattle from the matching source and compiler

Local changes check addresses before narrowing, bound page ranges and memory, and use an explicit unreachable instruction for a blocked single-thread wait so the trap import is reserved for unsupported lowering

The module hashes therefore differ from the unmodified pilot

The restricted Node host, binary inspection, comparison against independent expectations, packaging and release checks live in this repository
