# rattle-wasm

A WebAssembly backend for [Rattle](https://github.com/anthropics/rattle), started outside the Rattle project.
Unofficial, not affiliated with or endorsed by Anthropic.

**What works today.** Design and code only; not yet built: the compiler bootstrap is still running.

The generator's source is written for Rattle's Rust dialect and no Rattle compiler has compiled it yet. What
has been run:

- The same source, built by `cargo` against stand-ins for upstream's `mir` and `layout` crates (`shim/`),
  passes the tests in `tests/`. Each test builds MIR by hand, emits a module, checks it with
  `wasm-tools validate` and runs it under Node.
- The JS host (`host/`) runs hand-written `.wat` modules that follow the ABI (`tests/abi/`), under Node
  and, through the page in `web/`, in headless Chromium driven by Playwright (`tests/browser/`).

No Rattle program has been compiled to WebAssembly by this code yet.

**Proofs.** This backend is not verified. It does not need to be: Rattle's proofs of a program's contracts
and memory safety are stated over MIR and remain true of the program; what a new backend lacks is the
backend-correctness theorem that links MIR to the emitted code.

## Support matrix

"Host test" means a test in `tests/` that runs the emitted module under Node, with the generator built by
cargo against the stand-ins. "Real compiler" means a program compiled by Rattle itself and run. A construct
marked "trap" compiles to a call of the `rattle.trap` import with a message, and the build report lists it.

| MIR | Lowering | Host test | Real compiler |
|---|---|---|---|
| Integers of 8 to 64 bits: arithmetic in every mode, shifts, rotates, comparisons, bit counts, byte swap | written | yes | no |
| Integers of 128 bits: add, subtract, multiply, unsigned divide, shifts, bit operators, comparisons, casts to and from smaller integers | written | yes | no |
| Integers of 128 bits: signed divide, saturating arithmetic, casts from floats | trap | no | no |
| `BitDeposit`, `BitExtract`, `CarrylessMul`, `ReverseBits` | trap | no | no |
| Floats: arithmetic, comparisons, rounding to a whole number in each direction, casts, remainder through an import | written | yes | no |
| `MulAdd` | written, as a multiply and an add that are not fused, so the last bit can differ | yes, with exact operands | no |
| Locals, `Cond`, `Switch`, `Block`, `Loop`, `Exit`, `Return` | written | yes | no |
| Calls, calls through a function pointer | written | yes | no |
| Structs, enums, arrays through linear memory with upstream's layouts (`Construct`, `Extract`, `VariantOf`, places, `Load`, `Store`) | written | yes | no |
| `WithStorage`, `AddressOf`, pointer intrinsics | written | yes | no |
| Statics, thread-locals (one block each, for the one thread) and constant data | written | yes | no |
| Arguments and environment variables, written by the host before the program starts | written | yes | no |
| Bulk copies, fills and comparisons of bytes | written | yes | no |
| Overflowing and widening arithmetic (`Intrinsic::Wide`) | written | yes | no |
| Funnel shifts of 8 to 64 bits, `Select`, `Transmute`, `Repeat` | written | yes | no |
| Generic functions, by one copy for each list of type arguments | written | yes | no |
| `dyn`: method calls, `IsSame` and `WithWitness` through tables that list every witness of the program | written | yes | no |
| `dyn`: sizes, alignments, constants and parts read from a table | written | yes | no |
| Page mapping on `memory.grow` (a block is reused only if it is the last one mapped) | written | yes | no |
| `Abort` as the `rattle.abort` import, stack overflow as an abort | written | yes | no |
| System calls as imports | written | `write`, `read`, `clock_gettime`, `nanosleep`, `getrandom` | no |
| Atomics, as plain loads and stores for the one thread | written | yes | no |
| Threads: `Spawn` answers that no thread started, a `Wait` with no timeout that would block traps | written | no | no |
| SIMD (`Statement::Vector`), as scalar code over the lanes: `EachLane`, `AllOnesIf`, `LaneIndices`, `Select`, `Fold`, `GetLane`, `SetLane`, the shuffles, `ToBools`, `ToBitmask`, arrays, masked loads and stores | written | yes, except `Gather`, `Scatter` and `Reinterpret` | no |
| SIMD: the SHA-256 operations | trap | yes | no |
| Coroutines (`Entry::Resume`) | trap | no | no |
| Foreign functions (`IndirectC`, `CFunctionPointer`) | trap | no | no |

The JS host provides `write`, `read`, `report`, `clock_gettime`, `nanosleep`, `clock_nanosleep`, `poll`,
`ppoll`, `getrandom`, `exit_group`, `exit`, `ioctl_tiocgwinsz`, `ioctl_tcgets`, `ioctl_fionread`,
`ioctl_fionbio`, `fcntl_getfl`, `sched_yield`, `sched_getaffinity` (one processor), `getpid` and `gettid`. Any other system call that a program
imports returns `-ENOSYS` and is named once on standard error. Files and sockets are not provided.

## Build and try

Today, on a machine with a Rust toolchain, Node 20 or later and
[wasm-tools](https://github.com/bytecodealliance/wasm-tools):

```
cargo test
```

The hand-written modules need [wabt](https://github.com/WebAssembly/wabt):

```
wat2wasm tests/abi/hello.wat -o /tmp/hello.wasm
node host/node.mjs /tmp/hello.wasm
```

The page runs a module in a worker and draws its terminal output on a canvas. It needs cross-origin
isolation, which the small server here provides:

```
node host/serve.mjs            # then open http://127.0.0.1:8377/web/?wasm=PATH&cols=80&rows=24
                               # more of the query: arg=WORD, env=NAME=VALUE, stdin=nowait, font=16
npm install && npx playwright install chromium
npm run test:browser
```

Building with the Rattle compiler, and compiling a Rattle program, are described in
[docs/BUILDING.md](docs/BUILDING.md). Those steps have not been run yet.

## Where things are

| Path | What it has |
|---|---|
| `src/` | The generator: MIR in, a WebAssembly module out. `src/wasm/` writes the binary format |
| `shim/` | Stand-ins for upstream's `base`, `limits`, `mir` and `layout` crates, for cargo only |
| `host/` | The JS host: the imports, a Node runner, a worker, a canvas terminal, a server that sets the isolation headers |
| `web/` | The page |
| `scripts/` | Building the tool with Rattle, writing a program's MIR, and differential runs; none has been run yet |
| `tests/` | Tests that build MIR by hand; `tests/abi/` has hand-written modules for the host; `tests/browser/` drives the page |
| `docs/DESIGN.md` | The shape of the project, the ABI, the memory model, control flow, generics, system calls |
| `docs/TESTING.md` | The tests that exist and the plan for differential tests against upstream's interpreter |
| `CONTRIBUTING.md` | How to change the code and what a change needs |

Open tasks are in the [issues](../../issues).

## License

Apache-2.0, as Rattle. See `LICENSE` and `NOTICE`.
