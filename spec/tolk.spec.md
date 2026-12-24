# Tolk contracts with Rattle and AnTT for 1.0.0-alpha.2

Write the TON contract in Tolk, specify its allowed state transitions in AnTT and implement the executable model in Rattle

The experimental `rattle-tolk check` command builds the contract, checks the model and runs the local emulator to locate the first transaction that disagrees with the model

For a system of contracts it follows each message and bounce between instances

## Implementation readiness

Start with [EVAA position reconciliation](#evaa) to see a discrepancy that a net balance hides

Use [Counter and Relay](#pilot) for storage, send and bounce regressions and track the [blind accounting experiment](tolk.accounting.spec.md) separately

Use the [eight planned PRs](#plan) as milestones, with the first end-to-end comparison in PR 03 and a separate publication decision after PR 08

| Decision as of 21 December 2026 | Status | Evidence or next decision |
|---|---|---|
| Compare the EVAA ports with FunC | PASS for selected getters | [Run both versions](../tools/tolk/research/evaa/reference/check.sh) with the same local storage and check workchain, positions, rounding and totals |
| Check the reconciliation rule | PASS for two snapshots | [Acton](../tools/tolk/research/evaa/tests/reconcile.test.tolk) supplied the getter values, the net-only control disagreed with the checked model and replay at `/audit/consistent` |
| Check rollback across both books | PASS for the public model | [Follow the return](../tools/tolk/research/accounting/) under the serialized schedule |
| Evaluate unseen implementations | BLOCKED | [Independent assignments](tolk.accounting.spec.md#acceptance) remain open for all four cells |
| Start the Counter model in PR 02 | PASS | [Appendix A](#pilot) reproduces the storage defect and [Appendix B](#guard) isolates the freshness proof |
| Run the checked Counter and Relay models | PASS | Both linked executables ran with the pinned alpha.0 compiler, the adapter remains trusted |
| Compare the original and mutated traces | PASS | The same executable matched the original and detected `/c/last` on the first mutated write and in replay |
| Publish `1.0.0-alpha.2` | BLOCKED | PR 08 requires the [release checks](#version) and evidence for [T01–T20](#accept) on the installed candidate |

In this Ever Guild specification, “must” marks an acceptance requirement and optional experiments are identified separately

The examples use released versions of `acton` and `bazel`, with a local experimental `rattle-tolk` driver

[Developer workflow](#use) · [Project format](#project) · [Model](#model) · [TVM traces](#traces) · [Reports](#reports) · [Forks](#forks) · [Attribution](#history) · [Release](#version) · [Eight PRs](#plan) · [Acceptance](#accept) · [Tolk example](#pilot) · [Rattle example](#guard)

<a id="evaa"></a>

## Check EVAA positions against the pool

Two books can agree on the net amount while overstating both supply and borrowing

Read the [EVAA User and Master design](https://evaa.gitbook.io/intro/details-of-protocol/smart-contract) and pin the [original FunC contracts](https://github.com/evaafi/contracts/tree/d9138cb24f03b53522774351aceb38c51a047eee/contracts) before comparing implementations

The [research project](../tools/tolk/research/evaa/) ports Master, User and Blank to Tolk under the [upstream license](../tools/tolk/research/evaa/LICENSE.md)

Keep those files with their license in the source checkout, outside the CLI archive

### Reproduce the comparison

1. [Build the originals and the ports](../tools/tolk/research/evaa/reference/check.sh) with FunC 0.4.6, Acton 1.2.1 and Tolk 1.5.0
2. Use the same clock, seed, asset ID and [independently serialized storage](../tools/tolk/research/evaa/tests/books.tolk) in both runs
3. Read `get_asset_principal(42)` from the two User instances and `get_asset_total_principals(42)` from Master
4. [Check absent assets and both rounding directions](../tools/tolk/research/evaa/reference/positions.tolk.in) and stop on a failed getter, malformed result or unexplained difference
5. For one supplier, one borrower and one asset, send each snapshot to the [local reconciliation contract](../tools/tolk/research/evaa/contracts/Reconciliation.tolk) as four unsigned magnitudes
6. Check the [Rattle function](../tools/tolk/research/evaa/verification/model/src/lib.rt) against the [AnTT relation](../tools/tolk/research/evaa/verification/model/specs/Lib.antt) over the full wire domain, where `consistent` holds exactly when each principal matches its own pool component
7. Require both deliveries, the decisions below and the same result on replay

| Local fixture | User principals | Pool supply | Pool borrow | Net | Required `consistent` |
|---|---|---:|---:|---:|---|
| Aligned | +254 and −1 | 254 | 1 | 253 | `true` |
| Both pool components raised by one | +254 and −1 | 255 | 2 | 253 | `false` |

A match requires the contract to flag the second snapshot

[Change only the comparison](../tools/tolk/research/evaa/README.md#replay-a-missed-discrepancy) to compare net amounts, keeping the ports, model and inputs fixed

On the second application step of `positions`, require exit `4` at `/audit/consistent` with expected `false` and actual `true`

Restore the original rule, require a match and replay the recorded failure by run ID

### Limits of the comparison

The ports keep dictionaries, signed principals and referenced cells inside the local TVM

The driver checks Reconciliation against the recorded messages and trusts the [test harness](../tools/tolk/research/evaa/tests/reconcile.test.tolk) to load storage, select accounts and convert signed getter results

Offline replay reads the saved snapshots without calling the getters again

The checks cover selected local reads and one accounting rule

They establish no result for deployed state, lending transactions, address compatibility, upgrades, equivalence of the ports or a historical incident

### Follow a rejected update

The [accounting experiment](tolk.accounting.spec.md#accounting-rules) adds history and a second contract using its own wire format

1. Set the cap to 255 with A at +254 and B at −1
2. Request a shift of +3 for B, which would take B to +2 and the shared positive total to 256
3. After refusal, require B at −1 again, both original totals, an empty pending record and the consumed Desk request ID
4. Apply two fresh shifts of +1 and require B to pass through zero to +1

A missing return leaves the result `INCONCLUSIVE`

A temporary difference while an operation is pending cannot establish a settlement error

Require [S1](tolk.accounting.spec.md#composing-the-pair) for a claim about all finite histories under the stated schedule

The [arithmetic check](../tools/tolk/tests/compat/accounting.sh) visits 37 settled states at cap 3 and evaluates 888 shifts independently of the TVM and the proof system

Of 556 refusals, 112 exceed only the shared limit

Prioritize A2 and report [A1, A2, B1 and B2 separately](tolk.accounting.spec.md#acceptance)

Exclude public examples and assignments whose answers the participant has already seen from blind evaluation

## Scope and guarantees

The Counter receives request `1` with an increment of `7`, returns `7` from its getter and passes all three tests with an unchanged ABI

A one-line change makes it store `2` as the last request number, so it rejects the next legitimate request

The tool must report `Counter.last` at `/c/last`, expected `1`, actual `2`, together with the input and the path to the first failing transaction

| Layer | Evidence from the examples | Required for release |
|---|---|---|
| Tolk and TVM | Two contracts built, three baseline tests passed on both variants and a fourth exposed the defect | Compare every selected transition, including expected rejections |
| Rattle and AnTT | The freshness proof passed, inversion produced a counterexample and the linked guard ran successfully | Check the complete example properties P1–P6 and the executable that uses them |
| Integration | The code, state and trace formats can be read independently | Implement the driver and model protocol and exercise both in CI |

AnTT proves properties of the model within its declared domain and the checked build connects the claims to the Rattle program within the [Rattle trust model](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/docs/THREAT_MODEL.md)

Agreement with a specific TVM program covers only the scenarios actually executed

The result says nothing about arbitrary Tolk programs, every possible network execution, the correctness of the Tolk compiler or the full semantics of TVM

| Decision | Reason |
|---|---|
| Run the contract bag of cells (BoC) built by Acton from Tolk | Keep the existing IDE workflow, ABI, wrappers and tests |
| Compute expected results in a separate Rattle library | Application rules belong to the project and the driver must never compute its own reference answers |
| Define the transition relation and invariants independently in AnTT | A reviewer can check the theorem independently of the test sample |
| Adapt test methods before considering small standalone patches from other forks | The first integration needs no change to the kernel, compiler or bootstrap |
| Run locally and in CI on Linux x86-64 with AVX2 | Run TVM in the emulator without a TON network connection |
| Ship `tools/tolk/` in its own archive under the same release tag | Contract and adapter edits can reuse a compatible compiler |

The release must import existing Acton projects without rewriting their sources, ship the single and pair templates and read the EVAA project from the matching release checkout, check interfaces automatically, generate typed Rattle structures, check the executable model, compare transactions and emit a CI report

Contract names and instance counts are independent of the examples within the declared limits, and dispatch on the literal names `Counter` or `Relay` fails acceptance

Deferred work includes generating Tolk from Rattle, translating arbitrary Tolk to MIR, a MIR to TVM backend, proving equivalence for all executions, interpreting arbitrary assembly, network deployment, key storage and contract audits

A direct proof would need operational semantics for the supported subset, a checked correspondence between source and executable code, a model of TON transaction phases and a separate composition proof

## Baseline and evidence

### Ever Guild

The original draft used [source snapshot `a80e68c4`](https://github.com/ever-guild/rattle/tree/a80e68c4d8b18dead6c6678563aabcd4c1197404) on 20 December 2026

At that point the [changelog](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/CHANGELOG.md) listed `1.0.0-alpha.1`, the published compiler was [`1.0.0-alpha.0`](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0) and the [next release build](https://github.com/ever-guild/rattle/actions/runs/50642535327) was running

A changelog heading reserves no tag, so repeat the [release checks](#version) before publishing

- The [Rattle reference](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/docs/REFERENCE.md) targets x86-64 Linux and the [trusted base](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/docs/THREAT_MODEL.md) includes the frontend through MIR, the AnTT kernel, definitions, environment, compiler executable and caches
- The [external module](https://github.com/ever-guild/rattle/tree/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/tests/outside) and [installation instructions](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/docs/index.md) show how to check code outside the compiler tree
- The [separate library](https://github.com/ever-guild/rattle/tree/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/tests/programs/separate/a) connects `src/lib.rt`, `specs/Lib.antt` and `proofs/Lib.antt`, while [exprc/cli](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/examples/exprc/cli/src/main.rt) demonstrates file descriptor I/O
- In [checked.bzl](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/bazel/checked.bzl), `--define checked=off` disables substitution of prechecked results and leaves normal checking enabled
- Keep [cat_test](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/tests/programs/cat/BUILD.bazel), which uses [program_test](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/tests/defs.bzl) with `proved=True` by default, and add positive and negative checks for the models

### TON and host tools

The draft used a 5,759,010-byte copy of the [TON documentation](https://docs.ton.org/llms-full.txt) with SHA-256 `79775f4a5ea37f4f4ed27a3d2c09395461a6c6935421dba448cb81e4d675cf8d`

The digest identifies the copy the author read and the URL can change

| Component | Baseline and purpose |
|---|---|
| [Acton 1.2.1](https://github.com/ton-blockchain/acton/releases/tag/v1.2.1) | [Revision `13594911`](https://github.com/ton-blockchain/acton/tree/13594911b09b0a9bc68910111e0bb88a74161f5b), the [TON toolchain for Tolk](https://docs.ton.org/contracts/overview) used to build, generate wrappers and run tests |
| [Bundled Tolk](https://github.com/ton-blockchain/acton/blob/v1.2.1/crates/tolk-compiler/src/version.rs) | `1.5.0` with [ABI schema](https://github.com/ton-blockchain/ton/blob/9334027d63528da1a78b2efbe898bc586d4e6cec/tolk/abi.cpp) `1.0`, independent of any standalone compiler on `PATH` |
| [Acton trace bundles](https://ton-blockchain.github.io/acton/docs/testing/saved-trace-bundles) | Raw transactions, account states and parent links, tested against fixtures from the [pinned exporter](https://github.com/ton-blockchain/acton/blob/v1.2.1/src/commands/test/trace.rs) without assuming a trace format version |
| Driver | TypeScript on Node.js 24, original decoder trial on `24.24.0`, pin `@ton/core@0.63.1`, `@ton/crypto@3.3.0`, the TOML parser, TypeScript compiler and transitive dependencies in the lockfile |
| Numeric representation | Keep TON values in `bigint` and decimal strings through decoding, comparison and reporting |
| Rattle | Matching compiler archive and source revision, Bazel `9.3.1`, [initial budget](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/docs/index.md) of 16 GiB RAM and 12 GiB free disk, then rerun on the actual alpha.2 candidate |

The [pilot](#pilot) builds two BoCs in a fresh project, exports the ABI, generates wrappers and reads the resulting account states

It demonstrates how to observe the defect, leaving automated comparison and proofs of the complete protocol to the implementation

<a id="use"></a>

## Developer workflow

Run project commands from the directory containing `Acton.toml`, represented by `.`

For a new project

```bash
rattle-tolk doctor
rattle-tolk new wallet-lab --template evaa
cd wallet-lab
rattle-tolk check --json
rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case positions
```

For an existing project

```bash
rattle-tolk init .
# Map the test, deployments, initial values and incoming messages in rattle-tolk.json
rattle-tolk build
rattle-tolk generate
# Implement the model, specifications and proofs, then review the lock diff
rattle-tolk lock --update
rattle-tolk prove
rattle-tolk test
rattle-tolk check --json
```

After `generate`, define the state projection, message handling and invariants, or change one rule in a working template

An imported project without a model must return `MODEL_MISSING` and the path to the skeleton

Reject automatically accepted stubs, `ensures true` and expected values derived from observations

| Command | Required behavior |
|---|---|
| `doctor` | Report OS, AVX2 support, memory, disk, exact versions and paths, check the revision, dependencies and lock format inside a project and install nothing implicitly |
| `new PATH --template single\|pair\|evaa` | Create a runnable project with contracts, tests, interface, model, proofs and instructions in a new directory without overwriting files |
| `init .` | Discover Acton contracts and report unsupported features, create only new verification files and the project configuration, preserve existing models and make repeated runs idempotent |
| `build` | Build exactly the selected contracts and their declared dependencies, export and validate BoC and ABI files and resolve routes before proofs exist |
| `generate` | Write only under `verification/generated/`, with `--check` regenerate in a temporary tree and report a diff on any difference |
| `prove` | Build the checked model executable and record its build parameters without running TVM |
| `test` | Run local Acton tests and compare against a matching checked executable, show the build command if missing and mark `--dev` runs `unproved` |
| `check` | On a clean project with dependencies installed, validate the lock, build, check generated files, prove, test and compare without any prerequisite commands or `--dev` |
| `replay BUNDLE --case ID` | Repeat the comparison offline using saved evidence and the pinned model, retain the original proof provenance and use `check` for a fresh execution |
| `lock --update` | Produce a reviewable diff of versions, input schemas, trusted definitions and obligations, keep CI read-only and require review for any property change |

With `--json`, write one object to stdout and route progress and tool output to stderr and logs

Use English for diagnostics and field names, identify skipped stages on every command and reserve the overall `pass` verdict for a complete `check` of the selected profile

<a id="project"></a>

## Project format and generation

### Saved active accounts

Use [`ton-snapshot-v1`](../tools/tolk/src/snapshot-types.ts) to compare one transaction per request when the deployed address, balance, code and data are available but the deployment history is missing

The [snapshot command](../tools/tolk/README.md#compare-a-saved-ton-account) requires `--dev` and stops at outgoing messages

The deployment and delivery checks for `ton-internal-v1` still apply to projects that start from `StateInit`

#### Inputs

The [manifest reader](../tools/tolk/src/snapshot-input.ts) accepts schema `1` with ordered cases, unique case IDs, an `assumptions` array and local paths to the model and decoder

Keep the manifest under the working directory and its inputs under the manifest directory

| Field | Required value |
|---|---|
| `account` | One active account per case with a workchain `0` address, network, decimal balance in nanograms, code, data and origin |
| `origin` | Source and capture time, plus block and last transaction references when known |
| `code`, `data`, `body` | Binary single-root BoC `file`, file digest `sha256` and root representation `hash`, both hashes in lowercase hexadecimal |
| `emulator` | [Acton 1.2.1](https://github.com/ton-blockchain/acton/releases/tag/v1.2.1), Unix `clock` as `uint32` and decimal `seed` as `uint256` |
| `messages` | Ordered internal messages with sender, destination equal to the account address, decimal value in nanograms, boolean `bounce` and body |

Identify synthetic inputs in `origin` and use the case `clock` to override the emulator clock when capture times differ

The [Moon example](../tools/tolk/research/moon/prepare.mjs) records the RPC response digest and the block reference without claiming proof of inclusion

#### Transaction boundary

The [Acton harness](../tools/tolk/src/snapshot-acton.ts) creates a fresh shard account for each case at the supplied address

It sets the last payment time to the case clock and initializes storage usage and previous transaction identifiers to zero

The run records the local configuration digest and the account metadata used by the harness

The [trace reader](../tools/tolk/src/snapshot-trace.ts) checks the following before the model runs

1. Match the first prestate against the complete initial shard account
2. Match each subsequent prestate against the preceding poststate, including balance and transaction metadata
3. Verify the transaction identity, state update hashes, inbound message and action list hash
4. Match each send in order against the outgoing message by source, destination, bounce flag and body

The profile requires successful compute and action phases, unchanged code and ordinary internal messages without extra currencies, deployment or bounced inputs

A contract rejection or failed action returns `UNSUPPORTED` with exit `2`, while missing or inconsistent trace evidence returns exit `5`

A reserve in mode `0` creates no message while a send in mode `0`, `1` or `128` creates one

Mode `1` pays forwarding fees separately, so the outgoing value must equal the nominal value

The report separates the nominal action value, the native value sent and any token or refund amount selected from the body

The cursor stops after one transaction, so the run establishes no recipient balance or fee calculation

#### Model and comparison

Implement [`Decoder`](../tools/tolk/src/snapshot-types.ts) in a self-contained JavaScript module with stable state paths starting with `/` and string values

Decode integers exactly and check their ranges before narrowing them

The [driver](../tools/tolk/src/snapshot.ts) initializes the model from the first prestate and gives each prediction only the previous model state and the decoded request

For [versioned inputs](../tools/tolk/README.md#select-a-model-by-code-hash), select exactly one layout, model and decoder by the verified code cell hash

Keep the source, inclusive validity interval, configuration constraints and basis for each rule

Report which observations supplied assumptions and why a case or pair was excluded

An unknown or ambiguous binding cannot use a previous executable

After checking decoded fields the model may request a [representation check](../tools/tolk/README.md#compare-cell-representations) on the final data or outgoing bodies

Compare bits and references in order, identify the first differing cell and preserve each field's offset, width and reference path on both sides

Only compare BoC bytes on explicit request and identify the observed encoding as a reserialization

The [development build](../tools/tolk/src/snapshot-model.ts) accepts an optional library crate named `rule`

The model reads the arguments from `args` and writes one reply to stdout for `predict` to decode

Compare the compute exit first, state fields in decoder order next, then the send count and message fields

The optional [requiredFields list](../tools/tolk/README.md#require-snapshot-fields) declares unique paths independently of the model and decoder

Use `/exit` for the numeric compute result, an exact state path for a string value or `/sends/0/q` for the field `q` of the first send

Each rule requires `model` and `local` and can also require `saved`

The condition `always` applies on every step, while `sent` applies to send fields when the local transaction has at least one outgoing message

Check required values at each stage of the comparison, including paths omitted on both sides

Check send fields only after the exit, state and send count agree

When a send rule includes `saved`, compare the model and saved send counts before applying `sent`, even when the local transaction sends nothing

A different count gives exit `4` at `/sends/length` with the saved transaction hash and LT

The count check contributes no field comparisons

An absent value gives exit `5` and a list of missing sources, a different value gives exit `4` with both values

The optional case field `saved` pins a separate file by SHA-256 containing consecutive raw transactions, shard accounts and action lists starting at the initial state

A shorter sequence provides no evidence for the remaining requests

Validate that sequence with the same transaction checks on each run and replay, without passing saved outcomes to the model

On a difference with a saved value, report the hash and LT of the saved transaction and retain both transaction identities in the step

Report counts of comparisons for the declared paths separately for local and saved evidence, leave later steps unchecked after the first failure

The digest and transaction checks establish consistency with the supplied capture, with no claim about network inclusion

On the first difference the report gives the case, one-based step, transaction hash, LT, field path and both values

When comparing fresh runs use the ordered inputs, application data hashes and decoded outcomes because message headers can contain different wall-clock times

#### Trust and proof scope

Review the inputs, decoder, executable and emulator before use

The bundle digest identifies the saved run without authenticating its author

A match covers the selected fields and requests with `modelProof=unproved` and `tolkEquivalence=not-proved`

A separately checked rule covers only its contract and assumptions

For [ruleCheck](../tools/tolk/README.md#check-a-rule-used-by-the-model), record the exact direct adapter, call site, input types, checked declaration and digests of the library, specification, proof, compiler, typing, theorem and development executable

Use the same captured library bytes for both builds and check the receipt again on replay

Attribute a theorem only to the named library contract when the complete adapter matches

Report the connection as unknown when the model uses another wrapper

For [properties](../tools/tolk/README.md#check-a-property-on-saved-inputs), use unique identifiers, a precondition, an assertion and an optional selection of cases and one-based message numbers in each scope

Record the outcome, method, semantic version, input identity, assumptions and limits independently of the command status

A finite match, a missing value and an interrupted comparison all leave the universal claim unknown

Retain the first applicable counterexample with its input and replay command

Checked commands ignore the development cache, which retains the executable only after the driver saves a bundle

### File ownership

| Path | Owner and purpose |
|---|---|
| `Acton.toml`, `contracts/`, `tests/`, `wrappers/` | Author-owned Acton files, regenerate wrappers in a copy unless the author explicitly requests source changes |
| `rattle-tolk.json` | Models, types, cases, instances and allowed routes with paths relative to the project root |
| `verification/MODULE.bazel`, `verification/.bazelversion`, `verification/BUILD.bazel` | External module and `//:oracle` target with an untracked matching compiler checkout at `verification/.rattle/` |
| `verification/generated/` | Derived schemas, `.rt` types, name mappings, versions and input digests, committed for review |
| `verification/model/src/lib.rt` | Handwritten application rules, optionally split into modules |
| `verification/model/specs/Lib.antt`, `verification/model/proofs/Lib.antt` | Handwritten definitions, requirements and proofs outside the generator's write scope |
| `verification/src/main.rt` | Model I/O adapter, check handwritten glue and the protocol template separately |
| `verification/scope.json`, `verification/obligations.json`, `verification/toolchain.lock.json` | Reviewed properties, trusted input digests and toolchain pins |
| `.rattle-tolk/runs/<run-id>/` | Untracked evidence and reports, update `latest` atomically on completion even after failure |

### Project manifest

Proposed `rattle-tolk.json` for [Appendix A](#pilot), with a schema version independent of the Tolk ABI

```json
{
  "schema": 1,
  "profile": "ton-internal-v1",
  "manifest": "Acton.toml",
  "model": "verification",
  "roles": {
    "issuer": {"treasury": "issuer"},
    "r": {"contract": "Relay"},
    "c": {"contract": "Counter"}
  },
  "cases": [
    {"id": "single", "test": "test single", "deploy": ["c"],
     "initial": {"c": {"owner": "issuer", "last": "0", "n": "0"}},
     "roots": [{"from": "issuer", "to": "c", "type": "Add", "args": ["1","7"], "valueNano": "100000000", "bounce": false},
               {"from": "issuer", "to": "c", "type": "Add", "args": ["1","7"], "valueNano": "100000000", "bounce": false}]},
    {"id": "relay-ok", "test": "test relay ok", "deploy": ["r","c"],
     "initial": {"r": {"owner": "issuer", "issued": "0", "lastDest": "issuer", "lastDelta": "0", "failed": false},
                 "c": {"owner": "r", "last": "0", "n": "0"}},
     "roots": [{"from": "issuer", "to": "r", "type": "Forward", "args": ["1","7","c"], "valueNano": "300000000", "bounce": false}]},
    {"id": "relay-bounce", "test": "test relay bounce", "deploy": ["r","c"],
     "initial": {"r": {"owner": "issuer", "issued": "0", "lastDest": "issuer", "lastDelta": "0", "failed": false},
                 "c": {"owner": "r", "last": "0", "n": "4294967295"}},
     "roots": [{"from": "issuer", "to": "r", "type": "Forward", "args": ["1","1","c"], "valueNano": "300000000", "bounce": false}]}
  ],
  "routes": [
    {"from": "r", "to": "c", "type": "Add", "bounce": "only256"}
  ],
  "limits": {"transactionsPerCase": 256, "traceBytesPerCase": 16777216}
}
```

Role names span the project and each test binds them to its own addresses in `deploy` order

Use `roots` for the ordered application inputs after deployment and list arguments in declaration order, or supply `bodyBoc64` instead of both `type` and `args` for raw negative cases

The profile accepts internal messages in workchain `0` with `bounce=false` by default on roots, `true` requests a short bounce and ordinary scenarios cannot set `bounced` themselves

Specify `valueNano` as a decimal string when the amount matters, otherwise record the observed amount and mark exact value coverage as unchecked

The pilot makes no financial claims

Reject unknown fields, duplicate JSON keys, empty `cases`, repeated IDs, undeclared recipients, ambiguous test matches and extra roots

The order of keys in `roles` has no effect, instances of the same type use distinct addresses and a route applies only when both roles are active

Match each bounce to its originating send without granting the reverse route permission for arbitrary calls

### Build and ABI resolution

1. Read `Acton.toml` and explicit `[contracts.X].depends` edges, resolve shared sources, mappings, the standard library and freshly generated `gen/` imports inside an isolated copy, reject paths outside the project, escaping symlinks, network inputs, arbitrary hooks and source-free BoCs and never run `[scripts]` implicitly
2. Reject a build dependency cycle with its edge path, allow cycles such as `Relay → Counter → Relay` in message delivery even with empty `depends` and keep shared type imports distinct from embedding another contract's code
3. Run `acton build --clear-cache --out-dir build --output-abi build/abi --output-boc build/boc` in a clean tree and require fresh `build/X.json` with `code_boc64` and `hash`, `build/boc/X.boc` and `build/abi/X.json` for each selected contract even when the process succeeds
4. Decode one root per code BoC and compare its [cell representation hash](https://docs.ton.org/foundations/serialization/cells) across both encodings, the build hash, trace bundle and active instance code, retaining the SHA-256 of each [BoC file](https://docs.ton.org/foundations/serialization/boc) separately because serializations can differ
5. Require `abi_schema_version="1.0"`, `compiler_name="tolk"`, the pinned `compiler_version`, exact `contract_name`, `storage.storage_ty_idx` and explicit inputs
6. Resolve `body_ty_idx` in `incoming_messages[]` and `outgoing_messages[]` through local `unique_types`, `StructRef` and `declarations`, read `prefix_len`, `prefix_num`, `fields[].ty_idx`, `get_methods` with `tvm_method_id`, `parameters` and `return_ty_idx`, and `thrown_errors`, reporting missing types, duplicate identifiers and invalid indices by JSON Pointer
7. Compare resolved layouts for each route, including prefix length and bits, field order, signedness, width and encoding, then check the reviewed mapping to handwritten model fields
8. Generate canonical message, storage and getter schemas, Rattle structures and opcode constants, driver encoding tables and test vectors, validating identifiers and collisions after normalization and never inserting ABI text as source code

The example uses index `13` for `Add` at the sender and `12` at the receiver, so local numbering may change freely

A matching name cannot reconcile `uint32` and `uint64`, while renaming or swapping equal-width fields requires explicit review of the mapping even if the bits still fit

The [contract annotation](https://docs.ton.org/tolk/features/contract-abi) cannot establish how `onInternalMessage` parses its body, so check the actual bits in live emulator messages

### Supported profile

The ABI limits the observations that can receive a positive verdict and says little about internal Tolk computations

| Construct | Required semantics |
|---|---|
| Storage | One ordinary cell, no references or prefix, same flat structure at deployment and runtime, at most 1023 bits, compare every field and consume the entire slice |
| Inputs and outputs | Flat structures with distinct explicit 32-bit opcodes, empty bodies only at deployment or as declared inputs, compare bit lengths and reference counts |
| Fields | `uint8`, `uint16`, `uint32`, `uint64`, one-bit `bool` and standard internal `address` in workchain `0` without anycast, compare all 256 account bits independently of friendly encoding |
| Numbers | [TVM integers](https://docs.ton.org/tolk/types/numbers) are signed and 257 bits wide, `uintN` describes storage, use naturals and range checks before narrowing in the model and retain up to 120 bits for envelope `coins` |
| Getters | No parameters and one `int` or `bool` result, check the ID and shape and require explicit Acton assertions, record getter tests separately from proofs because raw transactions omit getter results |
| Bounces | [Only256BitsOfBody](https://docs.ton.org/tolk/features/message-handling) with an original body of at most 256 bits and no references, check `bounced`, parent, sender, `0xffffffff` and the exact returned bits without reconstructing missing data |
| Outside the profile | Different `storageAtDeployment`, a shape-changing `@abi.clientType`, custom serializers, dictionaries, optionals, complex unions, recursion, application references, rich bounces, external messages, code upgrades, extra currencies, libraries and exotic cells |

Unwrap the TON envelope before enforcing the reference restriction, since the envelope may carry the body by reference

Return `UNSUPPORTED` with a path and reason for unsupported inputs, never reduce the analysis or exclude selected cases to obtain a pass

<a id="model"></a>

## Executable specification

### Responsibilities and state

The driver reads configuration, calls Acton and Bazel, decodes TON data, checks integrity and compares observations

The Rattle model receives only the expected pre-state, input and declared context, then predicts a decision, next state and intended sends

AnTT defines an independent transition relation and proves that the Rattle function satisfies it, with no reference conditions derived from the implementation under test

Keep an expected state per address, initialized from `initial`

Resolve `issuer` against the named treasury and actual deployment address, verify each contract address from `StateInit(code, data)` in workchain `0` with no libraries or split depth and require the deployed storage to equal the initial state

Deployment never applies `Add` in the pilot

For step `i` at instance `a`

```text
expected[i] = step(modelState[a], input[i], context[i])
prove       = for all (s,m,c) in Domain: step terminates,
              Relation(s,m,c,step(s,m,c)) and there exists exactly one r with Relation(s,m,c,r)
check[i]    = pre[i] == modelState[a] AND observe(tx[i]) matches expected[i]
advance     = on match, modelState[a] := expected[i].state
```

Always advance from the prediction, since copying observed storage into the next input can hide a sequence of errors

Include every representable field value, unauthorized senders, zero, duplicates and overflowing sums in the domain

A precondition such as `requires authorized && fresh && fits` would remove the negative branches, while an internal addition helper may require `fits` once the caller proves it

### Model process protocol v1

Start the checked `bazel-bin/oracle` directly without a shell once per application transaction

Read one request from stdin, write one reply to stdout and reserve stderr for diagnostics

| Part | Encoding in transmission order |
|---|---|
| Frame | Four ASCII bytes `RTK1`, then a big-endian `u32` payload length excluding the header, then the payload of at most 65536 bytes starting with the same 32-byte canonical schema SHA-256 on both sides |
| Request after digest | `kind:u16`, `self:addr`, `sender:addr`, `bounced:u8`, `value:u128`, `state:bits`, `body:bits` |
| Reply after digest | `decision:u8` with `0` for accept and `1` for reject, `exit:u16`, `next:bits`, `count:u8` in `0…4` and exactly `count` send records |
| Send | `dest:addr`, `mode:u8`, `bounce:u8`, `value:u128`, `body:bits`, with mode `0` and bounce `0` or `1`, excluding protocol-generated returns |
| Scalars | Unsigned big-endian integers, flags `0` or `1`, amounts in 16 bytes with a zero high byte, optionally represented as two `u64` words in Rattle |
| `addr` | One zero workchain byte and 32 account bytes |
| `bits` | `u16` bit count up to 1023 followed by exactly `ceil(count / 8)` bytes, most significant bit first, zero padding on the right and no BoC terminator |

Number distinct `contract_name` values from `1` in UTF-8 byte order for `kind`

The driver checks the requested `bounce` against the scenario and passes the actual `bounced` flag and incoming value to the model

Inside `bits`, preserve the original TON layout including the 267-bit `addr_std`, using the 33-byte address encoding only for frame fields

The Rattle adapter unpacks fields according to the generated schema and invokes the pure model

Require process status `0`, matching schema digests, exact lengths, zero padding, no trailing bytes and a consistent result

An accepted transition has exit `0`, while a rejection has a declared nonzero exit, unchanged application state and zero sends

A valid frame carrying a short nonempty `Add` reaches the model and produces `400`, while a truncated frame, invalid decision, timeout or signal invalidates the run

Never pass observed post-state, exit codes, actual actions or test answers to the model

| Codec vector | Bits | Hexadecimal body |
|---|---|---|
| `Add(1,7)` | 128 | `41444431000000000000000100000007` |
| Bounced `Add(1,1)` | 160 | `ffffffff41444431000000000000000100000001` |

Test both codecs for bit-exact round trips, partial final bytes, zero length, nonzero padding, invalid sizes and the boundaries at `2^53` and `2^64 − 1`

Compare independent encodings with both `@ton/core` and an actual Acton message so a shared generator defect cannot pass by agreement

### Counter wire fixture for PR 02

Use the following proposed canonical v1 schema for the single contract test, encoded as UTF-8 without a trailing newline

```json
{"contracts":[{"errors":[400,401,402,403],"getters":[["current",130480,"int"]],"inputs":[["Add","41444431",[["q","uint64"],["delta","uint32"]]]],"name":"Counter","outputs":[],"storage":["CountState",[["owner","address"],["last","uint64"],["n","uint32"]]]}],"profile":"ton-internal-v1","schema":1}
```

The digest is `8c7e1f712debf3026fca94c4199bc6a8a38d22c29f514372b453c5dee55a0f06`

Sort contracts by name, errors by numeric value, getters by numeric method ID and input and output variants by their eight lowercase hexadecimal opcode digits

Use the tuple order shown above, retain declaration order for fields, include empty collections and use the canonical JSON rules in [trace verification](#traces)

Include the selected contract types once per project, excluding deployment addresses, local ABI indices, code hashes and test outcomes from the schema

For the isolated Counter fixture set `kind=1`, `bounced=0`, `value=100000000` and use the same `Add(1,7)` body twice

- Sender and storage owner are `0:713d9c45040471909f3db15c2c5d63e3b628ea24d9f04a6a192a82bf1ecaeafa`
- The original deployment address is `0:dc946813ee04d9a0aac53541e77b1876dc9a69add8b03c38b6010854149400d2`
- Storage occupies 363 bits in the order `owner`, `last`, `n`, moving from `(0,0)` to `(1,7)` for the two numeric fields

| Complete frame including header | Bytes | SHA-256 |
|---|---|---|
| First request | 191 | `26c1a02d925ad8bf2407bde9bd2679e3987c8970d9e61435d23012a53ad03050` |
| Accept with no sends | 92 | `e348bd6f75b8adcabfcb10db0fb9927004418cffa0fc00a8dadd302ddec95488` |
| Duplicate request | 191 | `cac6a797070fafa0a72690cb1f5a26b978dac62ea31ea4fa52817ab7d85ef9b5` |
| Reject with `402`, unchanged state and no sends | 92 | `a6bf08f6aa9a8c120951924899d9974c5c154c0311fd7deb982120e8f310c4f3` |

These vectors matched independently encoded field values and decoded Acton observations, without running a Rattle oracle

Use the fixed addresses only in this codec fixture, because the Tolk mutation changes the code hash and therefore the deployment address

For T14, derive each variant's own deployment from its build and compare it to its own trace while keeping the same model, rules and role bindings

### Reference transitions

Apply the first matching rule within each message class assuming sufficient funds and successful ordinary actions

The state includes addresses, request IDs increase strictly on acceptance and gaps are valid

| Recipient and input | Condition | Result |
|---|---|---|
| Either contract, ordinary empty body | Zero bits and zero references | Accept with unchanged state and no sends |
| Counter, ordinary nonempty body | Length other than 128 bits or opcode other than `0x41444431` | Reject with `400` |
| Counter, `Add(q, delta)` | Sender differs from `owner` | Reject with `401` |
| Counter, `Add` | `q <= last` | Reject with `402` |
| Counter, `Add` | `delta == 0` or `delta > 4294967295 − n` | Reject with `403` |
| Counter, `Add` | All checks pass | Set `last = q` and `n = n + delta`, preserve `owner` and send nothing |
| Relay, ordinary nonempty body | Length other than 395 bits or opcode other than `0x46574431` | Reject with `400`, only representable supported destination addresses are in scope |
| Relay, `Forward(q, delta, dest)` | Wrong sender, otherwise `q <= issued` | Reject with `401` or `402` respectively |
| Relay, `Forward` | Owner and `q > issued` | Preserve `owner`, set `issued = q`, `lastDest = dest`, `lastDelta = delta`, `failed = false` and send exactly one `Add(q, delta)` to `dest` with nominal value `100000000`, mode `0` and a short bounce request |
| Relay, bounced message | 160 bits, prefixes `0xffffffff` and `0x41444431`, `issued > 0`, sender equals `lastDest`, `q = issued` and `delta = lastDelta` | Set only `failed = true` and send nothing, applying it twice has the same effect |
| Any other supported bounce | Counter or a nonmatching return to Relay | Preserve application state and send nothing |

For Relay, `failed=false` means only that no matching bounce has been accepted for the latest send

Delayed bounces cannot cancel newer requests, and the protocol promises neither delivery nor balance restoration

A destination outside the declared scenario is out of scope even when the owner may choose it in Tolk

### Proof obligations

Each `obligations.json` entry identifies a module, qualified definition or theorem, statement, source paths, declared assumptions and a negative test

Include each proof in the change that introduces its rule

| ID | Claim for the checked model | Negative control |
|---|---|---|
| P1 | The pure transitions terminate with exactly one permitted result for every input and state, including rejections | Introduce a reachable panic at zero |
| P2 | Accepted `Add` changes exactly the two specified fields, preserves the counter range and strictly increases `last` | Store `q + 1` or change the upper-bound comparison |
| P3 | Unauthorized or stale ordinary `Add` and `Forward` requests preserve data and emit no application sends, owners never change | Remove the owner check or accept equality |
| P4 | Accepted `Forward` emits exactly one intent to the supplied address with unchanged `q` and `delta`, rejected requests emit none | Change `delta`, redirect the send or add a second send |
| P5 | Only a matching bounce can set the failure flag, stale and foreign bounces preserve state and matching repeats are idempotent | Remove the sender or request ID comparison |
| P6 | By induction over finite admissible model steps, `n` equals the initial value plus accepted increments and each ordinary request ID is accepted at most once per instance | Allow a repeated application of `q` |

P6 counts accepted operations separately at each address, so the same ID may appear in an accepted `Forward` and its delivered `Add`

Matching the actual delivery tree to send intents, decoder correctness, fees and network reachability remain separate checks

The proof covers neither all TON schedules nor eventual delivery of every `Forward`

### Applicability to other projects

For the single template require P1, P2, the Counter part of P3 and the Counter sequence property in P6

For the pair require all six properties, including both recipients in P3 and per-instance uniqueness in P6

For an imported application require a reviewed total transition relation, explicit state and send postconditions for each supported input, rejection behavior and the project's own invariants and negative controls

Bind each entry to its target and declared scope before running tests, reject missing or empty scopes and report the exact property IDs checked per instance

Use project-specific IDs for unrelated applications and reject an incomplete pair even when the remaining Counter checks pass

### Build evidence

Use an external module with `verification/` as the Bazel working directory

```starlark
# MODULE.bazel
bazel_dep(name = "rattle")
local_path_override(module_name = "rattle", path = ".rattle/rattle")
```

```starlark
# BUILD.bazel
load("@rattle//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "oracle",
    deps = ["@rattle//library/std", "//model"],
)
```

```starlark
# model/BUILD.bazel
load("@rattle//bazel:rules.bzl", "rattle_library")

rattle_library(
    name = "model",
    visibility = ["//visibility:public"],
    deps = ["//generated"],
)
```

Declare a public `generated` library in `generated/BUILD.bazel` without a dependency on the model

Run `bazel build --jobs=2 --define checked=off //:oracle` and retain the arguments, fresh log and executable digest

For release verification use a clean output base, a private AnTT cache, controlled rc files, default Bazel checks and no external action cache

A mismatched `REVISION` must stop the run without searching `PATH` for another compiler

- Inspect the actual target and action graph against the [Bazel rules](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/bazel/rules.bzl) and [proof actions](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/bazel/proofs.bzl), include every required module, verify the binary depends on the selected model and execute exactly the checked bytes
- Reject `.dev`, `proved=False`, `--unproved`, hidden modules, substituted binaries and a build limited to the `code` output group as proof evidence
- Exclude new axioms, FFI and open goals in the model, inspect action arguments and the contents of `NAME.verdict.axioms` when present, as an absent file alone cannot establish the axiom set
- Pin reference definitions, domain, `requires`, `ensures`, dependencies, obligations and matching proofs, require separate review for specification changes and trace every property to a checked obligation beyond a theorem name or termination claim
- For a standalone AnTT project optionally run [`antt report --declared --no-cache DIR`](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/antt/docs/tooling.md), require process code and `exit_status` of `0`, `verdict="accepted"`, all expected modules checked and no errors, skips, holes, new axioms or caught failures
- Use Bazel for generated Rattle declarations in their own environment, since running `antt report` on an arbitrary `proofs/` directory cannot reproduce it and the [alpha.0 compiler archive](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0) omits the standalone AnTT CLI
- Include TON decoding, model I/O, file selection and comparison in the trusted boundary, identify claims left unchecked by `#[unconfined]` wrappers and test the codecs, schema integrity and sensitivity to mutations separately

<a id="traces"></a>

## TON trace verification

### Capture and validation

Build in an isolated copy, generate wrappers and run the [Acton command](#pilot) below

Match each required JUnit case to exactly one `*_trace.json` by full test name and the bundle's `name`, checking for collisions after filename conversion

Fail closed on missing tests, an empty suite, absent traces, unexpected `failed_messages`, positive `skipped_traces_count`, truncated JSON or test failures

Additional tests must pass and the report must state which of them the model covered

Reconcile the reported JUnit totals for each suite and file with the actual test outcomes before classifying a failure

Then require exactly one result per declared test in manifest order, even when Acton exits with an assertion failure

For a missing or repeated result return `5` with `JUNIT_CASE`, the case ID, the number of results found, any failed test names and the Acton status when available

Accept flat Acton suites only, reject nested suites and unsupported outcome attributes with `JUNIT_INVALID`

A skipped or disabled test makes the evidence incomplete even when another test failed, return `5` with `JUNIT_SKIPPED` after reconciling the counts

Reject duplicate keys in raw trace JSON with `TRACE_INVALID` before reading the skipped count

Contradictory counts give exit `5` and a complete failed assertion gives exit `1`

| Step | Check | Reason |
|---|---|---|
| Read raw evidence | Decode `raw_transaction` with `loadTransaction` and `shard_account_before` and `shard_account` with `loadShardAccount` from base64 BoCs, distinguishing an inactive pre-deployment account from missing evidence | `dest_contract_info` is a hint, identify the application by address and code hash |
| Reconcile state | Check account address and logical time (LT), match `stateUpdate.oldHash` and `stateUpdate.newHash` to the corresponding Account cells inside ShardAccount, verify code, application data and continuity per address across roots | ShardAccount, Account and application data have distinct hashes |
| Build the tree | Use `(case ID, trace index, LT)` as a local key, keep LT as a string or `bigint`, verify reciprocal `parent_transaction` and `child_transactions` links and reject cycles, duplicates, orphans and gaps | LT order alone cannot establish causality |
| Match deliveries | Read outgoing messages from the raw transaction, match each internal output to one child input by original message cell or full canonical content including source, destination, flags, `created_lt`, amount, body and init, reject ambiguity and check the route | Opcode and `q` may recur across addresses and reserialization can change packing |
| Initialize | Label treasury deployment separately, allow only declared setup operations, verify addresses, code, data and deployment status and initialize expected states | Silently ignoring unknown operations inflates coverage |
| Compare | Verify roots against the manifest and child inputs against their parent's predicted sends, then compare decision, exit, full storage, actions, outputs, recipients and bounces | A failing recipient cannot roll back a completed sender transaction |
| Close the case | Account for every expected and actual application event exactly once, require no pending deliveries and retain both the shortest failing prefix and the complete original trace | Missing evidence at the end cannot count as success |

Validate the whole evidence structure before claiming a mismatch, then compare in manifest case order, trace array order and increasing numeric LT within each trace after verifying parent precedence

Stop advancing expected state at the first discrepancy and record the path from the root, the last matching step and the remaining unverified suffix

### Transaction outcomes

- For successful pilot transactions require an executed successful compute phase with exact exit `0`, an action phase with `success=true`, `valid=true`, `resultCode=0` and `skippedActions=0`, an active account and no abort, while the general decoder distinguishes TVM success codes `0` and `1`
- For an expected application rejection require a declared [developer exit code](https://docs.ton.org/tvm/exit-codes) in `256–65535`, including `400–403` in the pilot
- Require the exact compute exit, `aborted=true`, no action phase or application action list and unchanged application data, retaining balance, storage fee and LT changes separately
- An expected rejection passes its negative case only when the contract executes that branch, so compilation errors and gas exhaustion cannot substitute for it
- Distinguish compute success followed by action failure, skipped compute, insufficient bounce funds, destruction and incomplete branches using the [phase rules](https://docs.ton.org/foundations/phases), [transaction layout](https://docs.ton.org/foundations/messages/ordinary-tx) and [TVM exit codes](https://docs.ton.org/tvm/exit-codes)
- Decode `actions` as an OutList on every successful step including zero predicted sends, compare its cell hash as an unsigned 256-bit integer with `actionListHash` and compare ordered mode, nominal value, destination and body with the prediction
- Reject any extra action including reserve and setCode, then match the actual emitted message to the delivered input, counting protocol bounces separately
- Record both the intended and delivered amount, the pilot sent `100000000` under [mode 0](https://docs.ton.org/foundations/messages/modes) and delivered `99933333` under its pinned network configuration, which establishes no general fee rate
- Check [internal message](https://docs.ton.org/foundations/messages/internal) fields `bounce` for a requested return and `bounced` for a returned message, and inspect `bouncePhase` separately
- For `relay-bounce` require successful bounce creation after Counter rejects the request, exactly one delivery back to Relay and a change to `failed`, since `0xffffffff` alone proves no return

Start with 256 transactions, 16 MiB of raw trace JSON per case, tree depth 64 and 10 seconds per model invocation

Count setup transactions in resource limits, measure depth in edges from the root and return `RESOURCE_LIMIT` with the stopping point for any exceeded bound

These are tool limits independent of TON protocol limits

### Reproducibility and caches

Fix `testing.setNow(1750000000)`, `testing.setRandomSeed(42)`, `--fuzz-seed 42`, input order and the bundled Acton network configuration

For a replacement configuration retain its BoC and digest, include the version and contents of `.acton` in the lock and exclude live forks, wall-clock inputs, external wallets and secrets

In two baseline runs transaction time stayed at `1750000000`, while harness-generated inputs varied in `createdAt` and consequently changed raw transaction hashes

1. Within one run, keep original JSON, BoCs, JUnit, logs and checksums, verify all internal hash links before normalization and require exact equality when reading the same bundle again
2. Across runs, compare canonical addresses, code, application states, root order, edges, senders, recipients, request IDs, bit-exact bodies, amounts, phase results and flags

Only a versioned normalizer may exclude temporary paths, durations, synthetic root creation times and derived raw hashes

If logic depends on an excluded time the profile cannot apply, and code and application state hashes must always remain visible

| Cache | Key inputs |
|---|---|
| Tolk | Sources and imports, mappings, Acton, standard library, flags and embedded dependency code |
| Generation | Resolved ABI schema, generator version and explicit mappings |
| Proofs | Rattle revision, Bazel and rules, definitions, model code, adapter, obligations and the generated interface actually used |
| Tests | Contract code and model executable, all tests, initial data, network parameters, seeds and driver |

Hash actual bytes including uncommitted changes, sort relative paths by UTF-8 bytes and hash a sequence of length-prefixed paths and contents with SHA-256

Use unsigned big-endian 64-bit byte lengths for both fields and canonical UTF-8 JSON with keys sorted by UTF-8 bytes, unchanged array order, no floats and no insignificant whitespace

Exclude the contract BoC digest from the proof key when the rules and schema stay unchanged, but rerun TVM and comparison after any `.tolk` edit

For T17 change the width of `CountState.n` to test the [layout diff](../tools/tolk/src/generate.ts), then restore it before the [reviewed rename](../tools/tolk/tests/compat/regenerate.ts) of `Add.q` to `requestId` at both ends of the route

[Tolk fixed-width integers](https://docs.ton.org/tolk/types/numbers) determine the serialized width while the [Counter guard](../tools/tolk/examples/pair/contracts/Counter.tolk) determines the arithmetic limit

The [adapter](../tools/tolk/examples/pair/verification/src/main.rt) expects 363 bits for Counter storage, widening the field to 64 bits requires a separate review of the 395-bit layout

Repeat the final release check with cold caches

<a id="reports"></a>

## Reports and replay

Expected abbreviated `check --json` output for the mutated Counter once the driver exists

```json
{
  "schema": 1,
  "command": "check",
  "status": "fail",
  "profile": "ton-internal-v1",
  "modelProof": "proved",
  "tolkEquivalence": "not-proved",
  "traceCheck": "mismatch",
  "case": "single",
  "traceIndex": 2,
  "lt": "3000000",
  "instance": "c",
  "message": {"type": "Add", "q": "1", "delta": "7"},
  "error": {"code": "STATE_MISMATCH", "path": "/c/last", "expected": "1", "actual": "2"},
  "replay": "rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case single"
}
```

`traceIndex` is zero-based and the complete report adds `runId`, exact versions and revisions, hashes, obligations, assumptions, coverage metrics, paths and stage results

| Field | Values |
|---|---|
| `modelProof` | `proved`, `rejected`, `unproved`, `not-run` |
| `traceCheck` | `matched`, `mismatch`, `incomplete`, `not-run` |
| `tolkEquivalence` | Always `not-proved` in this version |

| Process exit | Meaning |
|---|---|
| 0 | The command completed its requested work, with `check` requiring `proved`, `matched`, every applicable obligation and complete coverage of the declared cases |
| 1 | Contract source build or Acton assertion failed |
| 2 | Invalid configuration, unsupported type, incompatible route or unknown schema version |
| 3 | Missing model or proof, failed obligation or changed proof assumptions |
| 4 | Complete and trustworthy observations disagree with the model |
| 5 | Inconclusive because a tool, limit, missing or corrupt evidence, incompatible tool version or invalid model protocol prevents a verdict |

Record the original subprocess exit codes and give infrastructure failures precedence when the evidence needed for a conclusion is missing, even if a log contains the expected text

An empty declared case list is a manifest error with exit `2`, while a valid selection that yields no test evidence gives `5`

A complete JUnit report with a failed assertion gives `1`, while missing output after a killed process gives `5`

For multiple substantive failures return the first in stage order and list the rest observed, preserving the distinction between an invalid declared route (`2`), an unexpected observed destination (`4`) and a missing delivery record (`5`)

### Evidence bundle

Store a relative file inventory with byte sizes and SHA-256 digests, the normalizer version, schema, test parameters, raw trace references, model and toolchain identities, report path and replay command in `bundle.json`

Read the manifest and proof inputs from private copies and keep those copies with the run

Keep every validated file under `verification/`, including the generated interface, build files, adapter, model bodies, AnTT definitions, proofs and lock

Recompute the model key from the saved lock and the exact input bytes before opening the matching local executable

Record the command, source digest, manifest digest, Node version and development flag in both the index and the report

Check Acton, Tolk, Bazel and the Node major against the saved lock, independently of later edits to the project

Validate all trace structures and getter assertions before comparing the first case

An absent getter assertion leaves coverage empty even when it belongs to a later case

Only after the getter checks pass, derive `additionalTests` from JUnit and `uncheckedAmounts` from the manifest and compare both lists with the saved report

Record completed IDs in `coverageOrder` in manifest order, including numeric IDs such as `10`, `2`, `1`

Identify the first changed, missing or reordered case and name the first surplus ID when the completed prefix agrees

Replay verifies the proof status, command result, stage results, ordered coverage and the first discrepancy against the original evidence before returning the selected case

For a mismatch compare the case, instance, trace index, LT, causal path, message, error and expected and actual values

A completed case before the failure remains available for replay

Apply the same check to deterministic comparison failures with exits `2` and `5`

If the model fails to start, exits unexpectedly or times out during replay, report the current process error with exit `5`

For an interrupted original run, bind the case and process diagnostic to the index and verify only the completed prefix

Replay preserves that interruption even after repair and a fresh run establishes a new result

Set `interruptionSource` to `saved` for the recorded error and `live` for an interruption during replay

An oversized model response gives `WIRE_LENGTH` and must be checked again on replay

The index cannot authenticate its own contents, use `--bundle-sha256` with a digest kept outside the bundle to detect a rewritten index before reading its inventory

Return `2` with `CASE_NOT_COMPARED` for a case after the first failed comparison

Check the recorded assumptions and exclusions against the profile and identify the first case whose coverage differs

If trace validation fails before comparison, keep the report and raw evidence without a replay command or bundle index

For a missing build artifact return `5` with `TRACE_MISSING` and a run-relative `error.path`, keep `TRACE_CASE` for a missing named test trace

Reject duplicate paths, absolute paths and paths or symlinks escaping the bundle, keep the index outside its own digest inventory and publish no keys, environment contents, private paths or confidential sources

Use a run-specific path for durable reports even when the interactive command shows `latest`

Replay verifies file digests and uses an already installed local model with the recorded revision and executable digest, never executing a program or command supplied by the bundle

Prepare dependencies before going offline, return `5` for corrupted or incomplete evidence and `4` for a reproduced mismatch

<a id="forks"></a>

## What to reuse from other forks

The original survey covered 18 pages of the [Anthropic fork list](https://api.github.com/repos/anthropics/rattle/forks?sort=newest&per_page=100&page=1) around 16:04 UTC on 20 December 2026

Of 1,795 unique entries, 194 had a push after fork creation, adding 57 candidates to the earlier list of 137

That filter identifies repositories to inspect and does not count independent implementations

The survey checked names, descriptions, topics and default branch metadata, then sampled code, PRs and additional branches

It found no ready Tolk adapter or formal TON TVM model in the indexed code of Ever Guild, Open Rattle, rattlelang, New1Direction and the other sampled candidates

The search did not cover every branch, and occurrences of TVM in the x86 model are unrelated to TON

| Priority and source | Useful technique | Decision |
|---|---|---|
| A · [Solizardking differential tests](https://github.com/Solizardking/rattle-clawd/blob/b2cde5348a1d03451bae6435ebdd084c563de721/rattle/rattlesnake/difftest/README.md) | Feed the same input to a model and an independent implementation, compare all observable effects, retain the seed and separate original work from changes in [UPSTREAM.md](https://github.com/Solizardking/rattle-clawd/blob/b2cde5348a1d03451bae6435ebdd084c563de721/rattle/rattlesnake/UPSTREAM.md) | Adapt the test layout and provenance record, the [original rattlesnake](https://github.com/BastianMIllan/rattlesnake/tree/e1e64daaab56727fb781c96eefd8a75c8b6f721a) targets Solana sBPF and copied Agave and difftest code provides no TON proof |
| A · [rattlelang by @raxosiris](https://github.com/rattlelang/rattle/blob/4a2baade8e2a8d87479eac222285cfb88cc8144f/rattle/tests/programs/separate/repair.md) | Establish a baseline, make one change, check the exact failure and restore the implementation with unchanged specs and proofs | Apply to every port and count only actual checked builds as proof evidence |
| A · [pmarreck negative tests](https://github.com/pmarreck/rattle/blob/a9ccfc57d3de8faf7de66074506de59acda283ea/lab/determinism/domain/check) | Private copy, isolated cache, five distinct mutations and a named theorem check | Apply to P1–P6, excluding syntax errors, timeouts and memory failures from proof rejections |
| A · [New1Direction rattle-gate](https://github.com/New1Direction/rattle/blob/62deeb2f93e7f30cd30a8545ff990baf9ffdca8a/tools/rattle-gate/src/main.rs) | Pin requirements, show a reachable success case and detect trivial substitutions and weakened claims | Use a small local obligation format given the generator's numeric limits for TVM arithmetic |
| A · [sujayakar inputs-hash](https://github.com/sujayakar/rattle/blob/ed7ea9d2871634f78cc06285eb6d7ae4994e086f/docker/toolchain/inputs-hash) | Separate expensive build inputs from fast tests on hosted runners | Include actual edited files and cases locally, since the source implementation reads the Git tree and excludes tests |
| B · [crane-valley by @kiyoaki](https://github.com/crane-valley/rattle/blob/a1f0364ebb7f53fd5bad05c8547a419b8454cfb4/distribution/package.sh) | Gate publication on checks, describe contents and reproduce packaging | Apply to `rattle-tolk` without treating external prechecked libraries as trusted evidence |
| B · [Open Rattle PR 166 by @bayrameker](https://github.com/openrattleorg/rattle/pull/166) and [source commit](https://github.com/openrattleorg/rattle/commit/60a612609d6e7ad9ea12ad646726c029a707a345) | More detailed goals in AnTT project JSON, with some import-only modules still reduced to a count | Consider a separate port if diagnostics need it, rebuild AnTT, compare cold and warm cache reports and retain failure on open goals |
| C · [Open Rattle diagnostic index proposal](https://github.com/openrattleorg/rattle/blob/4f92c8eb293c9d00264c11250b2fa306f30889aa/rfcs/0000-diagnostic-index.md) | Retain original evidence and locate details with JSON Pointer | Apply the format idea to [reports](#reports) without a code port |

Keep [Ever Guild](https://github.com/ever-guild/rattle/tree/a80e68c4d8b18dead6c6678563aabcd4c1197404) as the base and use its Rattle rules with the TON toolchain for the first implementation

Document borrowed ideas even when no code moves, keep [Open Rattle PR 166](https://github.com/openrattleorg/rattle/pull/166) optional and treat ARM64 and WASM as separate host targets that do not produce TVM BoCs

<a id="history"></a>

## History and attribution

Follow the [Ever Guild contribution rules](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/CONTRIBUTING.md) and discuss public interfaces and proof boundaries before changing semantics

Preserve ancestry when merging Anthropic updates and prepare third-party ports on a topic branch before integration

1. Record each source in `tools/tolk/UPSTREAM.md` as `idea`, `port` or `adaptation`, including the original project, PR, intermediary repositories, full commit IDs, paths, author, license, rationale, changes, test and rollback procedure
2. Verify the primary source and capture the minimal regression and expected failure beforehand, using a separate test environment for prolonged work and keeping the main series green with a baseline test or a test alongside the fix
3. Use `git cherry-pick -x` for a complete patch, preserve the original author and author date and commit local compatibility changes separately
4. Preserve separable contributions in distinct commits, use `Co-authored-by` only for actual joint authorship when work is inseparable and credit ideas without copied code through `Inspired-by`
5. Keep one logical step per commit, fold only your own fixes to that step, retain copyright, SPDX, LICENSE, NOTICE and meaningful trailers and document changed third-party files under the applicable license including [Apache-2.0 section 4](https://www.apache.org/licenses/LICENSE-2.0#redistribution)
6. Preserve separate authorship through merge, never present an original signature as valid for a rewritten object and compare authors, patches and changed paths before submission
7. Run focused checks at each step and the complete suite at the tip, link both commit ranges and CI runs in the PR and coordinate any later rewrite of a reviewed branch

Keep published tags, pinned versions and shared history intact, reverting defects and issuing the next version

For a future port the maintainer supplies `REMOTE`, `BRANCH`, `SOURCE_SHA` and `TOPIC` from a verified upstream

```bash
set -euo pipefail
git fetch origin main
git fetch "$REMOTE" "$BRANCH"
git merge-base --is-ancestor "$SOURCE_SHA" FETCH_HEAD
git show --format=fuller --stat "$SOURCE_SHA"
base=$(git rev-parse origin/main)
git switch -c "port/$TOPIC" "$base"
git cherry-pick -x "$SOURCE_SHA"
before=$(git rev-parse HEAD)
# Add local compatibility and regression tests in separate commits
git rebase -i "$base"
git range-diff "$base..$before" "$base..HEAD"
git log --format=fuller "$base..HEAD"
git diff --check "$base" HEAD
```

After a conflict check the source reference manually as described in [git cherry-pick](https://git-scm.com/docs/git-cherry-pick)

If splitting a patch, preserve each contributor's authorship and `Upstream-Commit: <full SHA>` on each part and attach a diff of omitted changes with reasons

[git range-diff](https://git-scm.com/docs/git-range-diff) compares patch series, while authorship and semantics still need review

<a id="version"></a>

## Versions and publication

| Release line | Compatibility | Exit criteria |
|---|---|---|
| `1.0.0-alpha.X` | Resolve open issues and extend platform support, document every incompatible change including file formats with a migration example, compatibility remains experimental | Selected platforms and required cases work, limits are public and each blocker is fixed or explicitly deferred with reasons |
| `1.0.0-beta.X` | Proposed support for reading the previous beta's projects, stable commands and CI exit codes and previously documented required report fields, with tested converters for schema changes and no stability guarantee for caches, proof internals or debug fields | Approve the public API, platforms, supported Acton and Tolk ranges, migrations, guarantees and residual risks, verify clean installation and upgrade from the last beta |
| `1.0.0` and later | Follow [SemVer 2.0.0](https://semver.org/) with patch for compatible fixes, minor for compatible additions and major for breaking public API changes | Version dependencies independently and treat removal of a supported profile or a change to the meaning of a pass as a public contract change |

The proposed alpha.2 supports local TVM development on Linux x86-64 with AVX2, leaving further host ports to the alpha roadmap

Publish a compatibility table for the CLI, exit codes, project and report schemas, templates, handwritten model API and profile boundaries

The contract revision, ABI, deployed account state and Rattle version evolve independently

Upgrading the tool performs no on-chain migration

### Current behavior and proposed changes

The draft used the [original selector](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/.github/scripts/version.py) and [original release workflow](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/.github/workflows/release.yml)

At [revision `5a82878c`](https://github.com/ever-guild/rattle/tree/5a82878cf9dcbedc0a68faa02d37857f62b466fb) on 20 December 2026 the [selector](https://github.com/ever-guild/rattle/blob/5a82878cf9dcbedc0a68faa02d37857f62b466fb/.github/scripts/version.py) supports alpha and stable tags and the [workflow](https://github.com/ever-guild/rattle/blob/5a82878cf9dcbedc0a68faa02d37857f62b466fb/.github/workflows/release.yml) also accepts an untagged build

The [current policy](https://github.com/ever-guild/rattle/blob/5a82878cf9dcbedc0a68faa02d37857f62b466fb/CONTRIBUTING.md#releases) publishes both channels as regular GitHub releases marked Latest and the [installer](https://github.com/ever-guild/rattle/blob/5a82878cf9dcbedc0a68faa02d37857f62b466fb/docs/index.md) resolves Latest by default or accepts an explicit alpha or stable tag

The default `source=auto` looks for an eligible private build at the exact candidate commit and falls back to a hosted build when none is available

A successful import job with no selected run supplies no compiler, so use the same compiler selection condition as [publish](https://github.com/ever-guild/rattle/blob/5a82878cf9dcbedc0a68faa02d37857f62b466fb/.github/workflows/release.yml#L204-L210) for the Tolk verification job, allowing that job to run in untagged build mode as well

The original proposal would publish alpha and beta with `--prerelease --latest=false`, which would change that policy

On 21 December 2026 the maintainer chose to keep the existing Latest policy for alpha.2, including experimental builds

Select a stable release by its exact tag independently of the Latest badge and verify this choice in T20

### Version rules for PR 08

- Extend the selector, selector tests, release workflow, `CONTRIBUTING.md`, `docs/index.md` and installation links for beta and explicit expected-version validation, retaining support for older compiler-only archives
- Start each channel at zero, increment numerically and test `alpha.9 → alpha.10`, `alpha.10 → beta.0`, `beta.0 → beta.1` and `beta.1 → 1.0.0`
- Reject leading zeros, a return to alpha after beta and any new prerelease of a stable core, require an explicit beta readiness decision before stable `1.0.0` and create no tag for `build`
- Require a successful `1.0.0-alpha.1` release whose commit is an ancestor of the candidate, fetch all tags and require the computed version to match the requested version exactly
- If publication stopped after tag creation, allow `prepare` and `publish` to exclude only the requested tag from version selection and only when it points to the tested commit and no published release uses it
- Repeat the check immediately before publication under the release concurrency lock and stop on a mismatch without silently advancing the number
- Honor an explicit installation tag exactly and select a tool release only when every required asset is present, resolving the source revision from the verified tag independently of any similarly named branch

### Candidate assets

| Asset | Verification |
|---|---|
| `rattle-linux-x86_64.tar.gz` and `SHA256SUMS` | Keep the current compiler format and a checksum file covering only the compiler archive so the old installer still works |
| `rattle-tolk-linux-x86_64.tar.gz` and `SHA256SUMS.tolk` | Include the CLI and pinned runtime dependencies, templates, schemas, lock, instructions, licenses and `REVISION`, checking Acton and Node.js as external dependencies |
| `verification-summary.json` | Identify the candidate commit, both archive digests, exact tool versions, applicable obligations, T01–T20 outcomes, evidence locations, skipped checks and trusted components |

Both archives and the source checkout must identify the same Git commit

Test installation into an empty directory and publish the exact verified bytes without rebuilding them after approval

For a defective release record the issue in the changelog, recommend the previous exact working tag and ship the fix under the next version

<a id="plan"></a>

## Implementation plan

Start with one transition and one reproducible defect on an existing versioned compiler before investing in a general generator, another compiler port or a new language

| PR | Scope | Evidence required before merge |
|---|---|---|
| 01 · Fixtures | Add `tools/tolk/examples/{single,pair}/`, `tools/tolk/fixtures/`, the tool lock, scope and source register, reproduce both appendices | Both Counter variants pass three Acton tests with different `last` values, the guard passes, fails at the named obligation and passes again |
| 02 · Counter | Build `tools/tolk/examples/single/verification/` with a handwritten interface, `Add` and a separate `oracle`, covering freshness, range, authorization and complete results | Check P1–P3 for Counter, reject a single mutated branch at the expected obligation, record peak memory, time and executable digest |
| 03 · First comparison | Implement `tools/tolk/src/{acton,trace,wire,compare}/`, decode `single`, call the checked binary and distinguish tool failure from rejection | Accept the original request, reject its duplicate and return `4` at the first mutated storage write without hardcoded driver results |
| 04 · Schema and generation | Add `tools/tolk/src/{manifest,abi,generate}/` and `schemas/`, replace the handwritten interface and implement `init`, `build` and `generate` | Regeneration leaves a clean tree, ABI drift yields a readable diff and tests cover cell boundaries, indices, addresses and swapped equal-width fields |
| 05 · Multiple contracts | Add per-address state, separate build and message graphs, send and bounce comparison, the Relay model and remaining obligations | Check P4–P6 and extend P1 and P3 to Relay, match both relay cases step by step and detect swapped roles, bad bodies, missing deliveries and extra sends |
| 06 · Negative cases | Add `tools/tolk/tests/{mutations,limits,compat}/`, immutable test requirements, expected diagnostics and model-level message permutations | Catch every applicable [negative case](#accept) for the intended reason and distinguish an absent compiler from a rejected proof |
| 07 · Developer experience | Complete `doctor`, `new`, `check`, `replay` and `lock`, JSON reports, templates, installation and third-party import documentation | Create and replay a project in an empty directory, import a third schema without driver edits and change Tolk without a bootstrap |
| 08 · Distribution | Add a dedicated Tolk verification workflow and the [release changes](#version) | Run `build`, reinstall the exact candidate assets, pass [T01–T20](#accept), retain the report and matching commit and obtain the maintainer's publication decision |

PR 03 establishes value for one contract, PR 05 for a system and PR 08 for distribution

If the target machine cannot finish a required proof, keep the work experimental, split the proof into smaller units and measure again

Track the [Open Rattle diagnostics port](https://github.com/openrattleorg/rattle/pull/166), a separate TVM implementation and other architectures independently

### Implementation decisions and deliverables

| Due by | Required deliverable | Acceptance check |
|---|---|---|
| PR 01 | Reviewed fixture inventory with original and mutant code hashes, identical ABI bytes, test names, expected diagnostics, exact dependency lock and commands | Recreate both fixtures without relying on local paths or prior caches |
| PR 02 | One shared schema digest and checked-in binary request and response vectors for acceptance, stale ID, malformed body and overflow | Both codecs agree on values and reject truncation, excessive sizes, nonzero padding and trailing data |
| PR 03 | Manifest binding, ordered trace traversal and a report tied to the exact model binary | The same executable yields a matched original and `STATE_MISMATCH` at `/c/last` on the mutation |
| PR 04 | Versioned schemas for project, resolved ABI, obligation registry, tool lock, report and replay bundle with positive and negative fixtures | Validate the examples and reject unknown fields, duplicates, bad references and unsupported versions |
| PR 05 | Per-instance property coverage and expected message accounting | A missing child or an uncovered recipient prevents a positive verdict |
| PR 08 | Recorded decision on Latest and beta, plus installer and release tests for the chosen policy | Explicit stable and experimental selections remain distinct and neither can overwrite a published tag |

### CI and resource budget

- On every PR, check JSON schemas, clean generation, TypeScript types, captured vectors, simulated tool errors, the Tolk build and three real Acton tests, verify that user sources stay unchanged and avoid private npm registry dependencies
- On model, ABI or driver changes build the checked libraries and executable with a matching pinned compiler, run positive and negative cases and compare actual traces, selecting a matching tree build when Rattle, AnTT or x86 dependencies change
- Before tagging, add `tolk-verify` to the [release workflow](https://github.com/ever-guild/rattle/blob/5a82878cf9dcbedc0a68faa02d37857f62b466fb/.github/workflows/release.yml) after either a successful `compiler` job or a verified `import`, and require explicit success from the chosen producer and `tolk-verify` in `publish`
- Keep bootstrap comparison, enforce the existing provenance and unchanged-input checks for `stage1_run`, validate a private build against the exact candidate revision and run all `tools/tolk/` checks on either path
- Reuse compatible build and model keys across tests, separate library checks from executable builds and avoid bootstrapping on contract-only changes
- Start small runners with one Bazel job, measure peak RSS and time by stage and record AnTT's internal thread count independently
- Run PR builds without secrets or a write token, keep unreviewed branches outside privileged jobs and prepare dependencies separately from isolated experiments with trusted inputs, private caches, no keys and no network RPC

Isolation and resource limits leave the [research toolchain's trust assumptions](https://github.com/ever-guild/rattle/blob/a80e68c4d8b18dead6c6678563aabcd4c1197404/rattle/docs/THREAT_MODEL.md) in place

<a id="accept"></a>

## Acceptance matrix

For every test record the input, expected reason, actual field or diagnostic and evidence location

For each mutation run a known-good baseline, change only the named input and require success again after restoration

Lock requirements, allowed assumptions and tool versions while including the implementation bytes in build keys and run reports

A code change must trigger a new check against unchanged expectations, so a changed implementation digest alone cannot count as detecting the defect

| ID | Input or change | Acceptance criterion |
|---|---|---|
| T01 | Fresh single and pair projects in a path containing spaces | Install without manual edits and cover every declared case, the combined pilot has `4 + 5 + 6` transactions including setup and `2 + 2 + 3` application steps |
| T02 | Zero, exact limit and overflow for `Add` | `n=0, delta=0` gives `403`, `n=4294967294, delta=1` reaches the maximum and `delta=2` gives `403` with unchanged data |
| T03 | Unauthorized sender, stale, repeated and maximum `q`, and `q` above `2^53` | Check `401` before `402` for a stale unauthorized input, no sends on rejection, no truncation and no wrap from maximum to zero |
| T04 | Unknown opcode, short or long body, unexpected references | Supported nonempty malformed bit strings give `400`, application references and invalid destination encodings give `UNSUPPORTED`, test empty bodies separately |
| T05 | Accept `q=1` and `q=2`, then repeat the second request | Both updates appear, the duplicate preserves state and the extra test stays separate from the original three-test demonstration |
| T06 | Unauthorized Relay caller and repeated `Forward` | Exact `401` and `402` respectively, no delivery to Counter and unchanged `issued` |
| T07 | Relay to Counter with both success and overflow | One child call on success, on overflow `403` followed by a bounce, Relay retains `issued` and sets `failed`, all Counter fields stay unchanged |
| T08 | Stale, foreign and repeated bounces, `q=0` and matching ID with wrong `delta` | Detect missing sender and ID checks in the pure model, label synthetic inputs separately from observed TON deliveries |
| T09 | Direct calls to two Counter instances with distinct addresses and initial data | Independent states, deterministic binding under JSON key reordering and detection of a substituted address |
| T10 | Renumber local ABI types, change field width or duplicate an opcode | Equivalent layouts pass, incompatibility gives `2` before execution, reject missing storage, unknown schemas and custom packing |
| T11 | Cycle in `depends` and a valid return route | Build cycle gives `2` and its path, message traversal terminates after the bounce |
| T12 | Truncated branch, invalid parent, duplicate LT in a trace, damaged BoC, foreign code hash or empty JUnit | Return `5` with the exact integrity error and no model mismatch verdict |
| T13 | Successful compute followed by action failure, skipped compute or insufficient bounce funds | Record the exact phase and return `5` for an execution outside the modeled conditions, distinguishing actual runs from decoder-only fixtures |
| T14 | Mutate only Tolk in [Appendix A](#pilot), keeping the three tests and original model | Identical ABI, passing JUnit, new code hash bound to its own build, first difference `/c/last`, exit `4` and the same result on replay |
| T15 | Change only Rattle implementation behavior to break each of P1–P6 | Require exit `3` and the registered module, definition, goal and rejection kind in JSON, exclude syntax errors and interruptions and list any overlapping obligations for a P6 step mutation |
| T16 | Weaken a statement under the same name, enable `.dev`, add an axiom, hide a module or substitute the executable | Lock or proof checks prevent success, artifact substitution returns `5` |
| T17 | Two clean runs, one cached run, then a Tolk-only body edit and a shared structure edit | Equal inputs have equivalent normalized observations, the changed body runs again and a schema change rebuilds affected models |
| T18 | Import an independent toggle with `bool`, `uint16` and a 32-bit opcode | Handwritten specification, model and proof work with generated types and trace comparison without driver changes or Counter-specific tables |
| T19 | Exhaust memory or limits, remove a tool, supply an incompatible version, kill a process or leave no tests to run | Return `5` with the stage, never `pass` or `modelProof=rejected` without a substantive proof rejection |
| T20 | Install candidate archives and exercise channel selection | Verify checksums and `REVISION`, keep the old installer working, preserve explicit stable selection under the agreed Latest policy and refuse to overwrite a published tag |

### Release decision

Require recorded passes for T01–T20, checked example obligations, detected negative controls, both templates running from the installed candidate and no skipped mandatory stage

List trusted components, profile limits and unproved claims in the report

Any failed or skipped mandatory stage leaves the candidate in `build` mode

<a id="pilot"></a>

## Appendix A – Reproduce the Tolk defect

This standalone experiment uses no RPC endpoints, keys or network transactions and is unsuitable for managing funds

Acton generates the wrappers and the script extracts both complete contracts and the tests from this Markdown file

### Run from the directory containing this file

Use Linux x86-64, Bash, awk, Git, Node.js 24 with npm, curl, tar and sha256sum

The first run downloads the [official Acton 1.2.1 archive](https://github.com/ton-blockchain/acton/releases/tag/v1.2.1) and npm packages into a fresh experiment workspace

The direct dependencies are pinned and npm writes a lockfile, commit the reviewed lock in PR 01 and switch to `npm ci`

```bash
set -euo pipefail
spec="$PWD/tolk.spec.md"
test -f "$spec"
lab=$(mktemp -d)
printf 'Workspace: %s\n' "$lab"
cd "$lab"
asset=acton-x86_64-unknown-linux-gnu.tar.gz
curl -fsSL "https://github.com/ton-blockchain/acton/releases/download/v1.2.1/$asset" -o acton.tgz
echo '490d6763dcfe148e9c8346e3d56c398e950552d329a768b7e9168d4dd54afe3f  acton.tgz' | sha256sum --check
tar -xzf acton.tgz ./acton
export PATH="$lab:$PATH"
acton --version
acton new skeleton --template empty --name skeleton
mkdir -p pilot/wrappers
cp -R skeleton/.acton pilot/
for name in pilot/Acton.toml pilot/contracts/{types,Counter,Relay}.tolk pilot/tests/flow.test.tolk inspect.cjs; do
  mkdir -p "$(dirname "$name")"
  awk -v name="$name" '
    $0 == "#### `" name "`" { start=NR+3; count++ }
    start && NR>=start && /^```$/ { start=0; next }
    start && NR>=start { print }
    END { if (count!=1 || start) exit 1 }
  ' "$spec" > "$name"
done
echo '{"private":true}' >package.json
npm install --ignore-scripts --no-audit --no-fund --save-exact @ton/core@0.63.1 @ton/crypto@3.3.0
cp -R pilot mutant
sed -i 's/s.last = a.q;/s.last = a.q + 1;/' mutant/contracts/Counter.tolk
for variant in pilot mutant; do
  (
    cd "$variant"
    acton build --clear-cache --out-dir build --output-abi build/abi --output-boc build/boc
    acton wrapper --all
    acton test --fuzz-seed 42 --reporter junit --junit-path build/junit \
      --save-test-trace build/traces --no-studio-reporting
    head -n 2 build/junit/*.xml
  )
done
cmp pilot/build/abi/Counter.json mutant/build/abi/Counter.json
(cd pilot && node ../inspect.cjs)
rc=0
(cd mutant && node ../inspect.cjs) || rc=$?
test "$rc" -eq 4
printf 'Expected mismatch detected, see %s\n' "$lab"
```

### Fixture sources

#### `pilot/Acton.toml`

```toml
[package]
name = "pilot"
description = "Trace validation fixture"
license = "Apache-2.0"
version = "0.1.0"
[toolchain]
acton = "1.2.1"
[contracts.Counter]
src = "contracts/Counter.tolk"
depends = []
[contracts.Relay]
src = "contracts/Relay.tolk"
depends = []
[import-mappings]
acton = ".acton"
contracts = "contracts"
wrappers = "wrappers"
```

#### `pilot/contracts/types.tolk`

```tolk
struct (0x41444431) Add { q: uint64 delta: uint32 }
struct (0x46574431) Forward { q: uint64 delta: uint32 dest: address }
struct CountState { owner: address last: uint64 n: uint32 }
struct RelayState {
    owner: address
    issued: uint64
    lastDest: address
    lastDelta: uint32
    failed: bool
}
```

#### `pilot/contracts/Counter.tolk`

```tolk
import "types"
contract Counter {
    storage: CountState
    incomingMessages: Add
}
fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty()) { return; }
    assert (in.body.remainingBitsCount() == 128 && in.body.remainingRefsCount() == 0) throw 400;
    assert (in.body.preloadUint(32) == 0x41444431) throw 400;
    val a = Add.fromSlice(in.body);
    var s = CountState.fromCell(contract.getData());
    assert (s.owner == in.senderAddress) throw 401;
    assert (a.q > s.last) throw 402;
    assert (a.delta > 0 && a.delta <= 0xffffffff - s.n) throw 403;
    s.last = a.q;
    s.n += a.delta;
    contract.setData(s.toCell());
}
fun onBouncedMessage(_in: InMessageBounced) {}
get fun current(): int { return CountState.fromCell(contract.getData()).n; }
```

#### `pilot/contracts/Relay.tolk`

```tolk
import "types"
contract Relay {
    storage: RelayState
    incomingMessages: Forward
    outgoingMessages: Add
}
fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty()) { return; }
    assert (in.body.remainingBitsCount() == 395 && in.body.remainingRefsCount() == 0) throw 400;
    assert (in.body.preloadUint(32) == 0x46574431) throw 400;
    val m = Forward.fromSlice(in.body);
    var s = RelayState.fromCell(contract.getData());
    assert (s.owner == in.senderAddress) throw 401;
    assert (m.q > s.issued) throw 402;
    s.issued = m.q;
    s.lastDest = m.dest;
    s.lastDelta = m.delta;
    s.failed = false;
    contract.setData(s.toCell());
    createMessage({
        bounce: BounceMode.Only256BitsOfBody,
        dest: m.dest, value: grams("0.1"),
        body: Add { q: m.q, delta: m.delta }
    }).send(SEND_MODE_REGULAR);
}
fun onBouncedMessage(in: InMessageBounced) {
    var b = in.bouncedBody;
    if (b.remainingBitsCount() != 160 || b.remainingRefsCount() != 0) { return; }
    if (b.loadUint(32) != 0xffffffff || b.preloadUint(32) != 0x41444431) { return; }
    val a = Add.fromSlice(b);
    var s = RelayState.fromCell(contract.getData());
    if (s.issued > 0 && in.senderAddress == s.lastDest && a.q == s.issued && a.delta == s.lastDelta) {
        s.failed = true;
        contract.setData(s.toCell());
    }
}
get fun latestFailed(): bool { return RelayState.fromCell(contract.getData()).failed; }
```

#### `pilot/tests/flow.test.tolk`

```tolk
import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/testing/expect"
import "@contracts/types"
import "@wrappers/Counter.gen"
import "@wrappers/Relay.gen"

fun setup(): address {
    testing.setNow(1750000000);
    testing.setRandomSeed(42);
    return testing.treasury("issuer").address;
}
fun counter(owner: address, payer: address, n: uint32): Counter {
    val c = Counter.fromStorage({ owner, last: 0, n });
    expect(c.deploy(payer, { value: grams("1") })).toHaveSuccessfulDeploy({ to: c.address });
    return c;
}
fun pair(n: uint32): (address, Relay, Counter) {
    val a = setup();
    val r = Relay.fromStorage({ owner: a, issued: 0, lastDest: a, lastDelta: 0, failed: false });
    expect(r.deploy(a, { value: grams("1") })).toHaveSuccessfulDeploy({ to: r.address });
    return (a, r, counter(r.address, a, n));
}
get fun `test single`() {
    val a = setup();
    val c = counter(a, a, 0);
    expect(c.sendAdd(a, 1, 7)).toHaveSuccessfulTx<Add>({ to: c.address });
    expect(c.sendAdd(a, 1, 7)).toHaveFailedTx({ to: c.address, exitCode: 402 });
    expect(c.current()).toEqual(7);
}
get fun `test relay ok`() {
    val (a, r, c) = pair(0);
    val t = r.sendForward(a, 1, 7, c.address, { value: grams("0.3") });
    expect(t).toHaveSuccessfulTx<Add>({ from: r.address, to: c.address });
    expect(c.current()).toEqual(7);
    expect(r.latestFailed()).toEqual(false);
}
get fun `test relay bounce`() {
    val (a, r, c) = pair(0xffffffff);
    val t = r.sendForward(a, 1, 1, c.address, { value: grams("0.3") });
    expect(t).toHaveFailedTx({ from: r.address, to: c.address, exitCode: 403 });
    expect(t).toHaveBouncedTx({ from: c.address, to: r.address });
    expect(c.current()).toEqual(0xffffffff);
    expect(r.latestFailed()).toEqual(true);
}
```

#### `inspect.cjs`

```javascript
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {Cell, loadTransaction, loadShardAccount} = require('@ton/core');
const read = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const root = s => Cell.fromBase64(s);
const trace = read('build/traces/test_single_trace.json');
const tx = trace.traces[2].transactions[0];
const raw = loadTransaction(root(tx.raw_transaction).beginParse());
const post = root(tx.shard_account);
assert(raw.stateUpdate.newHash.equals(post.refs[0].hash()));
const state = loadShardAccount(post.beginParse()).account.storage.state.state;
const code = read('build/Counter.json');
assert.equal(state.code.hash().toString('hex'), code.hash.toLowerCase());
const data = state.data.beginParse();
data.loadAddress();
const last = data.loadUintBig(64);
const n = data.loadUint(32);
data.endParse();
console.log(JSON.stringify({last: String(last), n}));
assert.equal(n, 7);
if (last !== 1n) process.exitCode = 4;
```

### Baseline results

| Observation | Result |
|---|---|
| Counter code cell | `7A44D810C2E19CD80118274D73C2CC896AE8D4DC83B2054170C1DC436CE042EA` |
| Relay code cell | `EDCF1DB325915320C11A79F71B0FC4D59C20F9849FC58C893CB70082586D59A5` |
| Mutated Counter code cell | `01B730DF228182E024737985EA1DFFDFCDF39B9FE6004A60A57E9AF021C3A4A0` |
| `test single` | Application LTs `3000000` and `4000000`, the first `Add` succeeds and the duplicate receives `402`, both getters return `7` while `last` changes from `1` to `2` in the mutant |
| `test relay ok` | LT `4000000 → 5000000`, Relay emits one `Add`, Counter stores `7` and no bounce occurs |
| `test relay bounce` | LT `4000000 → 5000000 → 6000000`, compute exits `0 → 403 → 0`, Counter remains at `4294967295` and Relay sets `failed=true` |
| Mutation control | Byte-identical Counter ABI, three tests with zero errors and zero failures in each JUnit report, `inspect.cjs` exits `0` for the original and `4` for the mutant |

The 20 December 2026 rerun with Acton `1.2.1` and Node.js `24.21.0` reproduced these hashes and outcomes

A separate check matched both Account hashes on all 15 original transactions, including deployment, and matched all 13 action lists to their action phase hashes

The two application rejections had no action list

The code hashes identify root cells, while the observed LT values belong only to these inputs

`inspect.cjs` deliberately targets a single known vector in the third trace of this fixture

The implementation must instead locate events structurally, resolve dynamic addresses, invoke Rattle and perform the [complete comparison](#traces)

### Verify the next request

Preserve the original three-test suite for T14, then append this test to `tests/flow.test.tolk` in copies of both projects and rerun `acton test`

```tolk
get fun `test consecutive ids`() {
    val a = setup();
    val c = counter(a, a, 0);
    expect(c.sendAdd(a, 1, 7)).toHaveSuccessfulTx<Add>({ to: c.address });
    expect(c.sendAdd(a, 2, 1)).toHaveSuccessfulTx<Add>({ to: c.address });
    expect(c.sendAdd(a, 2, 1)).toHaveFailedTx({ to: c.address, exitCode: 402 });
    expect(c.current()).toEqual(8);
}
```

All four tests passed on the original and one of four failed on the mutant

Request `2` received `402` on its first submission when it should have raised the counter to `8`

The storage comparison catches the earlier incorrect write before the extra request exposes the consequence

<a id="guard"></a>

## Appendix B – Check request freshness in Rattle

For all pairs of `u64` values the function returns `1` exactly when `last < q` and `0` otherwise

This predicate is shared by Counter and Relay and leaves state preservation, sending and the complete P1–P6 obligations open

The proof adapts the branch argument from the [Anthropic example](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/separate/a) with a different module name, argument types, freshness definition, result and obligation

`Copyright 2026 Anthropic PBC` · `SPDX-License-Identifier: Apache-2.0`

### Prepare and check

Run from the directory containing this document on Linux x86-64 with AVX2, GCC, Bash, awk, curl, tar, sha256sum and Bazel `9.3.1` or Bazelisk available as `bazel`

Allow initial dependency downloads and use the pinned [alpha.0 compiler](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0) with its [matching sources](https://github.com/ever-guild/rattle/tree/a5c84c96fff6722989846b0dcffe656132887cf6) for the baseline

Repeat candidate verification with its own matching sources and compiler

```bash
set -euo pipefail
spec="$PWD/tolk.spec.md"
test -f "$spec"
work=$(mktemp -d)
printf 'Workspace: %s\n' "$work"
cd "$work"
rev=a5c84c96fff6722989846b0dcffe656132887cf6
base=https://github.com/ever-guild/rattle/releases/download/1.0.0-alpha.0
curl -fsSL "https://codeload.github.com/ever-guild/rattle/tar.gz/$rev" -o source.tgz
mkdir .rattle
tar -xzf source.tgz --strip-components=1 -C .rattle
mkdir -p .rattle/rattle/build
curl -fsSL "$base/rattle-linux-x86_64.tar.gz" -o compiler.tgz
echo 'c55c445ee580b55338c522e347ae7a381e5dfd47c84de68c897e65f52ab7f265  compiler.tgz' | sha256sum --check
tar -xzf compiler.tgz -C .rattle/rattle/build
test "$(cat .rattle/rattle/build/REVISION)" = "$rev"
cp .rattle/rattle/tests/outside/.bazelversion .
cp .rattle/rattle/MODULE.bazel.lock .
for name in MODULE.bazel guard/BUILD.bazel guard/src/lib.rt guard/{specs,proofs}/Lib.antt; do
  mkdir -p "$(dirname "$name")"
  awk -v name="$name" '
    $0 == "#### `" name "`" { start=NR+3; count++ }
    start && NR>=start && /^```$/ { start=0; next }
    start && NR>=start { print }
    END { if (count!=1 || start) exit 1 }
  ' "$spec" > "$name"
done
check_guard() {
  bazel build --define checked=off --jobs=1 //guard:guard
}
check_guard
test -s bazel-bin/guard/guard.typing
cp guard/src/lib.rt original.rt
sed -i 's/{ 1 } else { 0 }/{ 0 } else { 1 }/' guard/src/lib.rt
rc=0
check_guard >mutant.log 2>&1 || rc=$?
cp original.rt guard/src/lib.rt
test "$rc" -eq 1
grep -F 'fresh-ensures-as-written' mutant.log
check_guard
test -s bazel-bin/guard/guard.typing
```

### Fixture sources

#### `MODULE.bazel`

```starlark
bazel_dep(name = "rattle")
local_path_override(module_name = "rattle", path = ".rattle/rattle")
```

#### `guard/BUILD.bazel`

```starlark
load("@rattle//bazel:rules.bzl", "rattle_library")
rattle_library(
    name = "guard",
    uses_core = False,
    visibility = ["//visibility:public"],
)
```

#### `guard/src/lib.rt`

```rattle
#[total]
pub fn fresh(last: u64, q: u64) -> u8
    ensures { result ≡ specs.fresh last q }
{
    if last < q { 1 } else { 0 }
}
```

#### `guard/specs/Lib.antt`

```antt
from Prim.Native.Nat use ℕ
from native.Bool use ltb
from std.Bool use cond

abbrev pub fresh : ℕ → ℕ → ℕ
fresh last q = cond (ltb last q) 1 0
```

#### `guard/proofs/Lib.antt`

```antt
from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

use Rattle.guard.crate.needs as needs
from std.Logic use inl, inr

pub fresh {𝓁} : needs.fresh-needs {𝓁}
fresh = record { returns = λ known. elim known.if-last-q.branch [ inl way ↦ grind_qf | inr way ↦ grind_qf ] }
```

### What the guard establishes

The `//guard:guard` library with `uses_core=False` produced `guard.theorem` and `guard.typing` with [Ever Guild alpha.0](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0)

Inverting only the return values caused `RattleTheorem` to reject `fresh-ensures-as-written` for `last=0`, `q=1`, expected `1`, actual `0`

Restoring the implementation without touching the specification or proof passed again

The 20 December 2026 rerun used a local Git archive of the pinned revision and the checksum-verified compiler archive with Bazel `9.3.1`

In the original separate executable experiment, building with `std` and calling `fresh` ended with `Killed` during the `library/core` theorem check on a 9.7 GiB host

This happened with both `--jobs=2` and `--jobs=1` after an AnTT memory warning, with 12 internal threads at that stage

The log alone cannot identify the cause of termination and the result belongs to infrastructure exit `5`

### Linked guard probe

The follow-up run on 20 December 2026 passed on a host with about 63 GiB of RAM using one Bazel job and the same [alpha.0 compiler](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0)

From the temporary workspace printed by the guard script, add the following files after restoring the checked implementation

```bash
mkdir -p src
cat > BUILD.bazel <<'BUILD'
load("@rattle//bazel:rules.bzl", "rattle_binary")
rattle_binary(
    name = "probe",
    deps = ["@rattle//library/std", "//guard"],
)
BUILD
cat > src/main.rt <<'RATTLE'
#[total]
fn main() -> u8 {
    guard::fresh(0, 1)
}
RATTLE
bazel build --define checked=off --jobs=1 //:probe
rc=0
bazel-bin/probe || rc=$?
test "$rc" -eq 1
sha256sum bazel-bin/probe
```

Bazel completed the build in 322 seconds with a warm dependency cache, including the standard library and the executable verdict

The observed executable SHA-256 was `cf3f66a9bb156c34e18c5d8177529ff3d0211ede6b3d12a07a2717624c465955`

The probe deliberately returns the predicate value as its process status, so `1` is the expected result here and the production oracle must still exit `0` for every well-formed response

This run establishes that a program using the guard can link and execute on this host, while PR 02 still needs the full Counter transition, protocol adapter and checked executable

### First integration milestone

Proceed from the fixtures to the checked Counter model, then run the same binary against both sets of traces

The milestone is exit `4` at the first incorrect write while all three original Acton tests still pass and the independently checked model predicts the correct request number

Require that evidence before extending comparison to multiple contracts
