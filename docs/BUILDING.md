# Building with the Rattle compiler

Not run yet. This page is the plan, and it will be replaced by the commands that worked.

rattle-wasm is one Rattle crate in the Rust dialect: `src/lib.rs` and its modules, with `src/main.rs` as the
entry of the command-line tool. It needs a built upstream tree, because it links against the object files
of upstream's own crates:

| Crate | Why |
|---|---|
| `cli` | `disk::read_with_limits` reads a `.rtm` file |
| `codegen` | `Unit`, what a `.rtm` file holds |
| `mir_library` | `Foreign`, the other half of a `.rtm` file |
| `mir`, `layout`, `base`, `limits` | MIR and the layouts |
| `core`, `os`, `access`, `heap`, `global`, `alloc`, `std` | The library |

The steps follow the `compile` function of upstream's `bootstrap/steps.sh`, with STAGE a stage directory of
a finished bootstrap:

1. `rattle interface` and `rattle codegen-interface` on the crate, naming each dependency's `.interface`
   and `.codegen-interface` from STAGE.
2. `rattle object --baseline` on the crate.
3. `rattle link --unproved` with the crate's object and the objects of its dependency closure from STAGE.

The tool must be built from the same source tree as the `rattle` whose `.rtm` files it reads: the header of
a file carries a hash of the sources.

To compile a program: `rattle mir` for every crate of the program and of the library, then
`rattle-wasm --output program.wasm FILE.rtm ...`.
