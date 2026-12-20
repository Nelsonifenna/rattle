# Rattle fork changelog

## Unreleased

- Accelerated [automatic builds](CONTRIBUTING.md#releases) with the latest attested compiler

## 1.0.0-alpha.1

- Added [artifact attestations](https://github.com/ever-guild/rattle/attestations) for the compiler archive and checksum file
- Made alpha and stable builds available through [Latest](https://github.com/ever-guild/rattle/releases/latest)
- Added a [private Linux builder](.github/runner/) and automatic reuse of its verified archive for the same commit
- Fixed exponential backtracking in the [Mathlib translator](antt/mathlib/tools/port/link.py) when a clause has braced arguments but no body
- Checked [zlib allocation sizes](rattle/examples/zlib/benchmark/drivers/zlib.c) against the space left in the [benchmark arena](rattle/examples/zlib/benchmark/drivers/main.c)
- Kept the [miniz driver](rattle/examples/zlib/benchmark/drivers/miniz_oxide.rs) state on the calling thread and reset the format flags each time the decoder starts
- Widened the section count before calculating the vDSO image size in [x86-run](x86-model/x86-run/host.c)
- Replaced the import flag dump in the [AnTT cache test](antt/crates/antt/tests/cli_dir_cache.rs) with a message identifying which check failed

## [1.0.0-alpha.0](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0)

- Added a [Linux x86-64 build](.github/workflows/release.yml) with compiler comparison, a sample program test, license notices and a SHA-256 checksum
- Added [contribution rules](CONTRIBUTING.md), issue forms, pull request checks and [private vulnerability reporting](SECURITY.md)
- Added a [weekly upstream check](.github/workflows/sync.yml) against [Anthropic Rattle](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56)
