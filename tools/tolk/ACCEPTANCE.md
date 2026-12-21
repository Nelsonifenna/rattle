# Tolk verification for 1.0.0-alpha.2

Run the [local suite](tests/acceptance.ts) on Linux x86-64 with AVX2, Node.js 24, Acton 1.2.1, Tolk 1.5.0 and Bazel 9.3.1

The reference compiler and sources come from [1.0.0-alpha.0](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0) at `a5c84c96fff6722989846b0dcffe656132887cf6`

The [release workflow](../../.github/workflows/release.yml) has a separate gate for the actual candidate

## Local results

| Cases | Status | Observation and reproduction |
|---|---|---|
| T01, T07 | PASS | [Single and pair](examples/) ran in new directories with spaces, the pair matched 4, 5 and 6 transactions and 2, 2 and 3 application steps respectively |
| T02–T04, T06, T08 | PASS | [Direct oracle inputs](tests/limits/oracle.ts) cover the range limits, rejected requests, repeated bounces and malformed frames, including synthetic inputs outside the pilot |
| T05, T09 | PASS | [Extra Acton tests](tests/compat/instances.ts) accept consecutive IDs and keep two addresses independent under role reordering |
| T10–T13 | PASS | [Driver tests](tests/driver.test.ts) exercise ABI changes, dependency cycles and corrupt evidence, phase failures use decoder fixtures |
| T14 | PASS | Three passing Acton cases on each pair variant, identical Counter ABI and the same checked oracle, exit 4 at trace 2, LT 3000000, `STATE_MISMATCH` at `/c/last` in the run and replay |
| T15 | PASS | [Seven implementation changes](tests/mutations/proof.sh) failed the named obligations with exit 3, each restoration passed |
| T16 | PASS | A weakened specification, axiom and development target stopped at the proof inputs, an altered executable gave exit 5 |
| T17 | PASS | Independent runs and cached model execution agreed on normalized observations, a body edit changed the code hash and a width edit showed the changed field and a [reviewed rename](tests/compat/regenerate.ts) required a new executable |
| T18 | PASS | [Toggle](tests/compat/toggle/) matched one application step and three transactions including setup, keeping the old flag failed the proof and restoration passed |
| T19 | PASS | Missing and killed processes, missing evidence and resource limits gave inconclusive diagnostics |
| T20 | BLOCKED | The maintainer retained Latest for experimental releases and exact tags for stable selection, the untagged build on main still needs a cold run on the merged commit |

The local suite writes `verification-summary.json`, with status `experimental` and T20 listed under `skipped`

The [release job](../../.github/scripts/tolk-package.sh) checks the selected compiler archive, installs the packaged CLI and requires the complete report before publication

## Checked scope

The [Counter relation](examples/pair/verification/model/specs/Lib.antt) specifies all scalar results for an Add request

The [Relay relation](examples/pair/verification/relay/specs/Lib.antt) specifies the forwarding intent and the effect of a returned Add on the failure flag

The induction theorem quantifies over one chosen request ID and a finite history of idle or strictly increasing accepted steps at one address

The checked steps use the return values of `counter`, `forward` and `bounce`, and the adapter remains trusted for address equality, opcode dispatch, storage packing, the nominal value and message flags

| Control | Changed branch | Failure in the checked target |
|---|---|---|
| P1 | Panic for request zero | `counter` at `panic!abort-allowed` |
| P2 | Drop the increment | `counter` at `returns` |
| P3 | Ignore the owner | `counter` at `returns` |
| P4 | Send a different delta | `forward` at `returns` |
| P5 | Ignore the bounce sender | `bounce` at `returns` |
| P6 | Accept equality separately in Add and Forward | `counter` and `forward` at `returns`, overlapping P2 and P3 for Add and P3 and P4 for Forward |

## Read the evidence

Each entry in `verification-summary.json` records the input, expected outcome, observed result and test source for that revision

The report keeps the compiler revision separate from the driver revision and records the model key, executable digest and [checked Bazel actions](src/graph.ts)

Use `measurements` for stage durations and the driver RSS high-water mark at each stage, `models[].resources` for Bazel wall time and peak RSS and `threads` for the AnTT thread count per proof action

The [release decision](../../spec/tolk.spec.md#release-decision) requires a cold run on main with both archives, matching revisions and all twenty cases

Publishing requires a separate release dispatch
