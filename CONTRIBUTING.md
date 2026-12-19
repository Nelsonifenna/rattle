# Contributing

The issues list tasks that are meant to be picked up without asking first. Each says where the code is, how
to test the change and how large it is. Comment on an issue when you start, so two people do not do it twice.

## Getting started in ten minutes

On x86-64 Linux with AVX2, with `git`, `curl`, `zstd` and Node 20 or later. No Rust toolchain and no
bootstrap of the compiler is needed: the tool is compiled by Rattle.

```sh
curl -fsSL https://raw.githubusercontent.com/mikamika06/rattleup/main/install.sh | sh
git clone --filter=blob:none --no-checkout https://github.com/anthropics/rattle upstream
git -C upstream checkout 3237c1496bb7566637d2bacf51c67d8c984d4e56
git clone https://github.com/mikamika06/rattle-wasm
cd rattle-wasm
export TREE=$PWD/../upstream/rattle STAGE=$PWD/work/stage RATTLE=$HOME/.rattle/bin/rattle
scripts/stage.sh $HOME/.rattle work/stage
scripts/build-with-rattle.sh work/tool
TOOL=work/tool/rattle-wasm scripts/differential.sh work/first $TREE/tests/first_programs/*/
```

The first line installs the [released compiler](https://github.com/mikamika06/rattleup), an unofficial
build of upstream's commit `3237c1496`, into `~/.rattle`. The next two fetch upstream's sources at the same
commit, for the library and the tests (965 MB). `scripts/stage.sh` compiles the six crates of upstream's
compiler that the tool links against, `scripts/build-with-rattle.sh` compiles the tool, and the last line
compiles upstream's 26 first programs to WebAssembly, runs them under Node and compares each with
upstream's interpreter: 26 lines that say `same`. On the machine where this was tried, in a new folder, the
install took 47 seconds, the checkout 27 and the rest 38.

After a change to `src/`, the last two lines are the loop. `scripts/differential.sh work/own tests/rattle/*/`
runs this project's own programs, and any folder of `$TREE/tests` can be given the same way
([docs/TESTING.md](docs/TESTING.md) has the results for all of them). The tests that build MIR by hand
(`cargo test`) need a Rust toolchain instead and no Rattle compiler.

## What a change needs

- `cargo test` passes. It needs a Rust toolchain, Node 20 or later and `wasm-tools` on the `PATH`.
- A test in `tests/` for any MIR construct whose lowering you add or change. A test builds MIR with the
  buffers of the `mir` crate (`BodyBuf`, `TermBuf`, `ArmBuf`), as upstream's own tests do, and checks what the
  module does when it runs. `tests/support/mod.rs` has the helpers.
- The support matrix in `README.md` stays true. A row says "yes" under "Host test" only if a test runs that
  construct, and under "Real program" only if `docs/census.tsv` has it, which `scripts/differential.sh`
  writes from the programs that came out the same as the interpreter.
- No claim in a document that was not checked by running something. Say what was run.

If you have the released compiler (above), also build the tool with Rattle and rerun the differential tests
(`docs/TESTING.md`). The build takes half a second, the three standard runs two minutes and upstream's
other test folders twenty. A change that only cargo has compiled is welcome too: say so in the pull
request, and someone with the compiler will run the rest.

## The source is read by two compilers

`src/` is compiled by Rattle, as Rust-dialect source against upstream's crates, and by cargo, against the
stand-ins in `shim/`. Write the subset both accept:

- No closures, no trait objects, no iterator adaptors. Loops are `while` loops or `for` over a `List`, a
  `Body` or a slice. Rattle accepts more than this (the programs in `tests/rattle/` use all three), but
  this is the subset that the whole of `src/` is written in and that Rattle compiled without a change.
- `Vec`, `HashMap`, `String`, `format!`, `Option`, `Result` and `match`.
- Upstream's MIR types do not implement `Clone` (only `List`, `Body` and `Constants` do), so take them by
  reference.
- In the generator use only functions of `mir`, `layout`, `base` and `limits` that upstream has. `src/main.rs`
  is compiled by Rattle alone and also uses `encoding` and `file_header`. If the stand-in lacks one,
  add it to `shim/` with upstream's signature.

A lowering that cannot handle a construct returns `Err` with a short reason. The statement then compiles to
a trap with that reason, and the build report lists it. Do not guess a meaning: the meaning of every MIR
construct is what upstream's interpreter (`compiler/interpreter`) does.

## Style

- The code has no comments. What needs explaining goes in `docs/DESIGN.md`.
- Names are whole words.
- Commit messages are in English, in the imperative, with a body when the reason is not obvious.

## Upstream

Rattle does not accept contributions, so nothing here is sent upstream. This project reads the `.rtm` files
that `rattle mir` writes and links against upstream's crates. When upstream changes the MIR or the layout
API, the fix is here: update `src/` and `shim/` together.
