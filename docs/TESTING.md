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

**Rattle programs** (`tests/rattle/NAME/main.rs`). Small programs in Rattle's Rust dialect, each about one
part of the support matrix. They are compiled by Rattle and compared with upstream's interpreter by
`scripts/differential.sh`, below. They need a built upstream tree.

**The game in the page** (`tests/browser/game.test.mjs`). Skipped unless `target/web/lanternwold.wasm`
exists; [BUILDING.md](BUILDING.md) says how to make it.

## Differential tests against the interpreter

Upstream's interpreter (`rattle interpret`) reads the same MIR files as this tool and is the definition of
what a program does. `scripts/differential.sh WORK PROGRAM_DIR...` does this for each program:

1. Writes MIR for the library crates once, and for the program, with `rattle mir`.
2. Runs `rattle interpret` on those files, keeping standard output and the outcome.
3. Runs `rattle-wasm` on the same files, then `node host/node.mjs` with an empty standard input.
4. Compares standard output byte for byte, and the status: the value that `main` returns, or 132 for an
   abort.

It prints one line for each program: `same`, `differs`, `trapped: REASON` (the program ran into a statement
that was compiled to a trap), `did not compile: REASON`, `no MIR: REASON` or `no root file`. It also merges
the census of the programs that came out the same into `WORK/census.tsv`.

```
export TREE=... STAGE=... RATTLE=... TOOL=out/rattle-wasm       # as in BUILDING.md
scripts/differential.sh work/first $TREE/tests/first_programs/*/
scripts/differential.sh work/programs $TREE/tests/programs/*/
scripts/differential.sh work/own tests/rattle/*/
```

Results on 19 December 2026, at the commit that moved small aggregates to locals; the three runs take 40 seconds:

| Programs | Same | Not the same |
|---|---|---|
| upstream's `tests/first_programs` | 26 of 26, six of them ending in a panic; each also equals its `expected.txt` | none |
| `tests/rattle` | 10 of 10, one ending in a panic and one in a stack overflow | none |
| upstream's `tests/programs` | 16 of 58: `allowing`, `asm_identity`, `assembly`, `cat`, `ended`, `head`, `hello`, `importing`, `linear`, `macros`, `operations`, `reports`, `showing`, `steps`, `text`, `triples` | 42, listed below |

The 42 of `tests/programs`:

| Outcome | Programs | Why |
|---|---|---|
| aborts where the interpreter returns | `cells`, `counter`, `dekker`, `endless`, `forks`, `local`, `migrating`, `printers`, `tied` | They start threads. `Spawn` answers that no thread started, and the library aborts |
| the host has no such system call | `cp`, `reopen`, `replace`, `save` | They open files. The interpreter cannot run them either |
| trapped | `blocks`, `cancel` | Coroutines |
| no MIR | `assuming`, `bare`, `boxes`, `chosen`, `noting`, `quadratic`, `writers` | They use a second crate that the script does not build |
| no root file | `allocator`, `by_hand`, `destructors`, `families`, `feeding`, `impl_trait`, `inputs`, `keyed`, `later`, `lending`, `levels`, `linux`, `mutex`, `orders`, `owner`, `queue`, `separate`, `set`, `shapes`, `vec` | The folder holds several programs or variants, and the script looks for one root |

One bug of the generator was found by a program and fixed with a test: `tests/rattle/integers` showed that
a saturating product of signed 64-bit integers was refused. Upstream's programs found none. Before any
program was compiled, two reviews of the lowering against the interpreter's source had found four wrong
values (saturating signed division and absolute value of the least integer, bit counts of 128-bit integers,
the alignment of frames that hold 32- or 64-byte vectors).

What these runs do not cover:

- The executable that upstream's own backend makes is not compared. A difference between it and the
  interpreter would be upstream's business.
- No program here reads arguments, the environment, the clock or random bytes, since the interpreter's
  answers to those cannot be compared. The game reads all but random bytes.
- [census.tsv](census.tsv) lists what was lowered in the 53 programs that ran right (52 here and the game):
  construct, times lowered, number of programs. A construct that is not in it has been run only by the
  host tests, with the generator built by cargo.

## The game as a test

`lanternwold --hashes --script reel --size 64x36 --samples 1 --threads 1` renders 449 frames of a fixed
flight and prints a hash of each and of all. The game's repository pins the last line,
`frames 449 combined 7d14545183a052c7`, for its builds by rustc on two platforms, and the module made here
prints the same line under Node. That run does floating-point rendering, hashing, formatting and
allocation for five seconds, and no thread, file or clock takes part in it.

## Optimized modules and speed

The generator does no optimization: every aggregate goes through the frame in linear memory, nothing is
inlined, and each generic function is copied as written. `scripts/optimize.sh IN.wasm OUT.wasm [LEVEL]` runs
Binaryen's `wasm-opt` (default `-O2`) with the features the modules use (bulk memory, saturating
float-to-integer, sign extension, multi-value).

What was run, with `wasm-opt` version 134:

- The 200 modules that `cargo test` leaves in `target/cases/`: at `-O3` 199 exit with the same status and
  print the same as the original, and together they shrink from 268 KB to 65 KB. The one that differs
  returns a number computed from its own file name.
- The game: 783 KB becomes 277 KB at `-O3`, and both print the pinned
  `frames 449 combined 7d14545183a052c7`.

The game's own benchmark, `--bench 120 --script reel --size 160x90 --threads 1 --samples 1`, on one machine
(AMD EPYC 7B13, Node 22.12, other work running on it), mean time to render a frame:

| Build | Mean per frame |
|---|---|
| this tool before 19 December, as emitted | 51 to 60 ms over three runs |
| this tool before 19 December, then `wasm-opt -O3` | 46 ms |
| this tool, as emitted | 23 to 25 ms over four runs |
| this tool, then `wasm-opt -O3` | 12 to 15 ms over seven runs |
| upstream's x86-64 backend, `--baseline` objects from stage 1 of the bootstrap | 120 ms |
| upstream's x86-64 backend, dev build | 6.8 and 8.2 ms in two runs |
| upstream's x86-64 backend, `-O3` | 4.8 ms |

So the optimized module is about nine times faster than upstream's baseline code and about three times
slower than its optimized code. In Chrome 159 on an Apple M4 Max laptop with other work running, the same
benchmark took 28 ms a frame before and 10 ms after (best of four runs each, `tests/browser/bench.mjs`).

The change of 19 December keeps small aggregates in wasm locals, passes them as several values, stops
copying a parameter that the callee does not assign, and keeps the pair of a checked operation in locals
([DESIGN.md](DESIGN.md), section 3 and "Calls"). A profile before it showed over half of the frame time
in small library functions (`Vec::deref`, `slice::from_raw_parts_mut`, `check_bound`, the operators of a
vector of three floats) that moved 12-byte and 16-byte values through the stack in memory. Wider inlining
in `wasm-opt` alone gave 7 percent. The game's ray caster has no vector statements in MIR, so `v128`
would change nothing there. The three x86-64 executables were built by the game's author with upstream's compilers, not
here.
