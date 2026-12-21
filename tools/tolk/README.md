# Check Tolk contracts with Rattle

The [pair example](examples/pair/) shows how a Counter can return the right value while storing the wrong request ID

All three Acton tests pass after changing `s.last = a.q` to `s.last = a.q + 1`

The [driver](src/cli.ts) compares application state after every message and reports the first write to `/c/last`, with `1` expected and `2` stored

## Run the pair from source

Use Linux x86-64 with AVX2, Node.js 24, Acton 1.2.1, Bazel 9.3.1, GNU time, flock, GCC, Git, Bash, jq and Python 3

Use a trusted checkout and reviewed model files, builds and tests run local code

From the repository root install the dependencies and prepare a private copy of the [reference compiler](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0)

```bash
set -euo pipefail
export RATTLE_SOURCE=$(mktemp -d)
git archive a5c84c96fff6722989846b0dcffe656132887cf6 | tar -xf - -C "$RATTLE_SOURCE"
mkdir -p "$RATTLE_SOURCE/rattle/build"
curl -fsSL https://github.com/ever-guild/rattle/releases/download/1.0.0-alpha.0/rattle-linux-x86_64.tar.gz -o "$RATTLE_SOURCE/compiler.tgz"
echo "c55c445ee580b55338c522e347ae7a381e5dfd47c84de68c897e65f52ab7f265  $RATTLE_SOURCE/compiler.tgz" | sha256sum --check
tar -xzf "$RATTLE_SOURCE/compiler.tgz" -C "$RATTLE_SOURCE/rattle/build"
cd tools/tolk
npm ci --ignore-scripts --no-audit --no-fund
export PATH="$PWD/bin:$PATH"
rattle-tolk doctor
project=$(mktemp -d)
rattle-tolk new "$project/wallet lab" --template pair
cd "$project/wallet lab"
rattle-tolk check --json
rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case relay-bounce
```

The first proof checks the standard library, subsequent projects share a private Bazel workspace under `~/.cache/rattle-tolk/<revision>`

Run one proof at a time per compiler revision

If you see `BAZEL_BUSY`, wait for the other build to exit and retry

Leave the lock file in place because the system releases the lock when the last holder exits

A complete check covers 4 transactions in `single`, 5 in `relay-ok` and 6 in `relay-bounce`, including setup

For the single template use `--template single` and replay `--case single`

## Replay the first mismatch

