# Testing

## What exists

**Generator tests** (`tests/*.rs`, run by `cargo test`). Each builds a small program as MIR by hand with the
`mir` crate's buffers, compiles it with the generator built against the stand-ins in `shim/`, checks the
module with `wasm-tools validate`, runs it with `node host/node.mjs` and compares the exit status and the
output. The modules are kept in `target/cases/` for inspection with `wasm-tools print`.

These tests check the generator against what the test's author expects the MIR to mean. They do not check
the stand-ins against upstream, and they do not check upstream's lowering of source to MIR.

**Stand-in tests** (`shim/layout/tests`). They check the stand-in layout engine against layouts written
down by hand.

**Host tests** (`tests/abi/*.wat`). Hand-written modules that import what the ABI names. They are run with
`wat2wasm` and `node host/node.mjs`.

**Page tests** (`tests/browser/page.test.mjs`, run by `npm run test:browser`). Playwright opens the page in
headless Chromium with the hand-written modules and checks the text on the terminal, the colour of a cell
and of a pixel of the canvas, a `poll` that times out, keys, and the exit status.

## The plan for differential tests

Not run yet: it needs a built `rattle`.

For each program P in upstream's `tests/first_programs` (26 programs, each with an `expected.txt`) and the
simple ones in `tests/programs`:

1. Write MIR for the library crates once, and for P: `rattle mir` for each crate, as in upstream's
   `bootstrap/steps.sh`.
2. Reference: `rattle interpret` on those files, keeping standard output and the outcome.
3. Second reference: the x86-64 executable from `rattle build`, keeping standard output and the exit status.
4. Subject: `rattle-wasm` on the same files, then `node host/node.mjs`, keeping the same.
5. Compare standard output byte for byte, and the status. A panic is status 132 from the executable and
   from the Node runner.

A difference between 2 and 3 is upstream's business. A difference between 2 and 4 is a bug here.
`scripts/differential.sh` does steps 1, 2, 4 and 5 and prints one line for each program: its name and
`same`, `differs`, `trapped: REASON` or `did not compile: REASON`. It has been checked for syntax only.
Step 3 is not in it yet.

None of the 26 first programs reads standard input, arguments or files, and six end in a panic, which
covers the abort path. Programs that print addresses or times cannot be compared and are skipped by name.

The build report of each program is also kept. A statement compiled to a trap is not a failure by itself,
but a program that runs into one is counted as one.

## Optimized modules

The generator does no optimization. `scripts/optimize.sh IN.wasm OUT.wasm` runs Binaryen's `wasm-opt -O2`
with the features the modules use (bulk memory, saturating float-to-integer, sign extension, multi-value).
It was run once, with `wasm-opt` version 134, on the 194 modules that `cargo test` leaves in
`target/cases/`: each optimized module exits with the same status as the original, and together they shrink
from 263 KB to 61 KB. Speed has not been measured.
