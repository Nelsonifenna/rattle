# Tolk verification for 1.0.0-alpha.2

Run the [local suite](tests/acceptance.ts) on Linux x86-64 with AVX2, Node.js 24, Acton 1.2.1, Tolk 1.5.0 and Bazel 9.3.1

The reference compiler and sources come from [1.0.0-alpha.1](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.1) at [`669308c93`](https://github.com/ever-guild/rattle/commit/669308c93895f194ade562d7de490e4549706eea)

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
| T20 | BLOCKED | Run the untagged [build](../../.github/workflows/release.yml) from cold caches on the merged commit in `main` |

The local suite writes `verification-summary.json`, with status `experimental` and T20 listed under `skipped`

The [release job](../../.github/scripts/tolk-package.sh) checks the selected compiler archive, installs the packaged CLI and requires the complete report before publication

## Snapshot acceptance

The [Counter checks](tests/snapshot.test.ts) start in fresh directories with the selected compiler and no checked model

The first run adds seven, the control adds eight and replay returns the same difference at `/counter/n` after the source has been restored

A separate run checks the rule against its specification

To check an installed pair from `tools/tolk`, install the [test dependencies](package-lock.json) and select the release directory

```bash
release=$(realpath -e "${RATTLE_PREFIX:-$HOME/.local}/share/rattle/${tag:-current}")
RATTLE_TOLK_HOME="$release/tool" npm run test:snapshot
```

The [release job](../../.github/scripts/tolk-package.sh) runs both tests against the unpacked candidate before collecting the T01–T20 report

On Linux with user namespaces enabled, run the development comparison and replay without a network interface

```bash
RATTLE_TOLK_HOME="$release/tool" RATTLE_TOLK_RULE_TEST=1 \
    unshare --user --map-root-user --net -- node --test \
    --test-name-pattern='^Snapshot acceptance replays' tests/snapshot.test.ts
```

These checks use synthetic accounts and leave the [four captured pools](research/moon/README.md#run-offline) to a separate run

## Lending pool balances

The [reference check](research/evaa/reference/check.sh) compiles the original FunC sources and the ports of Master, User and Blank

Both builds passed the workchain, principal, pool and rounding checks with the same local inputs

The [driver test](tests/acceptance.ts) observed two application messages in seven transactions

The net-only control returned `4` at `/audit/consistent` in the run and replay, expected `false` and actual `true`

The original comparison matched again after restoration

This result covers the [reconciliation rule](research/evaa/verification/model/specs/Lib.antt) and the two public snapshots

## Public accounting cases

From `tools/tolk` run `node tests/compat/settlement.ts` with the [checkout prerequisites](#run-the-driver-from-a-checkout)

[Register](research/accounting/register/) matched 6 application steps in 8 transactions

[Desk and Totals](research/accounting/pair/) matched 17 application steps in 20 transactions, including the refused Record and its return

The [controls](tests/compat/settlement.ts) compare independently encoded cells, test duplicate and unrelated replies and replay storage and send errors

The [Register replay checks](tests/compat/register-replay.ts) edit a working model during the build and recover the original key from the saved files

They also reindex one changed file at a time and require exit `5` for a missing proof, a different model body or a contradictory report

The same runner checks the source CLI with the reference compiler and the packaged CLI with its matching compiler and sources

`accounting-summary.json` records the compiler, counts, replay results, detected changes and restorations separately from T01–T20

See [the settlement table and proof boundary](research/accounting/) before using the result

The [blind accounting study](../../spec/tolk.accounting.spec.md) has no eligible runs yet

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

Read `revision` for the compiler and `driver.revision` for the CLI identified by `doctor`

A checkout can use a different compiler revision

T20 requires both revisions to match the release commit

The report also records the model key, executable digest and [checked Bazel actions](src/graph.ts)

Use `measurements` for stage durations and the driver RSS high-water mark at each stage, `models[].resources` for Bazel wall time and peak RSS and `threads` for the AnTT thread count per proof action

The [release decision](../../spec/tolk.spec.md#release-decision) requires a cold run on main with both archives, matching revisions and all twenty cases

Publishing requires a separate release dispatch

## Run the driver from a checkout

Use this setup to test changes to the driver

For the lending pool example use the [release installer](README.md#install-the-release)

Use the [demo prerequisites](README.md#install-the-release) plus npm, curl and GNU tar

From a trusted checkout at the repository root, install the driver dependencies and use the prebuilt [reference compiler](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.1)

```bash
set -euo pipefail
prefix=$(mktemp -d)
bash docs/install --tag 1.0.0-alpha.1 --prefix "$prefix"
export RATTLE_SOURCE="$prefix/share/rattle/1.0.0-alpha.1/source"
cd tools/tolk
npm ci --ignore-scripts --no-audit --no-fund
ln -s "$PWD/src/cli.ts" "$prefix/bin/rattle-tolk"
export PATH="$prefix/bin:$PATH"
```

Continue with [Reconcile a lending pool](README.md#reconcile-a-lending-pool) in the same shell

Run one proof at a time per compiler revision

If you see `BAZEL_BUSY`, wait for the other build to finish and retry, keeping the lock file in place

## Reproduce the storage defect

Use Linux x86-64, Bash, jq, xmllint, Git, Node.js 24 with npm and the Linux x86-64 binary from [Acton 1.2.1](https://github.com/ton-blockchain/acton/releases/tag/v1.2.1) on PATH

The [standalone pilot](../../spec/tolk.spec.md#pilot) includes the Acton archive checksum and extraction commands

From the repository root run

```bash
cd tools/tolk
npm ci --ignore-scripts --no-audit --no-fund
npm test
```

[The test runner](tests/check.sh) compares the example sources with the specification, verifies the Acton executable against [the baseline](fixtures/baseline.json) and creates isolated temporary copies with generated wrappers

[The inspector](tests/inspect.cjs) checks the build artifacts, account hashes, action lists, compute exit codes and the stored Counter fields using [the locked decoder](package-lock.json)

| Case | Expected result |
|---|---|
| [Single](examples/single/) | Accept request 1, reject its duplicate with 402 and reproduce the four [wire vectors](../../spec/tolk.spec.md#counter-wire-fixture-for-pr-02) |
| [Pair](examples/pair/) | All three baseline tests pass, including successful forwarding and an overflow bounce, with 15 transactions including setup |
| Mutated pair | The Counter ABI stays identical and all three tests pass, while the first accepted request stores `last=2` and the getter still returns `7` |
| [Consecutive IDs](fixtures/consecutive.tolk) | Only the mutated Counter rejects the first submission of request 2 with exit 402 |

The fixed vectors encode observations for this fixture only, the driver gets predictions from the checked executable before comparing the observed post-state

## Check the freshness rule

Use the same directory, Linux x86-64 with AVX2, Bash, GCC, curl, GNU tar, sha256sum and [Bazel](fixtures/.bazelversion) on PATH as `bazel`

The [guard runner](tests/guard.sh) reads [the pinned source revision](https://github.com/ever-guild/rattle/tree/a5c84c96fff6722989846b0dcffe656132887cf6) from local Git history and verifies the archive checksum and embedded revision

Fetch [the baseline tag](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0) if the checkout lacks the source commit

```bash
git fetch origin tag 1.0.0-alpha.0
npm run test:guard
```

Set `RATTLE_ARCHIVE` to an existing compiler archive to skip the download, initial Bazel dependencies may still require network access

A successful run checks the original implementation, inverts the return values in a temporary copy, requires rejection at `fresh-ensures-as-written` and checks the restored implementation again

The runner removes its workspace on success and prints the workspace path for diagnosis on failure