Start with a fresh [pair project](#run-the-pair-from-source) and a passing check

In the project copy of [Counter.tolk](examples/pair/contracts/Counter.tolk), change `s.last = a.q;` to `s.last = a.q + 1;` and leave the model unchanged

Both commands should exit with code `4`, so capture each status before continuing

```bash
check_status=0
rattle-tolk check --json || check_status=$?
test "$check_status" -eq 4
replay_status=0
rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case single || replay_status=$?
test "$replay_status" -eq 4
```

The three [Acton tests](examples/pair/tests/flow.test.tolk) still pass because the getter returns the expected count

Both reports show `STATE_MISMATCH` at `/c/last` with `1` expected and `2` stored

Use the run ID from the first report to replay the same evidence after another check

## Change an existing project

Run `rattle-tolk init .` beside `Acton.toml`, edit `rattle-tolk.json` to bind the test names, deployments, initial values and incoming messages, then run `rattle-tolk build` and `rattle-tolk generate`

Use [Toggle](tests/compat/toggle/) as an example of a separate interface with a boolean, a 16-bit integer and one 32-bit opcode

List the property IDs and checked definitions in [scope.json](examples/pair/verification/scope.json) before writing the [obligations](examples/pair/verification/obligations.json)

The driver checks the two files against each other before it can update the lock and reports the resulting scope for every deployed instance

Write the total transition in `verification/model/src/lib.rt`, its independent specification and proof, the RTK1 adapter and [obligation registry](tests/compat/toggle/verification/obligations.json)

An empty skeleton gives `MODEL_MISSING`

Review the [field offsets](examples/pair/verification/generated/layout.json), [message vectors](examples/pair/verification/generated/vectors.json) and adapter, run `rattle-tolk lock --update` and review the lock diff before committing it

A body-only edit to Tolk leaves the model key unchanged, `rattle-tolk test` rebuilds the contracts and reruns Acton with the previously checked executable

A model change requires `rattle-tolk prove` or `rattle-tolk check`

Use `rattle-tolk generate --check` to detect drift and `rattle-tolk check --json` for the full check

| Exit | Meaning |
|---|---|
| 0 | Requested work finished, only a complete check reports `pass` |
| 1 | Contract build or Acton assertion failed |
| 2 | Invalid configuration, unsupported input or schema drift |
| 3 | Missing model, changed proof inputs or rejected obligation |
| 4 | A complete observation disagrees with the model |
| 5 | Inconclusive tool, resource, evidence or protocol failure |

## Review a schema change

Run `rattle-tolk generate --check --json` to see the old and new field names, widths and offsets

For example, widening `CountState.n` from 32 to 64 bits changes the size of the [stored data](https://docs.ton.org/tolk/types/numbers) from 363 to 395 bits

The [Counter guard](examples/pair/contracts/Counter.tolk) still rejects an increment past `0xffffffff` and the [adapter](examples/pair/verification/src/main.rt) still expects 363 bits

Review both before changing the lock

The [regeneration test](tests/compat/regenerate.ts) renames `Add.q` to `requestId` in both contracts, keeping the bit layout and the arithmetic unchanged

The old model key no longer matches, so `test` asks for a build and `check` compiles the new interface and repeats all seven application steps

To update an earlier alpha.2 checkout, copy the matching scope from [single](examples/single/verification/scope.json) or [pair](examples/pair/verification/scope.json), review the new [sequence proofs](examples/pair/verification/model/specs/Lib.antt) and registry, then run `generate`, `lock --update` and `check`

For other projects use [Toggle](tests/compat/toggle/verification/scope.json) as a guide to declaring your own property IDs

Keep older bundles with their original driver because the new [bundle index](schemas/bundle.schema.json) requires the run, interface, compiler, driver and proof graph identities

## Evidence and limits

The [schemas](schemas/) describe version 1 of the manifest, resolved interface, obligations, lock, report and bundle

The [RTK1 protocol](../../spec/tolk.spec.md#model) and model API are experimental

The [Counter and Relay proofs](examples/pair/verification/) cover scalar transitions, the sequence theorem counts a chosen request ID over finite histories of admissible steps

The adapter supplies address comparisons, decodes messages and packs storage and send intents

[Counter](examples/pair/verification/model/specs/Lib.antt) and [Relay](examples/pair/verification/relay/specs/Lib.antt) extend the history with the actual transition results, including rejections and the bounce flag update

The Tolk compiler, emulator, driver and adapter remain trusted

A matched run covers the declared cases, with getter assertions checked by Acton

It establishes neither equivalence for all Tolk executions nor delivery, fee or balance guarantees

Use flat internal workchain 0 messages, ordinary storage cells and the [supported ABI profile](../../spec/tolk.spec.md#project)

The current importer accepts source contracts with explicit dependencies, local mappings and the built-in Acton library, using the template Bazel graph and one source, specification and proof file per model library

Keep `.rattle-tolk/` private, its run directories include raw transactions, JUnit, build diagnostics and hashes

Replay needs the matching locally installed executable, rechecks the bundle inventory and never builds the model or invokes Acton

Use `npm run typecheck`, `npm test` and `npm run acceptance` in `tools/tolk` to reproduce the [local checks](ACCEPTANCE.md)

## Reproduce the storage defect

Use Linux x86-64, Python 3, Git, Node.js 24 with npm and the Linux x86-64 binary from [Acton 1.2.1](https://github.com/ton-blockchain/acton/releases/tag/v1.2.1) on PATH

The [standalone pilot](../../spec/tolk.spec.md#pilot) includes the Acton archive checksum and extraction commands

From the repository root run

```bash
cd tools/tolk
npm ci --ignore-scripts --no-audit --no-fund
npm test
```

[The test runner](tests/check.py) compares the example sources with the specification, verifies the Acton executable against [the baseline](fixtures/baseline.json) and creates isolated temporary copies with generated wrappers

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
