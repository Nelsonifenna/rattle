# Contributing

The issues list tasks that are meant to be picked up without asking first. Each says where the code is, how
to test the change and how large it is. Comment on an issue when you start, so two people do not do it twice.

## What a change needs

- `cargo test` passes. It needs a Rust toolchain, Node 20 or later and `wasm-tools` on the `PATH`.
- A test in `tests/` for any MIR construct whose lowering you add or change. A test builds MIR with the
  buffers of the `mir` crate (`BodyBuf`, `TermBuf`, `ArmBuf`), as upstream's own tests do, and checks what the
  module does when it runs. `tests/support/mod.rs` has the helpers.
- The support matrix in `README.md` stays true. A row says "yes" under "Host test" only if a test runs that
  construct, and under "Real compiler" only if a program compiled by Rattle ran it.
- No claim in a document that was not checked by running something. Say what was run.

## The source is read by two compilers

`src/` is compiled by Rattle, as Rust-dialect source against upstream's crates, and by cargo, against the
stand-ins in `shim/`. Write the subset both accept:

- No closures, no trait objects, no iterator adaptors. Loops are `while` loops or `for` over a `List`, a
  `Body` or a slice.
- `Vec`, `HashMap`, `String`, `format!`, `Option`, `Result` and `match`.
- Upstream's MIR types do not implement `Clone` (only `List`, `Body` and `Constants` do), so take them by
  reference.
- Use only functions of `mir`, `layout`, `base` and `limits` that upstream has. If the stand-in lacks one,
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
