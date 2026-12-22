# Checking the zlib WebAssembly exports against MIR

The proposed checker answers one question about a delivered `zip.wasm`:
does each exported function return the result of its MIR body and leave
the expected bytes in memory? This design extends the existing proofs to
the codec. The compiler still builds it with `--unproved`.

## What acceptance means

For each requested export, assume the arguments and starting store satisfy
the wrapper's preconditions. For every returning MIR run with the placement
and allocation choices below, exhibit a Wasm `Invocation` with the same
result and related final store. The input bytes stay unchanged, the output
bytes agree with MIR, and the stack pointer returns to its initial value.

This direction of simulation leaves open whether every possible Wasm
execution agrees with MIR. It says nothing about faults or aborts. For
example, `core::zeros` aborts when allocation returns null. Proving that
the Wasm traps there needs an outcome beyond the returning runs described
by `Ends` and `Invocation`. The invariant between calls is separate work.

## Check the delivered bytes

Give a Rattle checker with a proved contract the compiler's packed MIR
functions, declarations, requested export map and final module bytes.
The trust boundary includes the compiler's quotation of MIR. Hand-written
MIR fixtures alone cannot establish which program the compiler received.

1. Decode and validate the entire module through [`tools/wasm`](../../tools/wasm/proofs/Bridge.antt)
   and its `decodes-of` theorem. Resolve the requested names to wrappers.
2. Follow direct calls from each wrapper. Check each instance (function ID
   and concrete generic arguments) against its index, parameter types and
   result types. Check the emitter's suggested layouts and indices. Require
   a derivation for every body in the table, including recursive callees.
3. Extend the call rule in [`Emits`](src/Rules.antt) and the table in
   [`Linking`](src/Linking.antt) to carry concrete generic arguments.
   Both currently assume `generic_args = []`. For a call such as
   [`zeros<T>`](../../examples/zlib/deflate/src/lib.rt), resolve `T` in the
   caller's context. Use those same arguments to look up the Wasm index and
   build the callee's MIR context with `context_of`.
4. Derive `Emits` for each body and compose the simulations with `Linking`.
   Reject missing instances, unsupported statements and unmatched instructions.

Track field layouts and `i32` and `i64` types across arguments, locals and
multiple results. The codec needs 16- and 32-bit accesses, wide arithmetic,
casts, bit operations and arithmetic with retained or elided overflow
checks. Each nested `if` in a `switch` adds a label when resolving branch
depths. For `memory.copy`, relate the destination to the source bytes
before the write.

## Memory during one call

Use a single relation for stack, host buffers and heap. The
[emitter](../../compiler/cli/rattle/src/build/wasm/memory.rt) partitions
linear memory as follows:

| Region | Rule |
| --- | --- |
| Stack | Global 0 starts at 16 MiB. Place frames according to [`Placed`](src/Runs.antt), with eight-byte rounding and a 64-byte guard. |
| Host buffers | Each starts at or above 16 MiB and ends within both current memory and 80 MiB. Two nonempty buffers must be disjoint. Empty buffers may share an address. |
| Heap | The wrapper resets global 1 to page 1280 (80 MiB), even if memory is smaller. The limit is 8192 pages (512 MiB). |

Model the input and output as separate MIR blocks with matching pointer
provenance and initial bytes. The input is read-only. Assume the host
meets the buffer bounds and aliasing checks.

For a successful `map_pages`, place the MIR block at the current heap
cursor in bytes. Advance by the requested size rounded up to 64 KiB pages.
Grow memory only when needed. Zero the requested bytes even when reusing
dirty memory. Match a null result only for a rejected size, exceeding the
limit or a refused `memory.grow`. A valid request that fits in existing
memory cannot fail arbitrarily.

## Acceptance tests

Start with `compress_bound` in the [full browser build](../../examples/zlib/browser/build.mjs).
Building it alone omits the heap reset. In a 33,103-byte build, 93 bodies
and four wrappers gave these direct-call closures. Resolve the indices
afresh for each build.

| Export | Wrapper index in this build | Reachable functions including wrapper |
| --- | ---: | ---: |
| `compress_bound` | 94 | 3 |
| `decompress` | 96 | 24 |
| `compress_level` | 95 | 84 |
| `compress` | 93 | 85 |

For `compress_bound`, check the reset, the call through body 1 to body 4,
unsigned division by 65535, checked multiplication and checked addition.
Change the multiplier in [`stored_size`](../../examples/zlib/zip/src/bound.rt)
from 5 to 4 in the binary while keeping MIR fixed. Both modules instantiate,
but the result at input 0 changes from 11 to 10 and at 65535 from 65551 to
65549. Require rejection of this mutation and a changed heap reset.

Then check `decompress`, `compress_level` and `compress`. Exercise dirty
page reuse, growth, refusal and the memory limit. Reject a wrong callee,
wrong branch depth and reversed copy operands. Completion requires all
four exports checked together against the same module and MIR.
