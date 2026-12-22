# Call a Rattle function from JavaScript

The example prints `42 7`. The host calls `twice(21)` and swaps the two fields of a pair

Declare each import in [ffi.json](ffi.json). Return exactly those names from [the factory](ffi.mjs) as own data properties holding functions. Extra keys, getters, inherited-only bindings and missing functions stop the run with `ffi-binding-error` before the guest starts

The inspector compares WASM parameter and result types with the declarations. JavaScript arity cannot establish the ABI

| Value | Host operation |
|---|---|
| `Pair` | Read two `i64` fields as BigInts in declaration order and return the swapped fields as an array |
| [Guest pointer](../ffi-pointer/ffi.mjs) | Check the full unsigned address and width against the current buffer before converting to Number. Read the word in little-endian order |
| Callback | Read the eight-byte table index from guest memory. Check the index against `guest.callbacks.length` and call the entry only if it holds a function |

Read the buffer again after memory growth. A saved view can become invalid

Review the adapter as trusted Node.js code. It can access files, the network and the process environment. The function can still trap or return a value of the wrong shape
