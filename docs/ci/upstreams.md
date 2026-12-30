# CI design references

The controller, filesets, verification rules and tests in this change are project-specific implementations. The following references informed the design. No patches were imported from these projects.

| Mechanism | Reference |
|---|---|
| Source projection | [Nixpkgs filesets](https://github.com/NixOS/nixpkgs/blob/f7f330fe6e6c72b7a968c4863ceb3fbfb02eda01/lib/fileset/default.nix) |
| Toolchain pinning | [oxalica/rust-overlay](https://github.com/oxalica/rust-overlay/tree/59def1d7dacad833286281f8bfa4c8da6a549088) |
| Checking every selected job | [Rattle Foundation, @AlxcBTW](https://github.com/rattle-foundation/rattle/blob/26208592ec9a650532b528b1d0d4c3cdcbff536b/tools/ci/gate.py) |
| Independent verification of Bazel test results | [Rattle Language, Rishi Jindal](https://github.com/rattlelang/rattle/blob/abd5d987e6e808575a140eb174b74b7091293566/.github/ci/shards.py) |
| Separate cache readers and publishers | [Rattled, @disturbing](https://github.com/disturbing/rattled/blob/1f5a6ca555813d5a93c86817a07399257e4d447a/.github/scripts/bazel-cache.sh) |
| Projection shared by tool selection and execution | [Rattle MPE, Morten Punnerud-Engelstad](https://github.com/punnerud/rattle-mpe/blob/77d2062f2f535b55ba6d10bb9269ad1a45faf7da/rattle/tools/ci-proofs/tools.py) |
| Compiler input identity | [Open Rattle, @noler-projects](https://github.com/openrattleorg/rattle/blob/0cf64d4993b1dca3c15656d42cb9045bb2b00846/.github/scripts/compiler_key.py) |

The GitHub workflow uses a pinned installer. Nix inputs and content hashes are recorded in [flake.lock](../../flake.lock). The two AVM SDK releases and their manifest checks are recorded in [sdk.nix](../../nix/ci/sdk.nix). The release and third-party notices that accompany these dependencies remain with their respective distributions.
