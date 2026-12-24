# Check Tolk contracts with Rattle

`rattle-tolk` runs your Acton tests and compares the contract’s storage and outgoing messages with a checked Rattle model after each application message

## Two books show the same net amount

The [EVAA User contracts](research/evaa/contracts/user.tolk) report 254 units supplied and 1 borrowed

The [pool](research/evaa/contracts/master.tolk) reports 255 supplied and 2 borrowed in a deliberately inconsistent snapshot

| Source | Supplied | Borrowed | Net |
|---|---:|---:|---:|
| User positions | 254 | 1 | 253 |
| Pool snapshot | 255 | 2 | 253 |

A net check accepts both, but the [reconciliation rule](research/evaa/verification/model/specs/Lib.antt) requires each component to agree

[Run the example](#check-evaa-positions) or [check your own contract](#change-an-existing-project)

## Compare a saved TON account

Run one transaction per request from saved code, data, balance and address with the [snapshot profile](../../spec/tolk.spec.md#saved-active-accounts)

The comparison stops at outgoing messages, so a transfer request tells you nothing about the recipient’s final balance

Use Node.js 24, [Acton 1.2.1](https://github.com/ton-blockchain/acton/releases/tag/v1.2.1) and the prebuilt compiler that matches your driver

On older pins check that `rattle-tolk help` lists `snapshot run` before starting

Run from the [prepared Moon project](research/moon/#prepare-the-requests) to compare all four pools and replay the USDT case

Reproducing the reference run requires the four [original captures](research/moon/#original-captures) kept outside the release

```bash
rattle-tolk snapshot run --manifest snapshot.json --dev --json > run.json
rattle-tolk replay "$(jq -r .bundle run.json)" --case USDT \
    --bundle-sha256 "$(jq -r .bundleSha256 run.json)" --json
```

| Exit | Result |
|---|---|
| `0` | The selected fields match with `traceCheck=matched` and `modelProof=unproved` |
| `2` | The run lacks a required input, the manifest is invalid or the transaction falls outside the profile |
| `4` | The report identifies the first difference and gives the expected and observed values |
| `5` | A tool failed, evidence is inconsistent or replay lacks a required file |

### Select a model by code hash

For two versions of the same contract, replace the top-level `model`, `decoder` and optional `rule` with `versions`

Use one entry for each root hash of the code cell

```json
{
  "versions": [
    {
      "codeHash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "layout": "owner,64,32",
      "model": "counter/main.rt",
      "decoder": "counter/decode.mjs",
      "rules": [
        {
          "source": "counter/spec.md#increment",
          "interval": { "from": 1750000000 },
          "configuration": { "network": "local" },
          "evidence": "documented"
        }
      ]
    }
  ]
}
```

Replace the example hash with `account.code.hash`

A rule can restrict the effective clock with inclusive `from` and `through` seconds, the network and the SHA-256 of the Acton configuration in `configSha256`

For an assumption inferred from examples use `"evidence": "observed"` and give the reason in `reason`

Inspect `versionSelection` for the layout, applicable rules, assumptions and exclusions

The source names identify the rules in scope, with no automatic proof claim

In the [two Counter cases](tests/snapshot.test.ts), the same requests take a 16-bit and a 32-bit counter to 14

Each case uses its own decoder and the executable recorded under its code hash in `bindings`

`crossVersion.pairs` excludes this pair from the compatible count because its layouts and starting data differ

An unknown or ambiguous hash leaves the affected cases unchecked and the full comparison incomplete with exit `5`

Replay a selected case with the command in `replays`

Keep the original capture for every case and the decoder and cached executable of the selected version

### Compare cell representations

A decoder can return `cells` from `predict` alongside the usual decoded fields

```js
const cells = {
    post: {
        boc: predictedData.toBoc().toString('base64'),
        fields: [{ path: '/counter/n', expected: { bitOffset: 331, bitWidth: 32 } }]
    },
    bodies: [{ boc: reply.toBoc().toString('base64') }]
}
```

Use one entry per outgoing body, with `null` for an unchecked body

Each field uses a zero-based bit offset within the cell at `refPath`, an array of reference indices from the root

Give a separate `actual` location if a variable-length field moved

[Cell comparisons](src/cell-diff.ts) keep the unsigned field values and their locations separate from the first structural difference

For example, `00101` and `101` both give 5 and differ at bit zero

Set `compareCanonicalBytes: true` next to `boc` to compare the predicted file bytes with the canonical serialization of the observed cell

The transaction embeds that cell and supplies no independent BoC file for it

With no cell prediction the driver checks only decoded fields

### Require snapshot fields

The model and the decoder can both leave out the same field

List the paths the run must check in the top level of `snapshot.json`

```json
{
  "requiredFields": [
    { "path": "/exit", "when": "always", "sources": ["model", "local"] },
    { "path": "/counter/n", "when": "always", "sources": ["model", "local", "saved"] },
    { "path": "/sends/0/q", "when": "sent", "sources": ["model", "local"] }
  ]
}
```

In the [Counter test](tests/snapshot.test.ts), the last rule checks the query ID in the first outgoing message

A step without a send records `not-applicable` for that rule

For `saved`, add `"saved": { "file": "saved.json", "sha256": "…" }` to each case that needs the observation

Use the SHA-256 of the file bytes and a JSON array of [raw steps](src/snapshot-types.ts) starting at the same initial shard account

The reader checks the transaction chain, inbound messages, state roots and actions before comparison

Inspect `coverage.counter.observations[].requiredFields`, `coverage.counter.comparisons` and `coverage.counter.uncheckedSteps` in the report

A missing required value gives exit `5` with its path and sources

The driver compares the exit, state and send count before checking required send fields

Add `saved` to a send rule to check the saved send count as well

If one transaction sends a reply and the other sends none, the driver reports `/sends/length` with exit `4` before applying `sent`

An absent saved step or a missing field in an existing reply still gives exit `5` when the rule applies

If a saved value differs, the error names the saved transaction and its LT

The step keeps the local `transaction` and `lt` alongside `savedTransaction` and `savedLt`

Only a comparison with an available saved value counts toward `comparisons.saved`

### Check a property on saved inputs

To check the first two requests in the [Counter example](tests/snapshot.test.ts), add this list to the manifest

```json
{
  "properties": [
    {
      "id": "upper",
      "precondition": { "path": "/exit", "op": "eq", "value": "0" },
      "assertion": { "path": "/counter/n", "op": "lte", "value": "7" },
      "scope": { "cases": ["counter"], "messages": [1, 2] }
    }
  ]
}
```

Counter reaches 14 on the second request

Read `properties[0].counterexample` for the request, transaction, field value and replay command

`eq` compares strings, `gte` and `lte` compare signed decimal integers

Use a state path, `/exit`, `/request/delta` or `/sends/0/q`

An empty scope selects every message in the current run

| Outcome | Evidence |
|---|---|
| `COUNTEREXAMPLE` | An input satisfies the precondition and violates the assertion |
| `WARNING` | The same observation with `diagnostic: true` |
| `UNKNOWN` | See `observed` for the number of applicable checks and `stoppingPoint` for the limit or missing value |
| `NOT_CHECKED` | `selected: false` or a case outside the replay |
| `PROVED` | A checked library contract with its own identifier, inputs and assumptions |

A property result leaves the comparison status and exit code unchanged

### Check a rule used by the model

Copy the [four input files](tests/fixtures/rule/) next to the manifest and set these paths

```json
{
  "model": "main.rt",
  "rule": "lib.rt",
  "ruleCheck": { "definition": "add", "spec": "Spec.antt", "proof": "Proof.antt" }
}
```

The [driver](src/snapshot-rules.ts) recognizes the complete two-argument adapter and the total function declaration in this example

It builds the library separately, checks its typing and theorem with AnTT and records the digests and trusted inputs in `ruleEvidence`

The contract for `rule.add` covers two unsigned 32-bit arguments and an unsigned 64-bit result

Read `ruleCall` in the observation for the arguments and result of the call

Replacing the call with inline addition leaves the connection unknown even if both executions return 14

Keep the original rule inputs, adapter and the entire snapshot cache for offline replay

Editing the specification invalidates the receipt

The wrapper, decoder and compilation remain trusted and the finite Counter check still gives no universal guarantee about Tolk

### Replay a snapshot offline

Use `replay` from the report to reproduce the first difference or select another case from `replays`

Keep the digest separately and retain the original driver, manifest, BoCs and decoder in the same project layout

| Local file | Contents |
|---|---|
| `.rattle-tolk/runs/<id>/snapshot-bundle.json` | Raw transactions, account code and storage, message bodies and addresses |
| `.rattle-tolk/runs/<id>/report.json` | Selected state and message values, first difference and replay commands |
| `.rattle-tolk/snapshot-dev/<id>/oracle` | Original development executable used even after the model source changes |

Keep these files private and replay only trusted projects because the decoder and executable run locally

Replay needs neither Acton nor a compiler

## Install the release

On Linux x86-64 with AVX2, install Git, curl, jq, GNU tar and [GitHub CLI](https://cli.github.com/), then sign in with `gh auth login`

```bash
curl -fsSL https://ever-guild.github.io/rattle/install | bash
```

Add `${RATTLE_PREFIX:-$HOME/.local}/bin` to PATH if needed

The [installer](https://ever-guild.github.io/rattle/install) checks signatures, checksums and the verification report before installing the prebuilt compiler and driver together

The driver finds its libraries next to the installed release

[Latest](https://github.com/ever-guild/rattle/releases/latest) may be experimental

To pin [alpha.2](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.2), end the pipe with `bash -s -- --tag 1.0.0-alpha.2`

For an existing pin put `"${RATTLE_PREFIX:-$HOME/.local}/share/rattle/$tag/bin"` first on PATH

[Alpha.0](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0) and [alpha.1](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.1) ship the compiler alone

For a live check, put Node.js 24, [Acton 1.2.1](https://github.com/ton-blockchain/acton/releases/tag/v1.2.1), Bazel 9.3.1, GCC, `which`, `timeout` and `flock` on PATH and install GNU time at `/usr/bin/time`

## Identify the installed driver

Run these commands from an empty directory or from the project you want to check, with `jq` on PATH

```bash
command -v rattle-tolk
rattle-tolk doctor --json > doctor.json
jq '{driverInfo, commands, compiler: .paths.compiler, revision, error}' doctor.json
```

`driverInfo.path` resolves the selected entry point, including a symlink on `PATH`

The package version and revision identify the driver, while `paths.compiler` and the top-level `revision` describe the compiler checked for the project

An installation reads its revision from `REVISION`

In a source checkout the revision names the driver's own `HEAD` and excludes uncommitted edits

An invalid `REVISION` or an unpacked tree without a recorded revision or Git history gives `null`

Check `commands` for `snapshot run` before preparing a saved account

The list comes from `help` and stays in the report alongside the profiles and schema versions if a missing tool makes `doctor` exit with `5`

## Check EVAA positions

From a directory where `evaa-lab` does not exist

```bash
rattle-tolk new evaa-lab --template evaa
cd evaa-lab
rattle-tolk check --json
rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case positions --json
```

The first run also checks the standard library and may take several minutes

Acton reads two User positions and two pool snapshots from the Tolk ports in a local TVM

Expect `modelProof=proved` and `traceCheck=matched` when the reconciliation contract accepts the first snapshot and flags the second

[Change the rule to compare only the net amount](research/evaa/README.md#replay-a-missed-discrepancy) in the demo copy

Both sends still succeed, but test and replay exit with `4` at `/audit/consistent`, expected `false` and actual `true`

The [EVAA ports](research/evaa/) use the [upstream license](research/evaa/LICENSE.md) and synthetic storage

The Rattle proof covers only the reconciliation rule

[Compare the ports with FunC](research/evaa/README.md#compare-the-port-with-func) or inspect the [small regression cases](ACCEPTANCE.md#reproduce-the-storage-defect)

## Replay a saved run

Use the `replay` command from the original JSON report in the same project

Inspect the last reconciliation run with

```bash
rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case positions --json | jq '{traceCheck, coverage}'
```

Use the recorded run ID in place of `latest` to keep that result after a new check

Replay verifies the saved files and uses the matching local model executable without a network connection or another Acton run

Both `test` and `test --dev` need the local executable from `prove` or `check`

A `test --dev` run stays `unproved` on replay

Replay checks the original result before showing the selected case

Read `coverageOrder` for the order of completed cases, `uncheckedAmounts` for roots without a declared amount and `additionalTests` for tests outside the model

If `single` passed before `relay-ok` failed, you can replay either case

The original run never reached `relay-bounce`, so replay returns `2` with `CASE_NOT_COMPARED` for that case

If a trace is incomplete, inspect the report and raw files in the run directory

If an extra test fails while a required test is missing, `JUNIT_CASE` identifies the missing case and `error.failures` lists the failed tests

For `TRACE_MISSING`, look up `error.path` relative to the run directory, for example `build/boc/Register.boc`

The driver writes a replay command only after it has validated the traces

A missing getter assertion stops the run before the first comparison, so replay reports `GETTER_COVERAGE` with zero completed cases

Changing the bundled model, tool version, source digest or first mismatch gives `BUNDLE_INTEGRITY` and exit `5`

If the model cannot start, replay reports `ORACLE_PROCESS`

After you repair the executable, run `rattle-tolk test` again to get a new result

On replay, `interruptionSource=saved` means the original run stopped there and `interruptionSource=live` means the model failed during replay

Anyone who replaces both the files and their index can rewrite a recorded interruption

Before handing off a run, keep the SHA-256 of its index with the original build record

```bash
bundle=.rattle-tolk/runs/latest/bundle.json
expected=$(sha256sum < "$bundle" | cut -d' ' -f1)
```

When checking the copy, supply the value from that record

```bash
rattle-tolk replay "$bundle" --case positions --bundle-sha256 "$expected" --json
```

Keep `.rattle-tolk/` private because each run includes model sources, proofs, the adapter, raw transactions and diagnostics

Read `acton.log` in the run directory for build and test output

Use the original driver for older bundles that lack the proof inputs or `coverageOrder`

## Change an existing project

Start with a trusted Acton project and a test that sends the message you want to check

If you already have a reviewed model and `rattle-tolk.json`, run `rattle-tolk check --json` beside the manifest

For a new project the importer creates a skeleton and you supply the expected behavior

1. Run `rattle-tolk init .` beside `Acton.toml` and map the tests, deployments, initial values and incoming messages in [rattle-tolk.json](examples/pair/rattle-tolk.json)
2. Run `rattle-tolk build` and `rattle-tolk generate`, then review the [field offsets](examples/pair/verification/generated/layout.json) and [message vectors](examples/pair/verification/generated/vectors.json)
3. Define the model, specification, proofs and adapter as in [Toggle](tests/compat/toggle/), then list each property in the [scope](examples/pair/verification/scope.json) and [registry](examples/pair/verification/obligations.json)
4. Run `rattle-tolk lock --update`, review `path`, `before` and `after` in `lockDiff` and run `rattle-tolk check --json`

After a Tolk body edit, use `rattle-tolk test` to rebuild the contracts and rerun Acton with the previously checked executable

After a model change, repeat the full check

## Read the result

| Exit | Meaning |
|---|---|
| 0 | Requested work finished, only a complete check reports `pass` |
| 1 | Contract build or Acton assertion failed |
| 2 | Invalid configuration, unsupported input or schema drift |
| 3 | Missing model, changed proof inputs or rejected obligation |
| 4 | A complete observation disagrees with the model |
| 5 | Inconclusive tool, resource, evidence or protocol failure |

For a rejected proof, check the module and definition as well as the goal

Two functions in the same module can both fail their `returns` goal

```bash
jq -e '.modelProof == "rejected" and .error.code == "PROOF_REJECTED" and
       .error.kind == "transition" and .error.module == "relay" and
       .error.definition == "forward" and .error.goal == "returns"' run.json
```

For a named AnTT theorem, `kind` is `theorem` and both `definition` and `goal` name the registered theorem

A syntax error, a timeout or a diagnostic the driver cannot attribute leaves the proof inconclusive with exit `5`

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

## What a match covers

A match covers the declared cases and leaves equivalence for all Tolk executions unproved

[Counter and Relay](examples/pair/verification/) cover additions, forwarding, rejections and bounces

The [adapter](examples/pair/verification/src/main.rt), driver, Tolk compiler and emulator remain trusted

For each getter, put `expect(c.current()).toEqual(7);` or the corresponding literal assertion on its own line in the selected Acton test

The driver checks line coverage, then runs the tests again in an isolated copy to record each wrapper address

With two instances of the same contract, assert each getter on both addresses

Replay checks the saved addresses against the deployments and verifies every trace before comparing the selected case

A missing assertion leaves the check incomplete with exit `5`

To follow a refused update through a second contract, [run the public accounting cases](research/accounting/)

The model gives no guarantee about balances, fees or delivery

Use flat internal workchain 0 messages, ordinary storage cells and the [supported ABI profile](../../spec/tolk.spec.md#project)

See the [acceptance checks](ACCEPTANCE.md), [JSON schemas](schemas/) and [model protocol](../../spec/tolk.spec.md#model) for the exact inputs and limits

For driver development, [run from a checkout](ACCEPTANCE.md#run-the-driver-from-a-checkout) with the reference compiler
