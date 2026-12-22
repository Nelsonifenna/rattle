# Tolk fixture sources and attribution

## Pilot and negative controls

The [single](examples/single/) and [pair](examples/pair/) contracts, the consecutive request test and the observed [baseline](fixtures/baseline.json) come from [Appendix A](../../spec/tolk.spec.md#pilot)

The single example removes the Relay declarations and tests, while the pair keeps the complete original input

The runner generates wrappers and the standard library with [Acton 1.2.1](https://github.com/ton-blockchain/acton/tree/13594911b09b0a9bc68910111e0bb88a74161f5b) in temporary directories, using the [pinned exporter](https://github.com/ton-blockchain/acton/blob/13594911b09b0a9bc68910111e0bb88a74161f5b/src/commands/test/trace.rs)

The [test inspector](tests/inspect.cjs) extends the single observation in the pilot to all baseline transaction and action hashes and checks four proposed protocol vectors

## Freshness proof

The [guard](fixtures/guard/) adapts [Anthropic's separate library example](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/separate/a) through [Appendix B](../../spec/tolk.spec.md#guard)

Copyright 2026 Anthropic PBC

SPDX-License-Identifier: Apache-2.0

The adaptation changes the module, argument types, specification, return values and proof obligation while retaining the proof by branches

The [guard test](tests/guard.sh) checks the expected rejection with an unchanged statement and proof

## Test design

The [fork survey](../../spec/tolk.spec.md#forks) records the sources for the baseline, mutation and restoration method and for keeping independent observations

These are design references with no code imported from the surveyed forks

The fixtures run independently of compiler and release workflows, so reverting the fixture changes removes the experiments without modifying the trusted base
