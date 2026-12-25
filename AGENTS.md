# Working with this repository

Rattle is a Rust-like language whose contracts and proofs are written in AnTT, a proof assistant. Neither is Rust, Lean or Agda, so read the matching skill before you write any.

| To write | Read |
|---|---|
| Rattle code, contracts or proofs (`.rt` files, `specs/`, `proofs/`) | [skills/rattle/SKILL.md](skills/rattle/SKILL.md), then the one below |
| AnTT definitions or proofs (`.antt` files) | [skills/antt/SKILL.md](skills/antt/SKILL.md) |

For Tolk contracts and Acton traces, start with the [rattle-tolk skill](skills/rattle-tolk/SKILL.md) and use the compiler pinned by the driver

For Rust contracts on NEAR or Acki Nacki, start with the [rattle-contract skill](skills/rattle-contract/SKILL.md) and check the evidence scope

For WebAssembly, start with the [rattle-wasm skill](skills/rattle-wasm/SKILL.md) to choose the host, build profile and checks

Follow the [project setup](docs/llms.txt) for the release pin and prebuilt tools

Only [build the toolchain from source](rattle/README.md#building-from-source) on request and check for `rattle/build/rattle` first as a full bootstrap takes hours
