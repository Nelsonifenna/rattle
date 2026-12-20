# wasm64 backend

This crate emits a wasm64 (memory64) WebAssembly module for `BuildTarget::Wasm64Wasi`.
It is a native backend: it lowers MIR functions to WebAssembly instructions, not to an
interpreter.

## ABI

- Linear memory holds the stack and all aggregates.
- Pointers, `usize`, `isize` and references are 64-bit addresses (`i64` in wasm).
- Scalars up to 64 bits (booleans, integers, floats, pointers) cross function boundaries as
  one wasm value: `i64` for booleans and integers (narrow integers are kept canonically
  extended in the `i64`), `f32` and `f64` for floats.
- Values wider than 64 bits (128-bit integers) and aggregates live in linear memory and cross
  function boundaries by `i64` address. Aggregate parameters are copied into the callee frame;
  aggregate results use an extra hidden `i64` result pointer after the declared parameters.
- Each function has a stack frame in linear memory growing down from the mutable `i64` global
  `0` (the stack pointer). Scalar and fixed locals have aligned homes in the frame.

Layouts come from `compiler/backend/abi/layout`; `src/abi.rt` maps MIR types to the ABI classes
above and encodes the wasm function type. The layouts are the 64-bit little-endian layouts, with
pointer size 8 and alignment 8.

## Module

`src/module.rt` builds the module sections in order: type (1), import (2, only when there are host
imports), function (3), memory (5, memory64 limits flags `0x04`/`0x05`), global (6, mutable `i64`
stack pointer initialized to the stack top), export (7) and code (10). Imported host functions come
first in the function index space, then defined functions. Function types are deduplicated. Locals
are run-length encoded. Host imports are the only place an `i32` value type appears; the module
itself uses `i64` for pointers and 64-bit values.

## Object and linker

`src/object.rt` writes a compilation unit as a `RWO64OB` v1 object: the wasm64 signatures of the
functions it defines and the functions it imports, each definition's locals and body bytes, and
every direct call site. A call site records the byte offset and length of the placeholder function
index and the callee's `ItemId`. Objects end with a 64-bit FNV-1a checksum; `decode_object`
refuses short, truncated, trailing, wrong-magic, wrong-checksum, malformed LEB128 and unknown
value-type inputs with explicit `ObjectError` variants.

`src/link.rt` joins objects into one memory64 module. It assigns imported host functions the first
function indices and each definition the next, rejects duplicate definitions, undefined imports,
duplicate host imports (`Duplicate`) and imports whose parameters or results differ from the
definition or host import (`Stale`), resolves exports and call sites, and re-encodes every call
index as LEB128 (so an index can grow when linking adds functions). `link_with_host` takes the
module's `HostImport`s and emits the import section; `link` is the same with no host imports.
Malformed call sites and duplicate or memory-colliding export names are refused with `LinkError`.
The resulting module is assembled by `module::assemble_module_with_imports` with the memory64 flags
and stack global unchanged.

The driver does not call the object writer or linker yet.

## Runtime and test runner

`src/runtime.rt` is the wasm64 runtime object. It imports the program's `main` as `[] -> [i64]` and
WASI's `proc_exit` as `[i32] -> []`, and defines `_start`, `_panic` and `_overflow`. `_start` calls
`main` and passes its returned status to `proc_exit`. `_panic` traps with `unreachable`; `_overflow`
and the strict arithmetic checks emit an out-of-bounds `i64.load` from address `-1`, which faults
as a memory trap. `host_imports` names the WASI `proc_exit` host import and `start_export` names
`_start`. `options` exports the module's linear memory, as a WASI command requires, with a 64 KiB
stack.

`bazel/run_tests.sh` runs a harness whose name ends in `.wasm` with `wasmtime run` (using `$WASMTIME`,
or `wasmtime` when unset), and maps a wasm trap to the exit status the x86 runner expects:
`unreachable` becomes 132 (panicked), and every other wasm trap, such as an out-of-bounds memory
access, an integer divide by zero or an exhausted call stack, becomes 133 (ran out of room). The
`rattle_test` rule passes the pinned wasmtime executable as `WASMTIME` to every test wrapper.

## MIR coverage

`src/codegen.rt` lowers assignments, loads/stores, address-of, projections (fields, elements,
further offsets, unaligned), scalar and fixed locals, struct construction and extraction, direct
calls (including aggregate arguments, hidden results and calls within the module), conditionals,
blocks, loops, exits, switches, returns, traps (`Abort`/`Unreachable`), scalar unary and binary
operations, casts and bitcasts, `select`, `black_box`, `transmute`, size/alignment queries, and
constants.

Strict integer arithmetic emits overflow checks and traps on overflow through an out-of-bounds
memory load, matching the interpreter's fault behavior and the runner's status 133. A user abort
emits `unreachable` and traps with status 132. Wrapping arithmetic wraps. Saturating integer
arithmetic, vectors, bulk memory
operations, witnesses, coroutine labels, `WithStorage`, multi-variant enum construction,
generics with unresolved layouts, fn pointers and most intrinsics are refused with
`Refusal::Unsupported` rather than miscompiled.

## Tests

```sh
bazel --output_base=<base> test --define checked=off \
  //compiler/backend/codegen/wasm64:wasm64_backend_tests_run \
  //tests/runner/wasm:wasm_test
```

The unit tests check LEB128 encoding, ABI scalar and aggregate layouts, function signatures and
passing classes, the exact lowering of the `add` function, memory64 module sections and exports,
internal calls, switch lowerings, strict overflow checks, panic and overflow trap bytes, the runtime
object's entry and trap routines, host import signatures and explicit refusals. Object tests cover
round trips, single-bit damage at every byte, truncation at every length and each decoder error.
Link tests cover cross-object call relocation in both object orders, longer LEB128 call indices,
exports and memory64 sections, host import linking and each `LinkError` variant. The runner test
links wasm64 fixtures with the runtime and runs them under wasmtime: a returning `main` succeeds,
a panic traps with status 132, and overflow, division by zero and stack exhaustion trap with status
133.
