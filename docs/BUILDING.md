# Building with the Rattle compiler

Everything on this page was run on 18 December 2026 on x86-64 Linux (Ubuntu 24.04), with the compiler that
upstream's `bootstrap.sh` leaves in `build/rattle` and the files it leaves in `build/stage5`.

## What the tool is built from

rattle-wasm is one Rattle crate in the Rust dialect: the modules in `src/`, with `src/main.rs` as the entry
of the command-line tool. Besides the library it uses six of upstream's crates, and links against their
object files and those of the crates below them:

| Crate | Why |
|---|---|
| `mir` | MIR |
| `layout` | Sizes, alignments, fields, tags |
| `base`, `limits` | Item ids, names, the limits that a MIR file carries |
| `encoding` | Decoding a MIR file |
| `file_header` | The first line of a MIR file |
| `core`, `os`, `access`, `heap`, `global`, `alloc`, `std` | The library |

That closure is 16 crates. It leaves out upstream's `cli`, `codegen` and `mir_library`, whose own closure is
most of the compiler: `src/main.rs` splits the header and the limits of a MIR file itself and decodes the
unit with `encoding`. It does not check the hash of the compiler's sources in the header, so a file from
another version of the compiler is reported as damaged, or read wrongly if its format happens to decode.
Build the tool from the same upstream tree as the `rattle` whose files it reads.

## Building the tool

```
export TREE=/path/to/rattle/rattle      # the folder that has compiler/, library/ and build/
export STAGE=$TREE/build/stage5         # NAME.interface, NAME.codegen-interface, NAME.object
export RATTLE=$TREE/build/rattle
scripts/build-with-rattle.sh out        # out/rattle-wasm
```

Without a bootstrap, the [released compiler](https://github.com/mikamika06/rattleup) and a checkout of
upstream's sources do the same: `scripts/stage.sh ~/.rattle work/stage` makes the stage directory from the
release's library files and compiles the six compiler crates into it, and `RATTLE` is
`~/.rattle/bin/rattle`. [CONTRIBUTING.md](../CONTRIBUTING.md) has that sequence whole, and
`scripts/release.sh WORK_DIR OUT_DIR VERSION` packs the tool, the library's MIR and the host into the
archive of a release, after `scripts/site.sh` has built and checked the game with them.

The script runs `rattle interface`, `rattle codegen-interface` and `rattle object --baseline` on
`src/main.rs`, then `rattle link --unproved` with the crate's object and the 16 objects of the closure, which
it finds through the `BUILD.bazel` files in `TREE`. No source of the tool had to change for Rattle.

Measured on one machine (AMD EPYC 7B13), each the middle of three runs:

| Step | Time |
|---|---|
| `scripts/build-with-rattle.sh` (8,000 lines) | 0.39 s |
| `scripts/mir.sh out library`, once for a compiler | 1.9 s |
| MIR of the game's three crates | 0.46 s |
| `rattle-wasm` on the game and the library | 0.20 s |
| The game's 449 pinned frames under Node | 5.1 s |

So the loop after a change to the generator is under a second to a new module of the game, and about
40 seconds to rerun every differential test in [TESTING.md](TESTING.md).

An earlier compiler of the bootstrap works too: stage 2's `rattle` with the library files that stage 1
wrote compiled and ran the first program here, at 75 seconds for the library's MIR.

## Compiling a program

```
scripts/mir.sh out library                        # out/core.rtm ... out/std.rtm
scripts/mir.sh out hello hello.rs                 # out/hello.rtm, and its interfaces
out/rattle-wasm --crate-name hello --output hello.wasm out/{core,os,access,global,alloc,heap,std,hello}.rtm
node host/node.mjs hello.wasm
```

`rattle-wasm` prints a report on standard error: the size, the number of functions, the system calls that
the module imports, and each statement that it compiled to a trap. `--census FILE` also writes how many
times each kind of MIR construct was lowered, `--show WORD` prints the MIR of each function whose name
has that word, as a tree of statements, and `--stack-size BYTES` sets the stack of the main thread, which
is 8 MiB otherwise.

A program of several crates is written crate by crate, each after the crates it uses, which are named
after its root. The crate named by `--crate-name` is the one that has `main`:

```
scripts/mir.sh out helper helper/src/lib.rs
scripts/mir.sh out app app/src/main.rs helper
out/rattle-wasm --crate-name app --output app.wasm out/{core,os,access,global,alloc,heap,std,helper,app}.rtm
```

## The game

[lanternwold](https://github.com/mikamika06/lanternwold) at commit `2547ba5`, with no change to its source:

```
git clone https://github.com/mikamika06/lanternwold game
scripts/mir.sh out cellindex game/cellindex/src/lib.rt
scripts/mir.sh out halfblock game/halfblock/src/lib.rs
scripts/mir.sh out wold game/wold/src/lib.rs cellindex halfblock
scripts/mir.sh out lanternwold game/lanternwold/src/main.rs halfblock wold
out/rattle-wasm --crate-name lanternwold --output lanternwold.wasm \
  out/{core,os,access,global,alloc,heap,std,cellindex,halfblock,wold,lanternwold}.rtm
```

The module is 676 KB and no statement in it is a trap. `scripts/site.sh` does all of this from the
released toolchain and adds `wasm-opt -O3 --always-inline-max-function-size=60`, which leaves 384 KB.
What was run:

```
node host/node.mjs lanternwold.wasm --hashes --script reel --size 64x36 --samples 1 --threads 1 | tail -1
# frames 449 combined 7d14545183a052c7      the value pinned in the game's docs/INTERFACES.md
node host/node.mjs lanternwold.wasm --hashes --script reel --size 64x36 --samples 1 --threads 4 | tail -1
# frames 449 combined 7d14545183a052c7      the same on four render threads

printf 'wwwwe' | node host/node.mjs --nowait lanternwold.wasm --single --raw --size 64x36 --frames 20 | wc -c
# 184640                                    20 frames of 16 + 64 x 36 x 4 bytes

node host/serve.mjs
# http://127.0.0.1:8377/web/?wasm=../lanternwold.wasm&arg=--single&stdin=nowait&cols=120&rows=40&font=14
```

With `--single` the game uses one thread, and `stdin=nowait` (and `--nowait` under Node) makes a read of
standard input with nothing waiting return 0 at once, which that mode expects. Without `--single` it
reads keys on a second thread and renders on as many as `--threads` says; the play page in `web/play`
runs it that way. In headless Chromium on an Apple M4 Max the terminal page showed 27 frames a second at
120 by 40 cells with an earlier build, moved the view on `w` and the left arrow, and ended with status 0
on Escape. `tests/browser/game.test.mjs` repeats that when
`target/web/lanternwold.wasm` exists.
