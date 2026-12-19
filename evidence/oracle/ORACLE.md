# Baseline oracle: upstream rattle on x86-64 Linux

This file records which upstream test targets pass with the upstream x86-64 compiler.
A WebAssembly port is checked against this list: each target here must also pass for the port.

## Source

- Upstream: https://github.com/anthropics/rattle, commit `3237c1496` ("Initial release")
- `build/rattle` sha256: `f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0`
  (bootstrap stages 4 and 5 were byte-for-byte equal)

## Machine

- Intel Xeon Platinum 8160 (AVX-512 F, CD, BW, DQ, VL; no VBMI2, VNNI or VPOPCNTDQ), 96 threads, 251 GiB RAM
- Linux 7.0, Ubuntu with glibc 2.43 and GCC 15.2.0
- Bazel 9.3.1 through Bazelisk 1.31.0; rustc 1.99.1
- Intel SDE 9.58.0 (2025-06-16) for the targets that need VBMI2, VNNI and VPOPCNTDQ

## Commands

Run from the `rattle/` folder, which holds `bootstrap.sh`, `MODULE.bazel` and `tests/`.

```sh
# Bootstrap (README "Building from source")
(cd ../antt && rustup target add x86_64-unknown-linux-musl)
JOBS=48 ./bootstrap.sh

# Suite 1 (README "Testing")
bazel test --define checked=off --keep_going //...

# The 4 //tests/ffi/callbacks targets, see "Host fix" below
bazel test --define checked=off --keep_going \
    --per_file_copt=tests/ffi/callbacks/callers.c@-std=gnu17 //tests/ffi/callbacks/...

# Suite 2 (README "Testing")
bazel test --keep_going //compiler:proved //compiler:verdicts

# Manual targets that need no extra processor features (42 targets, list in passing-targets.tsv)
bazel test --define checked=off --keep_going \
    --per_file_copt=tests/ffi/callbacks/callers.c@-std=gnu17 <targets tagged manual>

# Manual targets that need x86-64-v4+vbmi2+vnni+vpopcntdq (10 targets), on an Ice Lake model
bazel test --define checked=off --keep_going --nocache_test_results \
    "--run_under=/path/to/sde64 -icl --" <targets tagged manual-sde>
```

## Results

| Set | Tag in passing-targets.tsv | Passed |
|---|---|---|
| Suite 1 | `suite1` | 4,088 |
| Suite 1, with the host fix | `suite1-gnu17` | 4 |
| Suite 2 | `suite2` | 307 (3 of them are also in suite 1 and keep the `suite1` tag) |
| Manual, native | `manual` | 42 |
| Manual, under Intel SDE | `manual-sde` | 10 |

All 4,451 runs pass, 4,448 distinct targets. No upstream target failed.

## Host fix

glibc 2.43 declares the C23 function `call_once` in `stdlib.h`.
GCC 15 compiles C as C23 by default, so `tests/ffi/callbacks/callers.c`, which defines its own static `call_once`, does not build.
Compiling that one file as `-std=gnu17` fixes it. No file in the repository changes.

## Control for the SDE run

Without SDE on this machine, `avx512_instructions.baseline_test` and `avx512_instructions_test` stop with `Illegal instruction` (exit 132).
The other 8 AVX-512 targets also pass natively, because this processor has the AVX-512 subsets they use.
