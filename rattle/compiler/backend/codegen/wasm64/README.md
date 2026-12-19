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

`src/module.rt` builds the module sections in order: type (1), function (3), memory (5, memory64
limits flags `0x04`/`0x05`), global (6, mutable `i64` stack pointer initialized to the stack top),
export (7) and code (10). Function types are deduplicated. Locals are run-length encoded.

## Object and linker

`src/object.rt` writes a compilation unit as a `RWO64OB` v1 object: the wasm64 signatures of the
functions it defines and the functions it imports, each definition's locals and body bytes, and
every direct call site. A call site records the byte offset and length of the placeholder function
index and the callee's `ItemId`. Objects end with a 64-bit FNV-1a checksum; `decode_object`
refuses short, truncated, trailing, wrong-magic, wrong-checksum, malformed LEB128 and unknown
value-type inputs with explicit `ObjectError` variants.

`src/link.rt` joins objects into one memory64 module. It assigns each definition its final function
index, rejects duplicate definitions, undefined imports and imports whose parameters or results
differ from the definition (`Stale`), resolves exports and call sites, and re-encodes every call
index as LEB128 (so an index can grow when linking adds functions). Malformed call sites and
duplicate or memory-colliding export names are refused with `LinkError`. The resulting module is
assembled by `module::assemble_module` with the memory64 flags and stack global unchanged.

The driver does not call the object writer or linker yet.

## MIR coverage

`src/codegen.rt` lowers assignments, loads/stores, address-of, projections (fields, elements,
further offsets, unaligned), scalar and fixed locals, struct construction and extraction, direct
calls (including aggregate arguments, hidden results and calls within the module), conditionals,
blocks, loops, exits, switches, returns, traps (`Abort`/`Unreachable`), scalar unary and binary
operations, casts and bitcasts, `select`, `black_box`, `transmute`, size/alignment queries, and
constants.

Strict integer arithmetic emits overflow checks and traps on overflow, matching the interpreter's
fault behavior. Wrapping arithmetic wraps. Saturating integer arithmetic, vectors, bulk memory
operations, witnesses, coroutine labels, `WithStorage`, multi-variant enum construction,
generics with unresolved layouts, fn pointers and most intrinsics are refused with
`Refusal::Unsupported` rather than miscompiled.

## Tests

```sh
bazel --output_base=<base> test --define checked=off \
  //compiler/backend/codegen/wasm64:wasm64_backend_tests_run
```

The unit tests check LEB128 encoding, ABI scalar and aggregate layouts, function signatures and
passing classes, the exact lowering of the `add` function, memory64 module sections and exports,
internal calls, switch lowerings, strict overflow checks and explicit refusals. Object tests cover
round trips, single-bit damage at every byte, truncation at every length and each decoder error.
Link tests cover cross-object call relocation in both object orders, longer LEB128 call indices,
exports and memory64 sections, and each `LinkError` variant.
