# EVM contracts: check a Solidity rule against deployed bytecode

Check a Solidity contract against the runtime bytes from a Foundry build or a saved account

The [Credit example](#credit-reference-contract) starts with 60 units and a limit of 100

- A deposit of 50 must revert without changing the balance or emitting an event
- The next deposit of 40 must return 100, store 100 and emit `Credited(40,100)`

The first local result compares [13 calls](#credit-cases) on Anvil and [Ethereum execution-specs](https://github.com/ethereum/execution-specs/tree/391d8a05d5cb182542ac7e7330c858b6ee03f990/src/ethereum/forks/cancun) (EELS) and lets the developer [replay the comparison offline](#bundle-and-replay)

An optional [Helios capture](#capture-finalized-state) supplies the state of a mainnet account at one finalized block

For each [proof](#proof-obligations), show the inputs it covers, what it guarantees and how to repeat the check

`EVM/1` is an implementation proposal with no assigned release

All `rattle-evm` commands, new tools, proofs and acceptance results describe work to implement

[Workflows](#start-a-review) · [Build](#reproduce-the-foundry-build) · [Mainnet state](#capture-finalized-state) · [Browser](#browser-native-contract-verification-with-helios-wasm) · [Bytecode](#independent-bytecode-check) · [Evidence](#evidence-and-verdicts) · [Reuse](#reuse-decisions) · [Implementation order](#implementation-order)

## What each check establishes

Write the contract and its tests in Solidity, the executable model and project tools in Rattle, and the mathematical specification and theorems in AnTT

Use Foundry to build the project, Kontrol to check the compiled test and direct KEVM claims to check the runtime without the test harness

The first version needs no new Solidity frontend, Rattle compiler target or full EVM implementation

| Question | Evidence | Scope |
|---|---|---|
| Which code did we build or read? | Forge, pinned `solc`, raw code and the origin of the read | Exact bytes of that artifact or observation |
| What happened on these calls? | Forge tests, Anvil transactions read through Cast and a separate execution with Ethereum execution-specs | The recorded inputs and observations |
| Does the model satisfy the rule? | Rattle obligations checked by an independent AnTT consumer | The checked model proposition |
| Does the Solidity test hold for symbolic arguments? | Kontrol, the compiled test, KEVM, K and the SMT solver | All paths through the harness under the stated assumptions |
| Does the runtime implement the rule? | A direct KEVM claim or an independently checked AnTT theorem about those bytes | The fields, preconditions and machine named in each claim |
| Does a claim apply to a deployed account? | A separate binding to pinned code, state and context | That observation and its stated source of trust |

[KEVM](https://doi.org/10.1109/CSF.2018.00022) defines executable EVM semantics, tested against Ethereum cases and used to [verify contracts](https://github.com/runtimeverification/verified-smart-contracts#readme)

Those proofs rely on the semantics, specification, prover and solver, while [Kontrol](https://docs.runtimeverification.com/kontrol) adds rules for the Foundry test environment

Keep test results, K claims and AnTT proofs separate and make no assumption that every client implements KEVM

### Existing tools and release criteria

[Alpha.3](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.3) ships the native toolchain and the Tolk and WASM tools

The [Rattle baseline reviewed on 29 December 2026](https://github.com/ever-guild/rattle/tree/1931d39d00b362f4ad2e2358b82cee14d2f8bbf1) also contains [WC/1](../tools/contracts/README.md), [TVM arithmetic](../tvm-model/CLAIM.md) and [caller checks](../tools/contract-upgrade/README.md), with no EVM driver or general `tools/k/` driver

- Qualify each EVM engine separately at [E0](#implementation-order) and keep the first local comparison independent of K
- Keep the [K0–K5 prerequisites](k.spec.md#1-decision-and-dependency-gate) in place and never use an EVM result to satisfy [TVM acceptance](tvm.spec.md#10-formal-model-acceptance) or open `K0`
- Require a shared launcher to check both TVM receipts before invoking K for a TVM job
- Reuse evidence formats while keeping [WC/1](../tools/contracts/README.md), [Tolk results](tolk.spec.md) (`modelProof`, `traceCheck` and `tolkEquivalence`), [WASM `proof: unchecked`](wasm.spec.md), packaging and CI requirements unchanged
Include the [repository warning](../README.md), [trusted base](../rattle/docs/THREAT_MODEL.md) and [AnTT record](../antt/docs/soundness-record.md) in the report

Run only reviewed projects and fixtures and keep offline inspection available without executing the project

### Cancun profile

`evm-cancun-v1` covers Ethereum Cancun rules, legacy bytecode and one ordinary deployed account

Specify one non-static, zero-value message at depth zero with canonical fixed-width calldata and named observations

Use chain ID `31337` locally and count application units in the contract, with no ether deposits

Record all entry points in an attached project, including `fallback` and `receive`, and list the selectors, states and effects excluded from each claim

| Part | Scope |
|---|---|
| Data | `uint256` arguments and results, full-word storage slots, fixed-size events and custom errors |
| Control flow | Solidity dispatcher and internal jumps, with creation and calls to the target allowed in the test harness |
| Excluded on target paths | External calls, creation, delegation, precompiles, self-destruction, transient state and undeclared environment dependencies |

For a finite comparison inspect the actual trace

For a universal claim prove that all admitted paths exclude these effects or limit the claim to the harness

An opcode scan or ABI inventory alone leaves that obligation open

Pin the fork explicitly instead of inferring it from compiler defaults, chain ID, date or opcode coverage

Require a separate qualification to run a Cancun build under another fork

Inventory other forks, L2 behavior, proxies, libraries, immutables, dynamic ABI and bytecode-only inputs even when a proof is unsupported

Report the first missing capability, the affected properties and the checks still available

## Start a review

Create a project, attach a source tree or supply a snapshot or raw runtime

For [a browser review](#browser-native-contract-verification-with-helios-wasm) start with a deployed address and add a published bundle if one exists

Write review files and runs to new directories outside the original project, leaving the original untouched

Run checks without installing dependencies or broadcasting to a public chain

```bash
rattle-evm init --template credit --out credit
rattle-evm inspect --project credit --json
rattle-evm generate --project credit --check
rattle-evm lock --project credit --update
rattle-evm check --project credit --plan local --out run-local --json
rattle-evm check --project credit --plan formal --out run-formal --json

rattle-evm attach --source ./vault --contract src/Vault.sol:Vault --out review
rattle-evm inspect --project review --json
rattle-evm generate --project review --check

rattle-evm attach --snapshot saved-account.json --out observed
rattle-evm attach --runtime runtime.hex --out raw
rattle-evm replay --bundle run-formal --index-sha256 "$pin" --json
rattle-evm verify --project credit --bundle run-formal --index-sha256 "$pin" --json
```

### New contract

`init` writes `foundry.toml`, `src/Credit.sol`, `test/Credit.t.sol` and `verification/` with the reviewed example and its generated inventory

Ship the template without successful results and keep the contract and tests usable with ordinary Forge

Review changes to the rule, model, contract and tests together

Use `check --plan local` to compare each call and `check --plan formal` to add the requested proofs
### Existing project

`attach` copies only declared inputs to a new project and records their origins and path hashes

`inspect` lists available source units, compiler inputs, artifacts, identifiers, ABI entries and state layout without running Forge, build hooks or tests

Start with zero approved claims and treat imported assertions and comments as candidates

Record the source, owner-approved precondition, observable effects and exclusions of each reviewed requirement

A project with no requirements is `unassessed`
### Saved account or runtime

Bind the bytes first and require an explicit entry environment even for a contract with no storage

Without source, accept a reviewed call description, state and a direct KEVM or AnTT bytecode claim

Record the supplied ABI and slot meanings as assumptions and leave the source match and harness proof open

Use `bind --project review --snapshot saved-account.json` to record a supplied read alongside a build and invalidate the previous instance binding

Review and lock the result again

If the bytes differ, keep the local build evidence and reject its application to that instance

### Changes to a project

1. Add approved declarations and the model to the review directory
2. Run `generate` and inspect added, changed, removed and unbound properties by stable ID
3. Review the old and new identities from `lock --update` and select a plan

`generate` writes only `verification/generated.json` with the sorted interface inventory, ABI selectors and proposed obligations

`generate --check` compares the inventory without writing

Only `lock --update` changes pins and it cannot approve a property or renew a verdict

Invalidate dependent results when the ABI, runtime, storage encoding, fork, assumptions, tests, proof statements or dependencies change

Check an upgrade against the original requirements and review changes to those requirements separately

## Project layout and toolchain

| Proposed location | Responsibility |
|---|---|
| `tools/evm/` with `MODULE.bazel`, `BUILD.bazel` and `src/` | Native Rattle CLI, inventory, codecs, manifest validation, process requests, comparison and offline replay |
| `tools/evm/{schemas,profiles,fixtures,tests}/` | Versioned schemas, reviewed profiles, fixed cases, negative controls and coverage expectations |
| `tools/evm/{templates,adapters,env}/` | Foundry project, command and artifact adapters, pinned workers, licenses and acquisition instructions |
| `tools/evm/{README.md,CLAIM.md,UPSTREAM.md}` | Commands, claim boundaries, exact origins, local changes and qualification results |
| `evm-model/{antt,consumer,fixtures}/` | Independent bytecode relation and theorem consumer for the [88-byte program](#independent-bytecode-check) |
| `verification/` in a project | `project.json`, `generated.json`, `lock.json`, `properties/`, `model/`, `claims/` and `cases/` |

Follow the [prebuilt setup](../docs/llms.txt) and [model layout](../tools/contracts/model/BUILD.bazel)

Build the CLI, model, tests and runners with Bazel

Use Bazel actions for external invocations and exchange files with the Rattle binary through this interface

```text
(toolId, argv, cwd, environmentId, limits) → (status, stdout, stderr, usage)
```

Check the pinned [process API](../rattle/library/std/src/process.rt) and qualify an installed launcher separately if the standard library lacks subprocess support

Keep the native model and offline checks usable without Python

Run Solidity tests, K definitions and upstream Python APIs in their own workers and never construct shell commands from project data

### Candidate versions

Qualify one consistent set on Linux x86-64 before using it

| Component | Initial revision | Why |
|---|---|---|
| Rattle, AnTT and Bazel | [1.0.0-alpha.3](https://github.com/ever-guild/rattle/tree/055aa49879971af9367bf9e906cc157f63a80b9a), Bazel `9.3.1` | Check the installed tools and pin a matching independent `antt-core` if absent |
| Forge, Cast and Anvil | [Foundry v1.5.1](https://github.com/foundry-rs/foundry/tree/b0a9dd9ceda36f63e2326ce530c10e6916f4b8a2) | Pin all three binaries together at the version in the [Kontrol Dockerfile](https://github.com/runtimeverification/kontrol/blob/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef/Dockerfile) |
| Solidity | [0.8.30+commit.73712a01](https://github.com/argotorg/solidity/tree/73712a01b2de56d9ad91e3b6936f85c90cb7de36) | One native binary for the baseline, explicit Cancun target |
| Kontrol | [1ba2550](https://github.com/runtimeverification/kontrol/tree/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef) | Use the [dependency lock](https://github.com/runtimeverification/kontrol/blob/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef/uv.lock), Python 3.10 and Z3 [4.13.4](https://github.com/runtimeverification/kontrol/blob/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef/deps/z3) as candidates |
| KEVM | [v1.0.921](https://github.com/runtimeverification/evm-semantics/tree/d4bf484a5dfe1e38d729a30434cd6f41e3590fb2) | Use the same definition for both K paths and select Cancun explicitly in the [chain CLI](https://github.com/runtimeverification/evm-semantics/blob/d4bf484a5dfe1e38d729a30434cd6f41e3590fb2/kevm-pyk/src/kevm_pyk/cli.py#L993-L1028), which lists schedules through Prague |
| K and PyK | [7.1.337](https://github.com/runtimeverification/k/tree/4a46d1231473b599c699160132fd6e76a5c46406) | Use the [K experiment revision](k.spec.md) and record the actual backend, KORE RPC and solver builds |
| Independent execution | [Ethereum execution-specs](https://github.com/ethereum/execution-specs/tree/391d8a05d5cb182542ac7e7330c858b6ee03f990/src/ethereum/forks/cancun) | Pin the Cancun implementation and fixture digests separately from the Python proof environment |

### Worker inputs

Lock full commits, release and binary hashes, platform, image digest, package locks, exact patches, compiled definitions and dependencies, flags, allowed environment and notices

Record compiler and test profiles separately and resolve every pin before the run

Give each build or solver a disposable directory, read-only inputs, an empty home and process-tree limits

Separate raw inputs, generated outputs and cache entries

Allow only the job's own loopback Anvil and exclude floating downloads, default RPC endpoints, private keys, FFI, external scripts and host credentials

### Engine qualification

Run `qualify --profile evm-cancun-v1 --engine NAME --out DIR` for each of `foundry`, `eels`, `antt`, `kontrol` and `kevm` as it enters the plan

Run the controls in isolation without requiring an earlier receipt

Pin each `rattle.evm.qualification.v1` outside the project, including the worker and its dependencies, versions, profile, expected and actual controls, exact case IDs, costs and status

Before using a worker, recompute its dependency closure and check the approved pin

Block the affected engine if its qualification is missing or stale

| Resource | Proposed limit |
|---|---:|
| Build per fixture | 300 s |
| Execution per fixture | 300 s |
| Definition compilation per fixture | 1,800 s |
| Each proof | 1,800 s |
| Memory per worker | 16 GiB |
| CPUs per worker | 4 |

Record actual use and renew the lock whenever a limit changes

Start with a native reader and a Foundry worker that can fail independently

Resolve qualified workers, source pins and expected proof types from an approved checkout outside the project under review

During `lock --update` the isolated build worker may produce a candidate runtime

During `check` it must reproduce those bytes exactly

For an attachment without a build use the supplied code digest

### Optional Ethereum state

Use [Helios](https://github.com/a16z/helios) to read one finalized Ethereum state when a developer wants to check an existing account

Qualify [Helios 0.12.2](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/Cargo.toml#L1-L20) first for `ethereum-helios-v1`

This profile describes where the state came from, independently of the execution profile used to prove a contract rule

| Step | Worker | Input and result |
|---|---|---|
| `E7a` | `helios` | Capture a header, proofs and runtime bytes from explicitly configured mainnet endpoints |
| `E7b` | `ethereum-state` | Check the header, accounts, slots and code offline against the pinned block |
| `E7c` | `helios-consensus-core` | Reconstruct the finalized execution commitment offline from an independently approved beacon checkpoint |

Use `qualify --profile ethereum-helios-v1 --engine NAME --out DIR` for each of the three workers

Apply [engine qualification](#engine-qualification) to each optional worker and pin the [source and dependencies](#helios-source-review) separately from the contract toolchain

Only the read-only capture adapter may contact the approved consensus and execution endpoints, through `capture` or the optional [browser worker](#helios-in-a-browser)

Qualify the workers with recorded fixtures and a local test endpoint, including a check that a requested write never reaches the endpoint

Keep the Rattle driver, models, builds, proof workers, replay and verification offline

No new dependency enters `init`, `attach`, the local or formal plan, the [TVM checks](k.spec.md#1-decision-and-dependency-gate) or the base installation

Keep Foundry responsible for builds and tests, Kontrol for the compiled harness, KEVM for runtime claims and AnTT for the declared model and bytecode theorems

## Reproduce the Foundry build

Use this `foundry.toml` for a new project and supply the absolute path of the pinned `solc` with `--use`

Capture both the file and the effective configuration

Keep an attached project's compiler settings and report an unsupported build if no explicit profile matches

```toml
[profile.default]
src = "src"
test = "test"
out = "out"
libs = []
auto_detect_solc = false
offline = true
ffi = false
dynamic_test_linking = false
evm_version = "cancun"
chain_id = 31337
optimizer = false
optimizer_runs = 200
via_ir = false
bytecode_hash = "ipfs"
cbor_metadata = true
ast = true
build_info = true
extra_output = ["storageLayout", "evm.bytecode.generatedSources", "evm.deployedBytecode.generatedSources"]
```

Run the [Foundry build](https://github.com/foundry-rs/foundry/blob/b0a9dd9ceda36f63e2326ce530c10e6916f4b8a2/crates/cli/src/opts/build/core.rs) on a clean copy of the project and keep logs separate from machine output

Run the tests on an identical copy and compare the resulting artifacts

```bash
export FOUNDRY_PROFILE=default
forge config --json
"$SOLC" --version
forge build --offline --force --use "$SOLC" --build-info \
  --extra-output storageLayout evm.bytecode.generatedSources evm.deployedBytecode.generatedSources
forge test --offline --use "$SOLC" --fuzz-seed 0x01 --fuzz-runs 256 --json
cast calldata 'deposit(uint256)' 40
```

### Select the contract

1. Hash the source tree, including vendored dependencies, remappings, lockfiles, paths, harness, generated code and active overrides
2. Build twice in clean directories with stable logical source paths and record omissions and differences
3. Select exactly one contract by build ID, source unit and name in the [build-info envelope](https://github.com/foundry-rs/compilers/blob/v0.19.6/crates/compilers/src/buildinfo.rs#L97-L116) and the separate Forge artifact
4. Preserve the [complete compiler input](https://github.com/foundry-rs/compilers/blob/v0.19.6/crates/compilers/src/compilers/solc/mod.rs#L68-L126) with embedded source content and recover the original CLI arguments separately
5. Pass only `language`, `sources` and `settings` from the pinned input to [solc standard JSON](https://docs.soliditylang.org/en/v0.8.30/using-the-compiler.html#compiler-input-and-output-json-description) and reject any compiler error, even with exit code `0`
Keep the Foundry fields `allowPaths`, `includePaths`, `basePath` and `version` in the build record

Passing `allowPaths` as a top-level compiler input causes `solc 0.8.30` to reject it

Compare `output.contracts[path][name].evm.deployedBytecode.object` with Forge `deployedBytecode.object`

Also compare creation bytes, ABI, method identifiers, metadata, source maps, AST identities, link references, immutable ranges and storage layout

Include generated sources and NatSpec in the inventory and keep the original bytes alongside normalized records

If the effective output selection omits a required field, preserve the original comparison and collect the extra output in a separate pass with the same compiler and sources

Require identical runtime bytes before using that extra output
### Bind the runtime

Keep the creation template, linked creation code, constructor arguments, complete initcode, returned runtime, build runtime and observed `eth_getCode` separate

Record raw bytes, lengths, SHA-256 for file identity and Ethereum Keccak-256 for code identity

Compare all runtime bytes, including metadata and trailing zeros, without masking differences
Require a successful creation receipt for local deployments

For `evm-cancun-v1` reject outstanding relocations and immutables and enforce the Cancun limits of 24,576 bytes for the runtime and 49,152 bytes for initcode

Keep construction and deployment as separate obligations
Trace calls to the selected account and code

Check the artifact inventory before and after each tool, including [Kontrol's importer](https://github.com/runtimeverification/kontrol/blob/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef/src/kontrol/foundry.py#L573-L595), which can skip incompatible JSON

Reject the build for any of the following

- Undeclared imports, unresolved placeholders or changes to approval inputs
- Missing artifacts, duplicate contract keys, ambiguous names across compilation units or selector collisions
- Test exclusions, test-time code substitution or changes to the runtime used by Kontrol
### Linked libraries

A later profile must pin the link map, library bytes, constructor input and replayed creation result

Derive each patched range, reject overlap or out-of-range positions and check every unchanged byte before comparing the complete materialized runtimes

Source provenance leaves compiler correctness open

### Saved state

Require these fields in `rattle.evm.snapshot.v1`

| Binding | Fields |
|---|---|
| Chain and block | `chainId`, `genesisHash`, `fork`, `blockNumber`, `blockHash`, `stateRoot` |
| Account | `address`, `code`, `codeKeccak256`, `account`, `slots` |
| Context | `environment`, `dependencies`, `origin` |

Record whether the state came from local execution, supplied data, an RPC observation or separately authenticated state

Keep raw requests and responses, use a single block hash per snapshot with [EIP-1898](https://eips.ethereum.org/EIPS/eip-1898) where supported and record the source of the trusted header for authenticated inclusion

Reject mixed blocks, ambiguous `latest` reads, missing required slots and unknown code dependencies

Treat omitted values in partial snapshots as unknown

A post-block state alone cannot establish the state before a transaction inside that block

Keep remote writes and network discovery outside the driver

### Capture finalized state

```bash
rattle-evm capture --provider helios \
  --network mainnet \
  --address ADDRESS \
  --block finalized \
  --slots SLOTS \
  --checkpoint ROOT \
  --out snapshot
```

Replace `ADDRESS` with the 20-byte account, `SLOTS` with a comma-separated list of distinct 32-byte slot keys or `none` and `ROOT` with the approved 32-byte beacon block root

Use the [record encodings](#record-formats) and supply the network policy and checkpoint approval outside the project and snapshot

The command selects `ethereum-helios-v1` and writes a new indexed directory containing `snapshot.json`

Use a new empty directory for each capture and keep the original snapshot immutable

Add `--include-consensus` to retain the complete [consensus transcript](#reproduce-consensus-offline) for `E7c`

#### Pin the inputs

1. Freeze the target and slot list before capture and add any other accounts and slots from a separately approved `--read-set FILE`, rejecting overlaps and duplicates
2. Check the effective [mainnet configuration](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/config/networks.rs#L78-L129) against the approved network lock, including chain ID `1`, execution genesis hash, genesis validators root, genesis time, consensus preset, both fork schedules, explicit RPC endpoints and time limits
3. Match `ROOT` to an independently approved [weak subjectivity checkpoint](https://github.com/ethereum/consensus-specs/blob/master/specs/phase0/weak-subjectivity.md) for that network, recording its source, slot, approval time and expiry
4. Start with an empty home and a fresh isolated data directory, an explicit checkpoint, `strict_checkpoint_age=true`, `fallback=None` and `load_external_fallback=false` in the [effective configuration](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/config/mod.rs#L28-L45)

Reject substitutions from [saved checkpoints, defaults and fallback services](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/consensus.rs#L158-L201)

Reject a future slot, expired approval or an age at or above the approved limit

Measure age in seconds from the start of the bootstrap slot at capture using the pinned genesis time and slot duration, with a ceiling of [1,209,600 seconds](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/config/networks.rs#L119-L128) for this candidate

Enforce the bound in the adapter and require the [strict check in Helios](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/consensus.rs#L511-L532), even when a cached result exists

#### Read one block

After sync, resolve `finalized` once from the [finalized light client header](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/consensus.rs#L463-L485) and freeze its [execution block hash](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/consensus.rs#L68-L95) as `H`

Reject an optimistic head and require a supported consensus-to-execution binding

| Read | Exact selector | Retained evidence |
|---|---|---|
| `eth_getBlockByHash` | Hash `H` and `false` to request transaction hashes | Complete execution header with fork-specific fields, block number, timestamp and `stateRoot` |
| [`eth_getProof`](https://eips.ethereum.org/EIPS/eip-1186) | Address, all requested keys for that address and the block object below | Account fields, account proof and one storage proof per requested key |
| `eth_getCode` | Address and the same block object | Complete runtime bytes, including an explicit empty response when applicable |

Use the [EIP-1898 block object](https://eips.ethereum.org/EIPS/eip-1898) with `blockHash` set to `H` and `requireCanonical` set to `true` for every state read

Require support for proof retrieval and hash selection at qualification and inspect the actual requests

Use an explicit read-only transport for the pinned execution requests if the client omits the canonicality flag, a code read or the raw envelope

Reject a provider that cannot serve this format

Never retry by number, `latest` or a second `finalized` lookup, even if the head changes during capture

Keep original request and response bodies with their IDs before decoding, including the consensus responses needed by the selected plan

Record the acquisition time, chain identity, active rules, tool versions, endpoint identities without credentials and every declared dependency

Stage the [authentication record](#authenticated-snapshots) and publish the index atomically only after the capture is complete

Return the index SHA-256 separately and preserve failure diagnostics outside accepted snapshots

Record the acquisition time with the externally approved index so an archived clock value cannot authorize a fresh capture

Keep public transaction submission, signing and automatic discovery disabled

Proxy resolution, historical state acquisition and OP Stack each require separate qualification

## Credit reference contract

The [WASM example](../tools/wasm/examples/credit/README.md) takes `u64` inputs and returns the old balance on rejection

The Solidity example accepts `uint256` inputs, reverts on rejection and emits an event on success

Compare balances on the shared input domain and keep the two proofs separate

Let `W = 2^256` and let `word(n)` encode a natural number in 32 big-endian bytes

Slot `0` holds the balance `0 ≤ b ≤ 100`

For `0 ≤ x < W` supply exactly `0xb6b55f25 || word(x)`, zero value and sufficient execution gas

Compute the expected result without wraparound

| Domain | End | Output | Slot 0 after | Committed logs |
|---|---|---|---|---|
| `x ≤ 100 − b` | success | `word(b+x)` | `b+x` | One `Credited(x,b+x)`, including for zero |
| `x > 100 − b` | revert | `concat(0x649e92e4, word(x), word(b))` | `b` | None |

Recompute the selector, error and event topic from the [canonical signatures](https://github.com/argotorg/solidity/blob/73712a01b2de56d9ad91e3b6936f85c90cb7de36/docs/abi-spec.rst)

The target emits one `Credited` log on success with a single topic `0xfc245a9f4bf476a488b7fec207a9a20518fe8009c53ba8abf3f879caf8af3aa1` and data `word(x) || word(b+x)`

Here `||` concatenates byte strings

Require no other persistent writes, asset transfers or child calls by the target

Record sender fees and nonce, proposer tips, fee burn and system transitions such as [EIP-4788](https://eips.ethereum.org/EIPS/eip-4788) separately when observed

These transaction and block effects fall outside the message frame

### Contract

`src/Credit.sol`

```solidity
// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.30;

contract Credit {
    uint256 public balance = 60;
    error Limit(uint256 amount, uint256 beforeBalance);
    event Credited(uint256 amount, uint256 afterBalance);

    function deposit(uint256 x) external returns (uint256 next) {
        uint256 beforeBalance = balance;
        if (x > 100 - beforeBalance) revert Limit(x, beforeBalance);
        next = beforeBalance + x;
        balance = next;
        emit Credited(x, next);
    }
}
```

### Solidity test

`test/Credit.t.sol` fixes `b = 60` and checks the exact reply and getter without external Solidity dependencies

Check logs and the full storage frame separately

```solidity
// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.30;

import {Credit} from "../src/Credit.sol";

contract CreditTest {
    function test_deposit(uint256 x) public {
        Credit c = new Credit();
        assert(c.balance() == 60);
        (bool ok, bytes memory data) =
            address(c).call(abi.encodeCall(Credit.deposit, (x)));
        if (x <= 40) {
            assert(ok && data.length == 32);
            assert(abi.decode(data, (uint256)) == 60 + x);
            assert(c.balance() == 60 + x);
        } else {
            assert(!ok && data.length == 68);
            assert(bytes4(data) == 0x649e92e4);
            uint256 amount;
            uint256 beforeBalance;
            assembly ("memory-safe") {
                amount := mload(add(data, 36))
                beforeBalance := mload(add(data, 68))
            }
            assert(amount == x && beforeBalance == 60);
            assert(c.balance() == 60);
        }
    }
}
```

The test checks the 68-byte length before taking the four-byte error selector with `bytes4(data)`

The first load skips the 32-byte length and four-byte selector and the second reads the final word

Compare the raw return buffer independently and show that a controlled change can fail each class of assertion

Derive expectations independently of the implementation

### Credit cases

Fix expectations before running either engine and set `MAX = W − 1`

Use a fresh deployment for each independent case and one more for the ordered sequence

| Set | Starting balance | Inputs in order | Expected outcomes | Balances after |
|---|---:|---|---|---|
| Independent | 60 each | 0, 1, 39, 40, 41, 50, 2^64, 2^255, MAX | four successes, five reverts | 60, 61, 99, 100, 60, 60, 60, 60, 60 |
| Sequence | 60 | 50, 40, 1, 0 | revert, success, revert, success | 60, 100, 100, 100 |

Require 13 message observations per program and reference, with six successful events and seven exact reverts

Both `deposit(0)` and `deposit(50)` leave a balance of 60 unchanged, but only `deposit(0)` emits an event

Count setup, getter calls and creation receipts separately

For the model and [independent bytecode](#independent-bytecode-check) also enumerate `b = 0..100` and `x ∈ {0..102, 2^64, 2^255, MAX}`

Keep all 10,706 pairs, including overlaps with the 13 calls, and require 5,151 successes and 5,555 reverts

Supply the starting states directly to a message runner and label balances below 60 as hypothetical for the Solidity deployment

The constructor starts at 60 and deposits can only increase the balance or leave it unchanged

## Compare two executions

Start Anvil in its own worker and run Cast commands separately

The runner assigns `PORT` and the loopback URL `LOCAL`

`TX` identifies a local transaction and `ADDRESS` and `HEIGHT` select the deployed contract and block

```bash
anvil --host 127.0.0.1 --port "$PORT" --chain-id 31337 \
  --hardfork cancun --timestamp 1711000000 --steps-tracing
cast rpc --rpc-url "$LOCAL" --raw eth_getTransactionReceipt "[\"$TX\"]"
cast rpc --rpc-url "$LOCAL" --raw debug_traceTransaction "[\"$TX\",{\"enableMemory\":true}]"
cast rpc --rpc-url "$LOCAL" --raw debug_traceTransaction "[\"$TX\",{\"tracer\":\"callTracer\"}]"
cast code "$ADDRESS" --block "$HEIGHT" --rpc-url "$LOCAL"
```

### Anvil transactions

Check the chain ID and hardfork and use a disposable unlocked local account

Pass a JSON array containing one transaction to `eth_sendTransaction` through [Cast RPC](https://github.com/foundry-rs/foundry/blob/b0a9dd9ceda36f63e2326ce530c10e6916f4b8a2/crates/cast/src/cmd/rpc.rs#L11-L63)

| Transaction | Fields | Gas |
|---|---|---|
| Creation | Omit `to` and supply the exact initcode | 3,000,000 |
| Call, including an expected revert | Destination, calldata and zero value | 100,000 at message entry plus intrinsic gas |

For a canonical deposit with `k` nonzero bytes in `word(x)` the intrinsic gas is `21,192 + 12k`

Set a legacy `gasPrice` with no fee caps or access list and require mined type `0x0`
Mine one transaction per block and pin block and parent hashes, transaction index, timestamp, base fee, gas limit, gas price, beneficiary, randomness, blob environment, sender, nonce, value, code and state before and after the call

Read slot `0` with `eth_getStorageAt` on both sides

Record genesis, initial allocation and block choices for reproducibility

Replay the captured environment or compare only fields shown to be independent of the changes
### Receipts and traces

Wait for the local transaction to be mined within the execution limit

Require a non-null receipt with the correct transaction, block, contract address where applicable, status, gas used and ordered logs

Read the returned bytes and halt reason from the [trace](https://github.com/foundry-rs/foundry/blob/b0a9dd9ceda36f63e2326ce530c10e6916f4b8a2/crates/anvil/src/eth/backend/mem/mod.rs#L2917-L2982)

Inspect call frames, step depth, PC, opcode, gas, reads, attempted writes, emitted logs and committed state

At `LOG1` read the pre-instruction stack and memory to reconstruct the attempted event, even when execution later ends in an exceptional halt

Mark the comparison incomplete if memory or trace depth is missing

Keep rolled-back effects separate and cross-check the trace, receipt and state reads

An `eth_call` alone leaves the committed change unknown
Distinguish success, explicit revert and exceptional halt with its reason

Keep empty return, empty revert, missing bytes, RPC error and process cutoff distinct and count an observed revert as a complete outcome

Report intrinsic gas, execution gas, refunds and receipt gas separately

Compare costs only for equivalent calls, excluding the test harness transaction from a direct call comparison
### Independent execution

Reconstruct the same message in the [Cancun reference](https://github.com/ethereum/execution-specs/blob/391d8a05d5cb182542ac7e7330c858b6ee03f990/src/ethereum/forks/cancun/vm/interpreter.py), including current and original storage, warm sets, frame context, gas and transaction environment

For each call create a fresh `TransactionState` with slot `0` in the [parent state](https://github.com/ethereum/execution-specs/blob/391d8a05d5cb182542ac7e7330c858b6ee03f990/src/ethereum/forks/cancun/state_tracker.py#L207-L230) and the target created in an earlier transaction

Capture `TransactionEnd.output` from the trace hook before the wrapper discards it and apply rollback at the message boundary

Leave missing state unknown even when the expected answer supplies a value

Compare status, raw output, committed slots, logs, effects and message gas

Count Forge and Anvil as one reference family because they share an implementation
### First difference

Check each observation against the fields specified by the independent Rattle model, then compare the engines

Report a disagreement even when one engine matches the model

Show the original input and the first differing field, adding the first different PC and source-map span when the trace permits

The first observed difference alone cannot identify its source-level cause

## Proof obligations

Give each claim an ID in the `evm.` namespace and record its binding, domain, assumptions, quantified variables, projections, dependencies and result

| ID | Quantification | Required result |
|---|---|---|
| `M1` | Every pair `b,x` in the [Credit domain](#credit-reference-contract) | The Rattle decision matches the rule, accepted sums stay in range and rejection preserves `b` |
| `M2` | Every finite list of admitted requests from a valid balance | Each prefix preserves the invariant and its balance equals the initial value plus accepted amounts |
| `H1` | Every `uint256 x` in the compiled `test_deposit` harness | Creation and getter checks pass and the actual call from 60 has the required success flag, exact response and final getter |
| `K1a`, `K1r` | Every admitted `b,x` split at `100 − b` | Direct KEVM execution of the full Forge runtime from PC `0` satisfies the success or revert rule, including logs and frame conditions |
| `B1`, `B2` | Every admitted `b,x` for the separate [88-byte program](#independent-bytecode-check) | Direct KEVM claims and an independent AnTT bytecode theorem establish the same Credit projection with separate gas conclusions |
| `A1` | One externally pinned instance | The bytes, fork, account state, context and required premises match a named proof |

`B1` requires both `B1a` and `B1r`

Apply `A1` only when the instance meets every concrete premise of the selected proof

A change to the address, sender, environment or surrounding world requires a new proof for that instance or a quantified frame theorem establishing independence from the change

A code match alone leaves this obligation open

Use the [same premises in the browser](#bind-a-claim-to-the-live-account) and keep imported proofs separate from local checks

`evm.K1a` and `evm.K1r` are independent of the [TVM K1 milestone](k.spec.md#1-decision-and-dependency-gate)

`M2` covers a sequence in the abstract model

To extend it to EVM calls, prove initialization, preservation of the relation between concrete and abstract states, admissibility at every step and closure under allowed intervening actions

### Verify state offline

The `E7b` worker starts from the approved read set, an external index digest and the execution hash `H` pinned at capture

Run a fresh check over the original responses with no Helios process, provider, cache or network

1. Reconstruct the complete fork-specific execution header from the raw response with [Alloy consensus](https://docs.rs/alloy-consensus/2.1.0/alloy_consensus/struct.Header.html#method.hash_slow), recompute its hash and match `H`, block number, timestamp and `stateRoot` to the snapshot
2. Check the chain and active fork against the external network lock and match every request, response ID, address and block selector to the frozen manifest
3. Verify the [account proof](https://eips.ethereum.org/EIPS/eip-1186) under that header's `stateRoot` using the requested address and the established [Alloy trie verifier](https://docs.rs/alloy-trie/0.9.8/alloy_trie/proof/fn.verify_proof.html)
4. For inclusion, compare the authenticated nonce, balance, storage root and code hash with the raw account fields, mapping RPC `storageHash` to `storageRoot`
5. Verify each storage path under that account's authenticated `storageRoot` with its 32-byte slot key, then compare the decoded value with both the raw response and snapshot
6. Match Ethereum Keccak-256 of the full returned code to the authenticated `codeHash` and to the runtime supplied to the claim

Use the libraries' canonical trie key and RLP encodings and distinguish inclusion from exclusion explicitly

For each present account require exactly the requested slot set, including entries with zero values

An exclusion proof establishes an absent slot with EVM value zero

A missing entry, a null response or a reported zero without a verified path leaves the read unresolved

Accept an empty proof list only when the library verifies exclusion against the authenticated empty trie root

For a proven absent account record exclusion and no deployed code, with storage and code binding inapplicable

Never use that result to satisfy a request for a deployed contract or fabricate slot proofs

Reconcile the exact account set and each slot set against the independent manifest, rejecting duplicate, extra and unbound observations

Leave the result relative to `H` until the source of that header is established

### Reproduce consensus offline

For `E7c` start a fresh [mainnet light client store](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/src/consensus_spec.rs#L45-L68) with an independently supplied checkpoint, policy and network lock

Repeat the approval and age checks at the externally pinned acquisition time

Report any present-day expiry separately

Replaying old evidence cannot renew approval for a new capture

1. Decode the [bootstrap and ordered updates](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/rpc/http_rpc.rs#L90-L128) from the original versioned responses with the locked fork schedule
2. Run [`verify_bootstrap`](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/src/consensus_core.rs#L29-L59) against the beacon root and current sync committee branch before `apply_bootstrap`
3. Recompute the [current slot](#consensus-transcript) for each recorded processing time and run [`verify_update`](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/src/consensus_core.rs#L61-L81) before `apply_update` with the genesis validators root and selected forks
4. Check the [periods, committee transitions, branches and signatures](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/src/consensus_core.rs#L248-L378) in order, then run `verify_finality_update` before `apply_finality_update`
5. Require the [resulting finalized header](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/src/consensus_core.rs#L137-L244) to match the recorded beacon slot and root, with the required participation and finality evidence
6. Verify the finalized header's [execution branch](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/src/proof.rs#L82-L114) under the admitted fork and derive the [execution block hash](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/consensus.rs#L68-L95), then require equality with `H` from `E7b`

Use the [light client sync protocol](https://ethereum.github.io/consensus-specs/specs/altair/light-client/sync-protocol/) and the [fork-specific header rules](https://ethereum.github.io/consensus-specs/specs/capella/light-client/sync-protocol/) for qualification

An update can pass validation without advancing the finalized header

Reject forced or optimistic progress as evidence of finality

Keep the beacon root, [execution payload commitment](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/src/types/mod.rs#L378-L394), execution block hash and state root distinct

For a payload header compare its committed `block_hash` and `state_root` with the execution header

Require separate qualification for any fork that changes the binding

Ordinary execution RPC responses alone leave consensus verification unavailable

### Apply a claim to an account

Extend `A1` with the read set, state root, block hash, checkpoint provenance and achieved [authentication results](#state-verdicts)

Keep supplied data, provider-reported finality and independently replayed consensus distinct

Require `E7b` and `E7c` for a claim that the instance is authenticated at a finalized mainnet block

Match the theorem's chain, fork semantics, account, code, sender, state, environment, gas and every other premise before applying it

The Cancun pilot fixes chain ID `31337` and cannot be applied directly to Ethereum mainnet

Require a theorem for the admitted mainnet semantics or a checked argument covering every differing premise

Otherwise keep the state evidence and report `instanceBinding=unsupported`

State proofs establish account data at a block and contract proofs establish behavior under their premises

Neither supplies the other's conclusion

### Native model and AnTT

Represent a word with four little-endian `u64` limbs and prove the conversion to `Σ limb[i] · 2^(64i)`

Use a separate big-endian wire codec and [keep all four limbs](#credit-in-the-browser) across the browser boundary

For Credit any nonzero high limb exceeds the spare capacity, so inspect the low limb only when all high limbs are zero

Return the original amount on rejection

Prove round-trip, uniqueness, the guard partition, absence of wraparound and the fold lemma

Compare all fields from the actual Rattle executable with fixed examples and both reference executions

Keep `modelContract`, `anttModel` and `anttBytes` separate

Build the actual Rattle target with preconditions, postconditions and totality requirements enabled and bind `M1` to its generated implementation obligation

A theorem about an independently authored function can satisfy only `anttModel`

If the checked link to the generated obligation is missing, keep the independent result and leave `M1` incomplete

Follow the [consumer pattern](../tools/tvm/lib/consumer.ts#L270-L355) in a fresh project

Generate only literals from checked data and import reviewed definitions, expected theorem types and independent applications to those literals

Require the exact dependency closure and allowlist of primitive extensions

Reject generated propositions and proof source supplied by the bundle

```bash
antt check --no-cache src
antt check src
antt-core --kernel both --allow-native-ext nat --show "$ROOT" cache
```

Start with an empty isolated cache and verify the expected object list after the second invocation

Repeat `--show` for all required roots and check both kernel summaries, complete types, zero skipped objects, zero holes and no unapproved axioms

Record the native natural-number extension explicitly and check that source and binary digests remain unchanged even on failure

Reject missing, vacuous, weaker or renamed statements

A kernel disagreement, stale result or missing consumer blocks the corresponding checked verdict

Track the [release checks in #82](https://github.com/ever-guild/rattle/issues/82) independently

### Kontrol harness

Run these candidate commands on a fresh copy of the exact Forge output and project

Check the parsed options, compiled modules and proof identities during qualification

```bash
kontrol build --no-forge-build --regen --rekompile
kontrol prove --match-test 'CreditTest.test_deposit(uint256)' --reinit \
  --schedule CANCUN --mode NORMAL --chainid 31337 --no-gas
```

Resolve [test selection](https://github.com/runtimeverification/kontrol/blob/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef/src/kontrol/foundry.py#L670-L717) to exactly `test%CreditTest.test_deposit(uint256)` before adding a fresh proof version

Require symbolic `x` to span all words and save concrete witnesses `40` and `41`

Check target code in the creation result and called account, the selector, actual call, success and rejection partitions and reached assertions

Exclude `setUp`, test state initializers, external fixtures, cheatcodes, hidden NatSpec constraints, tests expecting failure, unreviewed summaries and assumed success from `H1`
Inspect the [initial cells](https://github.com/runtimeverification/kontrol/blob/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef/src/kontrol/prove.py#L976-L1001) and [success predicate](https://github.com/runtimeverification/kontrol/blob/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef/src/kontrol/kdist/foundry.md#L169-L180)

Require `TEST_CONFIG`, stack checks, abstract gas, fresh test state, the expected default caller and no optimization that changes assumptions

Compare the generated K with the [selected modules](https://github.com/runtimeverification/kontrol/blob/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef/src/kontrol/kompile.py#L38-L49) and record the default `KONTROL-KECCAK` lemmas and [relaxed code size checks](https://github.com/runtimeverification/kontrol/blob/1ba255027b2ca7fe4c4f7908c8cc49e7d34219ef/src/kontrol/kdist/no_code_size_checks.md) as assumptions

Leave gas, deployability and arbitrary initial storage outside `H1`
Keep `out/kompiled/foundry.k`, all imported definitions, KORE, actual initial and target patterns, proof directory, KCFG and solver logs

Require successful subproofs and reachable post-states for any future setup or constructors

An unexecuted test cannot pass

### Direct KEVM claims

Follow the structure of the [upstream proof workflow](https://github.com/runtimeverification/evm-semantics/blob/d4bf484a5dfe1e38d729a30434cd6f41e3590fb2/tests/specs/examples/README.md) and [storage example](https://github.com/runtimeverification/evm-semantics/blob/d4bf484a5dfe1e38d729a30434cd6f41e3590fb2/tests/specs/examples/storage-spec.md) with the schedule, code, initial cells, properties and assumptions of the selected runtime

Use the plain [EVM semantics](https://github.com/runtimeverification/evm-semantics/blob/d4bf484a5dfe1e38d729a30434cd6f41e3590fb2/kevm-pyk/src/kevm_pyk/kproj/evm-semantics/evm.md) without Foundry cheatcodes

Give each runtime a separate directory with a reviewed `VERIFICATION` module and exactly two labeled reachability claims in `CREDIT-SPEC`

```bash
kevm kompile-spec credit-spec.k --target haskell --syntax-module VERIFICATION \
  --main-module VERIFICATION --output-definition credit-haskell
kevm prove credit-spec.k --definition credit-haskell --spec-module CREDIT-SPEC \
  --save-directory proofs --reinit
```

#### Entry state

Use the same complete runtime literal for `<program>` and account code, recompute valid jump destinations and compare the KORE literal with the pinned bytes

| Input | Required value |
|---|---|
| Execution | `NORMAL`, `CANCUN`, chain `31337`, `<useGas>true</useGas>` and 100,000 units of message gas |
| Call | Depth `0`, `caller = origin = sender ≠ target`, ordinary non-precompile addresses, zero value and a non-static call |
| Initial machine | PC `0`, zero refund, empty call stack, memory, word stack, output, logs and transient storage |
| Block | The manifest environment, with every context field bound or explicitly quantified |
| Storage | Clean, cold slot `0` with `b` in current and original storage, `0 ≤ b ≤ 100` and all other slots zero for the pilot |
| Input | The selector followed by exactly one 32-byte word for unsigned `uint256 x` |
Use the same complete base world with the target and sender for both branches

For each valuation initialize accessed accounts, original slot values, balances and nonces consistently across references

Compare storage extensionally, reading absent slots as zero only in a complete declared world

Keep attempted zero writes visible
#### Branches and effects

Require a reachable terminal status from `#execute` on each partition

Prove the guards disjoint and exhaustive and supply concrete satisfying valuations, including zero and `MAX`

- On success require `EVMC_SUCCESS`, the returned word, full persistent storage update, exact log list and unchanged non-target state
- On rejection require `EVMC_REVERT` and the full custom error, then prove the absence of writes and logs on the rejecting path or restoration by the enclosing call rules

Distinguish a raw halting frame from committed state because `#halt` alone cannot establish rollback

Reject a wildcard over an observed field or a postcondition copied into the initial constraints
Prove history constraints separately since equal terminal worlds can hide a call or write

Use a sound reachable-instruction analysis over all branch targets with a trace predicate for allowed effects, or a monitor whose projection preserves the underlying semantics

Require proof that every reached storage or log operation is allowed

A final-state result alone leaves history open
#### Gas and termination

Save each claim's exact dependencies and projection and state whether gas is quantified, fixed, abstracted or measured

A fixed budget gives no guarantee for larger budgets

Prove termination separately with a complete acyclic reachable control graph and strictly decreasing remaining path length or with a checked gas and frame measure

Without this evidence report only partial correctness

A timeout establishes neither termination nor its absence

### Accepting K proofs

The [PyK implementation](https://github.com/runtimeverification/k/blob/4a46d1231473b599c699160132fd6e76a5c46406/pyk/src/pyk/proof/reachability.py#L260-L307) can omit bounded leaves from failure and pending counts, and [admitted proofs can appear to pass](https://github.com/runtimeverification/k/blob/4a46d1231473b599c699160132fd6e76a5c46406/pyk/src/pyk/proof/reachability.py#L365-L373)

Review the proof graph even when the process succeeds

1. Enumerate the expected nonempty root set independently and check IDs, versions, exact initial and target terms, rule imports, subproofs and dependencies in typed APR proofs and KCFGs
2. Reject trusted claims, manual node deletion, graph edits, BMC, unapproved circularities, branch pruning by assumption and results from another dependency closure
3. Account for each reachable leaf and cover, require a feasible path to the specified target for each required partition and justify infeasibility for discarded branches
4. Require zero pending, failing, bounded, stuck, admitted, refuted or unresolved obligations
5. Withhold acceptance for a vacuous root, missing proof file, unknown solver answer needed for closure, exhausted budget or unavailable diagnostics
Replay a suspected mismatch on the concrete engines with the same program and domain before declaring a contradiction

Report any difference between harness and runtime premises and distinguish model rejection, inability to prove, inconsistent references and a reproduced violation
K results depend on the selected definitions, imported simplifications, K compilation and backend, solver, adapters and property encoding

Keep those assumptions after a clean rerun

Equal hashes or variable names leave any translation to AnTT unproved

## Independent bytecode check

Use `attach --runtime` with this hand-assembled program to calibrate the same deposit rule on the declared domain

The program has no selector, length or value check and no getter

Run it only in a disposable local fixture and keep its results separate from `K1a` and `K1r` for the Forge runtime

### Runtime bytes

```text
600435805f5460640310604357805f525f5401805f556020527ffc245a9f4bf476a488b7fec207a9a20518fe8009c53ba8abf3f879caf8af3aa160405fa160206020f35b63649e92e45f526020525f546040526044601cfd
```

| Program | Size | Ethereum Keccak-256 |
|---|---:|---|
| Runtime | 88 bytes | `0xc8a0d6aadf8c612e1be9cda3c5397877ac6268a51d083341572613a7f308f0e9` |
| Initcode | 102 bytes | `0x6afdfbbfffa2ff7d3e89c755d730f3cbd174b9a3ab30c07c64b3b60850e050a4` |

For local creation prepend `603c5f556058600e5f3960585ff3` to initialize slot `0` to 60 and return the 88 bytes starting at offset 14

`B2` starts at runtime entry and excludes the creation prefix

| Byte PCs, decimal | Required transition |
|---|---|
| 0–12 | Load `x` at offset 4 and `b` from slot 0, compute `100 − b` and use `LT` to test whether it is less than `x`, then `JUMPI` to 67 on rejection with `x` left on the stack on both paths |
| 13–24 | Store `x` in memory at 0, reload `b`, add, write slot 0 and store the result at memory offset 32 |
| 25–66 | Push the event topic, emit `LOG1` over 64 bytes and return 32 bytes from offset 32 |
| 67–87 | Place the four-byte error selector at offset 28, `x` at 32 and `b` at 64, then revert with 68 bytes from offset 28 |

### Gas calibration

Count only execution gas for one Cancun message with empty memory and logs, clean cold slot `0`, no access list and zero refund

Confirm these predictions with the locked runners before qualification

Use the [Cancun gas table](https://github.com/ethereum/execution-specs/blob/391d8a05d5cb182542ac7e7330c858b6ee03f990/src/ethereum/forks/cancun/vm/gas.py), [storage rules](https://github.com/ethereum/execution-specs/blob/391d8a05d5cb182542ac7e7330c858b6ee03f990/src/ethereum/forks/cancun/vm/instructions/storage.py), [EIP-2200](https://eips.ethereum.org/EIPS/eip-2200) and [EIP-2929](https://eips.ethereum.org/EIPS/eip-2929)

| Inputs | End at 100,000 gas | Ops | Spent | Minimum entry gas for that end | One less |
|---|---|---:|---:|---:|---|
| `b=60, x=50` | revert | 23 | 2,271 | 2,271 | Out of gas at PC 85 |
| `b=60, x=0` | success | 28 | 3,639 | 4,555 | Out of gas at PC 21 |
| `b=60, x=40` | success | 28 | 6,439 | 6,439 | Out of gas at PC 64 |
| `b=0, x=1` | success | 28 | 23,539 | 23,539 | Out of gas at PC 64 |

The common prefix through `JUMPI` costs 2,133 gas

A successful call spends 2,254 before `SSTORE` and needs 1,285 after it

The warm write costs 100, 2,900 or 20,000 gas and even a no-op write needs more than 2,300 gas remaining at entry to `SSTORE`

With 4,555 gas, `deposit(0)` succeeds and leaves 916

Run each case at 100,000 gas, the stated minimum and one less, seeding `b=0` in a separate local state

Check all 12 results and budgets, including rollback of the attempted write and event in both failures at PC `64`

### AnTT theorem for the bytecode

Define a closed small-step relation over program bytes, PC, bounded stack, memory, input, account context, original and current storage, warm set, gas, refund, logs and halt

Use unsigned words modulo `W` with the top item as the first operand for `SUB` and `LT`

Model memory growth, instruction widths, jump destinations, charges before effects, the stipend condition, exceptional halts and outer rollback

Give the separate evaluator an explicit unsupported outcome for unknown opcodes and account for EVM gas independently of the checker step limit

1. Check the literal list and its exact length in the theorem type and prove unique decoding, a single jump target at PC `67`, at most four stack items, at most 96 memory bytes and no unsupported operation on any admitted path
2. Prove one-step correspondence between evaluator and relation for each reachable state including faults, then compose the steps from entry and derive the branch condition from input bytes and storage
3. Account for all 28 or 23 instructions and prove termination on the stated domain
4. Prove `project(run(bytes, initial(b,x,100000))) = encode(model(b,x))` and the unchanged frame for every admitted pair, including the exact initial-state and projection definitions in the consumer closure
5. Prove each of the four minimum budgets separately
6. Instantiate the four boundary cases and the broad matrix independently and check `B1` against KEVM and `B2` with both AnTT kernels

Keep decoding, a concrete trace theorem and a quantified bytecode theorem as separate roots

Agreement on the common projection leaves a general KEVM-to-AnTT translation unproved

To extend the AnTT relation to a real `solc` output, cover every reachable instruction, dispatcher path, context, memory operation, gas charge and rollback and prove the theorem for that exact literal

Matching the 88-byte program on the test matrix alone leaves this work open

## Evidence and verdicts

### Record formats

Define closed JSON Schema 2020-12 variants under `tools/evm/schemas/` and validate invariants across records

| Value | Encoding |
|---|---|
| Document | UTF-8 with unique keys |
| Bytes | Lowercase, even-length hex after `0x` |
| Address | 20 bytes |
| Word or hash | 32 bytes |
| SHA-256 | 64 hex digits without a prefix |
| Unsigned quantity | Decimal string without leading zeros except `"0"` |
| Signed delta | Decimal string with a minus only for a negative value |
| JSON number | Declared nonnegative safe-integer counter |

Check widths before conversion and normalize RPC quantities separately while keeping the original responses

### Project

Resolve IDs in the initial `verification/project.json` relative to `verification/` and supply the reviewed engine registry, worker locations, source roots and external pins independently

Expand plan IDs recursively to a set of obligations

`formal` covers the Solidity fixture, while the separate `bytes` plan for raw code requires `anvil`, `eels`, `model`, `compare`, `M1`, `M2`, `B1a`, `B1r` and `B2`

For an instance review add `A1` to the applicable runtime plan

```json
{
  "schema": "rattle.evm.project.v1",
  "id": "credit",
  "profile": "evm-cancun-v1",
  "subject": {"kind": "foundry", "contract": "src/Credit.sol:Credit", "profile": "default"},
  "chainId": "31337",
  "properties": ["deposit"],
  "cases": ["credit-13"],
  "plans": {
    "local": ["build", "forge", "anvil", "eels", "model", "compare"],
    "formal": ["local", "M1", "M2", "H1", "K1a", "K1r"]
  }
}
```

### Deposit property

In `properties/deposit.json`, `credit-v1` resolves to the independently reviewed [rule and codec](#credit-reference-contract)

The fixture fixes the block environment and other accounts

An attached project supplies its own reviewed relation and version independently of the program under test

```json
{
  "schema": "rattle.evm.property.v1",
  "id": "deposit",
  "origin": "spec/evm.spec.md#credit-reference-contract",
  "relation": "credit-v1",
  "signature": "deposit(uint256)",
  "selector": "0xb6b55f25",
  "pre": {
    "calldataBytes": 36,
    "slot": "0",
    "balanceMin": "0",
    "balanceMax": "100",
    "amountBits": 256,
    "value": "0",
    "entryGas": "100000",
    "slotAccess": "cold-clean"
  },
  "observe": ["status", "output", "storage", "logs", "frame"],
  "model": "credit",
  "harness": "test%CreditTest.test_deposit(uint256)",
  "runtimeClaims": ["K1a", "K1r"]
}
```

### Expected call

`cases/credit-13.json` contains the [nine independent cases and four ordered calls](#credit-cases)

For the independent deposit of 40 the expected record is

```json
{
  "schema": "rattle.evm.vector.v1",
  "id": "independent-40",
  "property": "deposit",
  "before": "60",
  "input": "0xb6b55f250000000000000000000000000000000000000000000000000000000000000028",
  "status": "success",
  "output": "0x0000000000000000000000000000000000000000000000000000000000000064",
  "after": "100",
  "logs": [{
    "emitter": "target",
    "topics": ["0xfc245a9f4bf476a488b7fec207a9a20518fe8009c53ba8abf3f879caf8af3aa1"],
    "data": "0x00000000000000000000000000000000000000000000000000000000000000280000000000000000000000000000000000000000000000000000000000000064"
  }]
}
```

Resolve `target` to the bound address in each observation

Never fill a missing observation from the expected vector

### Adding a relation

Review four artifacts with stable IDs

- A total Rattle function from normalized pre-state and call to the expected observation
- An AnTT specification of that function
- A codec between wire bytes and typed inputs and outputs
- Obligations with exact test or runtime bindings, omitting the test binding explicitly for raw code

Include a witness per branch and a negative control per observable

Build the relation into the local registry before verification and reject attempts to register executable code through an attached JSON file

### Record invariants

| Record under `rattle.evm.*.v1` | Required data and invariants |
|---|---|
| `project` | Exactly one [Foundry subject](#project), `runtime` with `codeFile` or `snapshot` with `snapshotFile`, with no cycles, unknown plan stages, duplicate IDs or implicit plan downgrades |
| `lock` | Revision and dirty tree digest, project, source inventory, profile, requirements, cases, claims, toolchain, qualification pins, observed runtime or explicit unbound state, limits and assumption IDs |
| `case` | ID, property, program and context digests, ordered predecessor or fresh state, account, caller, origin, value, calldata, gas, warm state, block fields and required projection, with each sequence step taking the preceding committed result |
| `observation` | Case and actual entry digests, engine, status and reason, output, storage before and after, reads, attempted writes and committed diff, ordered logs, calls, gas breakdown, receipt and trace references, missing fields |
| `claim` | ID, property, engine, subject bytes or model root, exact statement and type, quantified domain, fork, projection, assumptions, dependencies, termination, limits, solver or kernel records, outcome and witness |
| `report` | Job, lock and plan digests, requested and excluded properties, artifact and deployment binding, stage results, coverage by selector and projection, claims, differences, unresolved items, metrics, errors and overall conclusion |
| `index` | Sorted unique relative paths, sizes and raw SHA-256 for every bundle file except the index, including the report and all referenced files, with the index digest returned separately |

### Authenticated snapshots

Extend `rattle.evm.snapshot.v1` with one closed variant

For `origin=helios` require the existing [snapshot fields](#saved-state) and exactly one `authentication` record matching this [JSON Schema 2020-12](https://json-schema.org/draft/2020-12/schema)

Keep existing origins unchanged and reject `authentication` on them

Match the requested profile to the external lock before accepting the snapshot so removing the record cannot downgrade a check

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "schema", "profile", "network", "acquiredAt", "checkpointRoot",
    "approval", "networkLock", "toolLock", "readSet", "finalizedHeader",
    "executionHeader", "reads", "consensus"
  ],
  "properties": {
    "schema": {"const": "rattle.evm.authentication.v1"},
    "profile": {"const": "ethereum-helios-v1"},
    "network": {"const": "mainnet"},
    "acquiredAt": {"type": "string", "pattern": "^(0|[1-9][0-9]*)$"},
    "checkpointRoot": {"type": "string", "pattern": "^0x[0-9a-f]{64}$"},
    "approval": {"$ref": "#/$defs/ref"},
    "networkLock": {"$ref": "#/$defs/ref"},
    "toolLock": {"$ref": "#/$defs/ref"},
    "readSet": {"$ref": "#/$defs/ref"},
    "finalizedHeader": {"$ref": "#/$defs/ref"},
    "executionHeader": {"$ref": "#/$defs/ref"},
    "reads": {
      "type": "array", "minItems": 1, "uniqueItems": true,
      "items": {
        "type": "object", "additionalProperties": false,
        "required": ["address", "proof", "code"],
        "properties": {
          "address": {"type": "string", "pattern": "^0x[0-9a-f]{40}$"},
          "proof": {"$ref": "#/$defs/ref"},
          "code": {"$ref": "#/$defs/ref"}
        }
      }
    },
    "consensus": {
      "oneOf": [
        {"type": "null"},
        {
          "type": "object", "additionalProperties": false,
          "required": ["bootstrap", "updates", "finality", "executionLink"],
          "properties": {
            "bootstrap": {"$ref": "#/$defs/ref"},
            "updates": {"type": "array", "uniqueItems": true, "items": {"$ref": "#/$defs/ref"}},
            "finality": {"$ref": "#/$defs/ref"},
            "executionLink": {"$ref": "#/$defs/ref"}
          }
        }
      ]
    }
  },
  "$defs": {
    "ref": {"type": "string", "pattern": "^[0-9a-f]{64}$"}
  }
}
```

Each `ref` is the SHA-256 of an indexed file under `inputs/ethereum/`

Resolve it by digest and expected record type, checking the original bytes and size before decoding

Use closed versioned records for the following inputs and preserve upstream response bodies verbatim as separate indexed files

| Input | Required binding |
|---|---|
| `acquiredAt` and `approval` | Unix seconds at capture, checkpoint root and slot, independent source and approval ID, validity interval, age limit and clock policy |
| `networkLock` | Chain ID, execution genesis hash, genesis validators root and time, preset, seconds per slot, fork schedules, endpoint IDs, clock source and precision, isolation, fallback and time limits |
| `toolLock` | Adapter and library versions, source and binary digests, configuration, dependency closure and qualification pins |
| `readSet` | Target plus sorted, unique addresses and their sorted, unique slot keys, including all declared dependencies |
| `finalizedHeader` | Provider observation with beacon header, slot, root, fork, finality status and execution commitment |
| `executionHeader` | Raw block request and response, canonical header bytes, active fork, number, hash, timestamp and state root |
| `reads` | One row per address in manifest order, with raw `eth_getProof` and `eth_getCode` exchanges including IDs and selectors |
| `consensus` | Raw bootstrap, ordered required committee updates, finality update and the branch binding the finalized beacon header to the execution commitment |

#### Consensus transcript

Each `bootstrap`, `updates` item and `finality` reference resolves to a closed record with exactly the following fields

| Field | Rule |
|---|---|
| `schema` | `rattle.evm.consensus-entry.v1` |
| `kind` | `bootstrap`, `update` or `finality` matching the enclosing field |
| `forkVersion` | Four bytes from the approved consensus schedule, checked against the response variant |
| `request`, `response` | Indexed SHA-256 references to the original request and response bytes |
| `position` | Zero-based decimal index in a batch or `"0"` for a single response |
| `processedAt`, `currentSlot` | Unix seconds and slot as unsigned decimal strings |

Store each batch once and require unique ordered positions with no missing or unaccounted update

Require nondecreasing processing times within the approval interval and no later than `acquiredAt`

Reject times before genesis and compute `currentSlot = floor((processedAt − genesisTime) / secondsPerSlot)` using the network lock and integer arithmetic

Apply the separately fetched finality update last even when a committee update also carried finality information

Allow an empty update list only when the verified store needs no committee update

`executionLink` resolves to a closed `rattle.evm.execution-link.v1` record with exactly `schema`, `forkVersion`, `beaconRoot`, `beaconSlot`, `executionHash`, `branch` and `header`

Use 32-byte roots and hashes, a decimal slot, the ordered 32-byte branch nodes and an indexed reference to the original fork-specific light client header

Derive the branch position from the pinned fork rules and require the verified header, recorded finalized header and execution header to agree

Use `consensus=null` only for a capture without `--include-consensus` and never infer a complete transcript from a final header

Compare approval, network, tool and read set digests with independently supplied pins and match every shared field against the outer snapshot

### State verdicts

Record the result, reason, evidence digest and scope of each check independently

| Field | Positive result | Limit |
|---|---|---|
| `consensusVerification` | `checked` after fresh `E7c` processing | Relative to the approved checkpoint, time, network and client rules |
| `finalityEvidence` | `provider-reported` at capture or `reproduced` after `E7c` | Only the named finalized beacon and execution headers |
| `accountProof` | `included` or `excluded` per address | Relative to the checked header's `stateRoot` |
| `storageProof` | `included` or `excluded` per key | Relative to a proven account's storage root |
| `codeBinding` | `matched` per included account | Complete runtime against its authenticated code hash |
| `instanceBinding` | `matched` for `A1` | All premises of one specific claim and its requested provenance |
| `kevmRuntime` | `closed` | The selected KEVM runtime obligation |
| `anttBytes` | `checked` | The selected AnTT bytecode theorem |

Use `inapplicable` for storage and code of a proven absent account, `not-run` outside the requested checks and `inconclusive` for missing evidence

Keep proof rejection, unsupported semantics and an observed mismatch distinct

A capture alone leaves fresh offline checks `not-run` and an execution-only check cannot promote `provider-reported` to `reproduced`

### Verdicts

Keep each result tied to its exact claim and scope

| Check | Fields | Verdicts |
|---|---|---|
| Identity and comparison | `artifactBinding`, `instanceBinding`, `observations` | `matched`, `mismatch` |
| Kernel | `anttModel`, `anttBytes` | `checked`, `rejected` |
| K | `kontrolHarness`, `kevmRuntime` | `closed`, `refuted` |

Record `forgeTests`, `modelContract` and `termination` independently

Use `not-run` for work outside the plan and `blocked`, `unsupported` or `inconclusive` where applicable

A rejected proof leaves the truth of the proposition open

Expand the plan before execution and require the exact nonempty set of expected IDs

Check `planned = matched + mismatched + unsupported + unresolved` per engine and projection with unique membership, no extra cases and ordered sequence links

Count missing observations as unresolved and keep the plan incomplete when a required worker is skipped
Require inhabited domains, full coverage, closed obligations, matching bindings, the exact requested observations and termination evidence for each formal claim on its named machine

Report partial correctness separately

`H1` covers only the harness assertions and `M1` and `M2` cover only the model
A complete local run can report `observed-agreement` and a complete formal run can report `established-in-profile` with its scope per machine

For a deployed claim also require `A1`

Keep successful results when one engine is unavailable and mark the formal plan incomplete

Never issue a contract-wide verdict without its scope
### Exit status

Write one JSON document to stdout and diagnostics to stderr

Use the first applicable row and retain every reason and difference in the report

| Exit | Condition |
|---|---|
| `2` | Invalid or unsupported request |
| `3` | Missing qualification, unassessed input or rejected required proof |
| `5` | Incomplete evidence, exhausted limit or runner failure |
| `4` | Confirmed discrepancy or failed comparison |
| `0` | All command obligations fulfilled |

For calibration require each expected failure to occur for the expected reason

### Bundle and replay

Stage `project/`, `lock.json`, `inputs/`, `build/`, `cases/`, `observations/`, `comparisons/`, `claims/`, `metrics.json`, `report.json` and `index.json` in a new directory

Include original bytes and normalized records and validate the full graph before publishing by atomic rename

Reject absolute paths, traversal, links, duplicate paths, unindexed files, missing data, digest drift and exceeded size or nesting limits before evaluation

Keep private source, snapshots and traces out of shared CI artifacts and exclude environment secrets and Anvil key output from every archive

Both commands require an external index pin and must never execute a file from the bundle

Keep these rules for [exchange with a browser](#portable-verification-bundle)

| Command | Work | Result |
|---|---|---|
| `replay` | Use the installed reader and known pure relations to recompute integrity, membership, projections and recorded conclusions offline without project execution, solvers or proof checkers | Recorded verdicts with fresh proofs marked `not-run` |
| `verify` | Validate the independent project and tool locks, regenerate inputs in a clean workspace and rerun requested engines and proof consumers | Compare semantic results and obligations, allowing only declared nondeterministic metadata such as timings |

Key caches by the complete input closure and require fresh evidence for formal verification

### Recheck a capture

Pass the externally supplied digest as `pin` and the independently approved root as `root`

```bash
rattle-evm replay --bundle snapshot --index-sha256 "$pin" --json
rattle-evm verify --snapshot snapshot --index-sha256 "$pin" --checks state --json
rattle-evm verify --snapshot snapshot --index-sha256 "$pin" --checks state,consensus \
  --checkpoint "$root" --json
```

`replay` validates indexed data and recomputes recorded conclusions without running either proof worker

`verify --snapshot` uses the external policy and fresh workers offline

`state` rechecks `E7b` relative to the captured header

`state,consensus` also requires a capture made with `--include-consensus` and rechecks `E7c`

Match the same externally pinned index when using `snapshot/snapshot.json` for `attach` or `bind` and lock its digest into the project before any `A1` check

## Reuse decisions

### Survey on 29 December 2026

The [project registry](https://github.com/ever-guild/rattle-bench/blob/38ef498e71be08a65c39bdcbda2f36deedd9c02c/research/projects.tsv) listed 34 entries

The review covered root documentation and directory listings for 32, including all seven [benchmark entries](https://github.com/ever-guild/rattle-bench/blob/38ef498e71be08a65c39bdcbda2f36deedd9c02c/results/fqs-v2.md) and 12 direct forks including Ever Guild

`cfigueiroa/guizo` and `disturbing/rattle` were unavailable during the review

Searches for `EVM`, `KEVM`, `Ethereum`, `Solidity` and `foundry.toml` on indexed default branches found no ready Foundry-to-KEVM driver in this sample

The [423-entry discovery list](https://github.com/ever-guild/rattle-bench/blob/38ef498e71be08a65c39bdcbda2f36deedd9c02c/research/discovery.tsv) and searches for `JUMPDEST` and `DELEGATECALL` in AnTT and Solidity references in Rattle identified standalone work

Count `jiayaoqijia/evm-rattle` and [alt-research/evm-rattle](https://github.com/alt-research/evm-rattle/blob/e917654463e1754c625f648e96a56879e480676c/evm/src/machine.rt#L351-L386) once because both refer to GitHub repository `1503273769`

The survey depends on indexing and branch coverage and reproduces no benchmark rank, badge or upstream proof

### What to reuse

| Source | Proposed use | Local acceptance and limits |
|---|---|---|
| [WC/1](../tools/contracts/README.md), [metered price](../tools/contracts/acceptance/meter_proof.py), [Tolk inventory](../tools/tolk/src/manifest.ts) and [TVM bundle](../tools/tvm/lib/bundle.ts) | Start with a separate review directory, externally pinned replay, an exact-body theorem and first difference reporting | Define EVM schemas independently of the WASM host, TON cells, kernel verdicts and transaction semantics |
| [Sidewinder instruction boundaries](https://github.com/BrianBland/sidewinder/blob/8729b7307d6cb857520f9d9ce090bce7a038e656/crates/evm/specs/Instructions.antt#L8-L25) and [opcode table](https://github.com/BrianBland/sidewinder/blob/8729b7307d6cb857520f9d9ce090bce7a038e656/crates/step/specs/Opcodes.antt) | Port `width`, instruction boundaries and `Destination` before the step rules, regenerate local types and specialize the table to Cancun | Cross-check all 256 bytes, reject jumps into PUSH data and test empty, truncated and zero-width immediates under the declared policy |
| [Sidewinder storage](https://github.com/BrianBland/sidewinder/blob/8729b7307d6cb857520f9d9ce090bce7a038e656/crates/gas/specs/Lib.antt#L25-L41), [journal](https://github.com/BrianBland/sidewinder/blob/8729b7307d6cb857520f9d9ce090bce7a038e656/crates/evm/lemmas/NoTrace.antt#L46-L67) and [proof limits](https://github.com/BrianBland/sidewinder/blob/8729b7307d6cb857520f9d9ce090bce7a038e656/docs/PROOFS.md#L99-L106) | Then adapt original and present values, the next value, cold access, signed refunds and restoration lemmas | Prove the link from the donor's abstract outside-operation relation to local storage, log and frame transitions and exclude the node, ISA patch and JIT |
| [davesnx](https://github.com/davesnx/rattle-wasm/blob/f37c7a5e73f8f87b7f3883cde33906f1e85fbd34/rattle/logic/wasm-output/src/Branch.antt#L164-L228) and [Open Rattle](https://github.com/openrattleorg/rattle/blob/d053cba3cbd2c955d9857ec8c6456acf96dc7401/ptx-model/cosim/run_cosim.py) | Start with the design of a theorem about the supplied bytes and require both named comparison engines | Change the byte literal, invert a branch and remove a reference in separate controls, with no code import |
| [i098](https://github.com/i098/rattle.wasm/blob/ac35022d7d74629701fdc86df95a680f4990c298/rattle/compiler/backend/codegen/wasm64/specs/Link.antt#L89-L110), [by77er](https://github.com/by77er/rattle-wasm/blob/748a2ea1f3cf53bced211a62ff16721d6aaf6d52/backend/src/Proof/PlatformClaim.antt#L1-L28) and [pmarreck](https://github.com/pmarreck/rattle/blob/f1ec82c8b2d8b38f593867d5ccd31a31b44bfeb1/lab/validator/conjunction/replay.sh#L1-L17) | Then adapt exact relocation coverage, explicit host premises and independently derived controls at one less than the minimum | Use EVM link positions and gas rules and prove EVM obligations independently of WASM |
| [alt-research/evm-rattle](https://github.com/alt-research/evm-rattle/blob/e917654463e1754c625f648e96a56879e480676c/evm/src/machine.rt#L351-L386) | Compare frames and turns separately and try the [state-test adapter](https://github.com/alt-research/evm-rattle/blob/e917654463e1754c625f648e96a56879e480676c/tests/statetest/README.md) in an isolated Osaka profile | Limit the comparison to [Osaka and Amsterdam](https://github.com/alt-research/evm-rattle/blob/e917654463e1754c625f648e96a56879e480676c/evm/specs/Forks.antt#L12-L20), respect [proof exclusions](https://github.com/alt-research/evm-rattle/blob/e917654463e1754c625f648e96a56879e480676c/SOUNDNESS.md#L342-L354), require exact nonempty case IDs and compare more than roots |
| [N42](https://github.com/n42blockchain/n42-ra/blob/3b28c342facd1ce42d1a5671030e315460c4e765/crates/execute/src/revm.rt#L45-L108), [eth-rattle](https://github.com/alt-research/eth-rattle/blob/13f9d3b9e0672cca0d364953da245cdd63af6b8c/README.md#L37-L51) and [joshuaTTL](https://github.com/joshuaTTL/evm-rattle/blob/1d129db617c9990e59bea24f4829e3adf5fc7452/RESULTS.md#L103-L137) | Compare rule selection, status, gas, ordered logs, changed accounts and slots, keeping fast and reference results separate | Exclude Amsterdam constants, require evidence beyond memory safety for functional correctness and confirm permission before any import |
| [evm-abi-rt](https://github.com/nuthatch-org/evm-abi-rt/blob/26b1f7b45bc17673b3603570c8492ead4384fd9f/README.md#L13-L21) | Recreate controls for ABI padding, width, trailing data and events and compare independently derived bytes with Cast | Track the pending build and proofs reported by the author and distinguish canonical inputs from those a dispatcher accepts |

The [frames test](https://github.com/alt-research/evm-rattle/blob/e917654463e1754c625f648e96a56879e480676c/tests/frames/src/main.rs#L77-L118) uses expected fields in its observation

Replace that projection before treating the comparison as independent

### Importing code

This proposal imports no third-party implementation

For each future import record the owner, upstream URL, exact commit and blob, paths, authors, license, notices, transformation, dependencies, local roots and controls in `UPSTREAM.md` and a machine-readable origin map

Preserve authorship and notices

- For a coherent component separate the unmodified import and local adaptation into two commits
- For a compatible fork preserve ancestry as in [PR #9](https://github.com/ever-guild/rattle/pull/9)
- For a small port preserve the author and original revision with the reviewed diff

Recheck all dependencies and proofs locally before use

Review each candidate file before importing an Apache-2.0-compatible subset of [Sidewinder](https://github.com/BrianBland/sidewinder/blob/8729b7307d6cb857520f9d9ce090bce7a038e656/THIRD_PARTY.md#L7-L10)

Replace `RattleGenerated.Prelude` and generated donor types with explicit local definitions and correspondence lemmas

If the dependencies exceed the pilot, keep the design as a reference and implement the finite profile independently

Keep the GPL-3.0 [evm-rattle](https://github.com/alt-research/evm-rattle/blob/e917654463e1754c625f648e96a56879e480676c/LICENSE) and [eth-rattle](https://github.com/alt-research/eth-rattle/blob/13f9d3b9e0672cca0d364953da245cdd63af6b8c/README.md#L37-L51) experiments in optional, separately obtained checkouts

### Optional Foundry comparison

[Foundry v1.11.0](https://github.com/foundry-rs/foundry/tree/a85487150c92bfc121bd8e574288c60373253c0c) selects `check*` or `prove*` for its [native symbolic tests](https://github.com/foundry-rs/foundry/blob/a85487150c92bfc121bd8e574288c60373253c0c/crates/evm/symbolic/README.md#L61-L100)

Give `check_deposit` its own harness ID with the same assertion body, requalify configuration defaults and recompile under the same compiler lock before comparing target bytes

Run `forge test --symbolic --match-test check_deposit --json` and record bounds and `pass`, `fail_counterexample` and `incomplete` outcomes separately

Keep this comparison optional until the same domain and observations can be measured

Two solver runs over the same definition still share one machine

### Helios source review

Use [a16z/helios at `499f2af7670830932eadd85c4319b0d8c7569781`](https://github.com/a16z/helios/tree/499f2af7670830932eadd85c4319b0d8c7569781) as the initial qualification candidate

The [workspace](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/Cargo.toml#L1-L49) declares `0.12.2` and the [MIT license](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/LICENSE#L1-L21) requires retaining the copyright and permission notice in copies or substantial portions

Review dependency licenses separately and keep the upstream components in optional workers

| Component | Reuse | Remaining work |
|---|---|---|
| [Ethereum client](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/consensus.rs#L377-L391) and [RPC interface](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/rpc/mod.rs#L15-L22) | Bootstrap and sync from an explicit root | Capture raw versioned responses before [typed decoding](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/rpc/http_rpc.rs#L90-L128) discards the envelope |
| [Execution provider](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/core/src/execution/providers/rpc.rs#L235-L295) | Resolve proofs and nonempty code by the selected header hash | Record the actual hash selector and canonicality request and retain explicit code reads even when Helios can infer empty code |
| [Execution proofs](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/core/src/execution/proof.rs#L17-L105) | Account, storage, exclusion and code checks backed by Alloy | Recheck raw evidence in a new process against the independent read set and distinguish empty values from missing proofs |
| [`helios-consensus-core`](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/src/lib.rs#L1-L9) | Typed verification and store transitions without the networking client | Supply the approved clock and fork inputs, verify before applying each update and check the final execution binding |

Pin [`Cargo.lock`](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/Cargo.lock) and the [consensus dependencies](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/Cargo.toml#L6-L29), including Alloy `2.1.0`, `alloy-trie` `0.9.8`, SSZ, tree hashing and BLS verification

Prefer the upstream libraries to a second implementation of consensus or trie verification

A fresh process checks the evidence independently of provider verdicts while still sharing library assumptions

Record the checkpoint authority, clock, network configuration, light client assumptions, decoders, libraries and adapter as trusted inputs

The remaining work includes qualification against independent fixtures, complete recording, correct fork selection and a checked link between the two headers

No AnTT theorem about these libraries follows from replay

The [account](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/core/tests/rpc_account_proof.rs#L16-L41) and [storage](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/core/tests/rpc_storage_proof.rs#L16-L46) tests cover a different address and a missing slot with mock responses

Add tests that inspect the exact outbound selectors for both proof and code reads

The [consensus runner](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/tests/runner/mod.rs#L27-L97) exercises a minimal preset and the [official vector suite](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/consensus-core/tests/sync.rs#L3-L27) requires separate input and explicit execution

Require additional mainnet-preset cases, including a committee transition, before qualification

Qualify the [browser bindings and artifacts](#browser-build-records) separately

## Implementation order

Start with one local result across `E0`–`E2`

A developer can reproduce the deployed bytes, see why the deposit of 50 failed, check the next deposit of 40 and replay the comparison without K or network access

Review each step independently and keep the original acceptance criteria when a proof remains open

| Step | Requires | Result | Acceptance |
|---|---|---|---|
| `E0` | Existing checkout | Schemas, profile registry, source and binary locks, isolated workers | Qualify each engine as it enters the plan with a valid return, empty revert, custom error, exceptional halt, wrong fork and timeout |
| `E1` | `E0` for Foundry | `init`, `attach`, `inspect`, `generate` and `lock` with unchanged sources and reproducible runtime bytes | Detect a duplicate name, changed metadata byte, altered compiler setting, unresolved link and unexpected immutable |
| `E2` | `E1` and `E0` for EELS | Rattle model and wire codec, Forge tests, 13 calls on Anvil and EELS and offline replay without K | Compare receipts and state in order and require exactly one Forge fuzz test with 256 completed cases, a saved seed and no skipped tests |
| `E3` | `E2` and `E0` for AnTT | `M1`, `M2`, codec theorems, all 10,706 model cases and independent roots checked by both kernels | Reject a missing object, altered theorem type, unexpected axiom, false fold and stale cache |
| `E4` | `E2` and `E0` for Kontrol | `H1` with a fresh proof graph and exact assertion coverage, excluding events | Reject a missing test, empty domain, dropped rejection branch, hidden assumption, admitted or bounded leaf and stale setup |
| `E5` | `E2` and `E0` for KEVM | `K1a` and `K1r` for the full Forge runtime including dispatch | Check both branches at `b=60` and at `b=0,100` and reject a harness-only result, ignored event or unresolved leaf |
| `E6` | `E3` and `E5` | `B1` and `B2`, 13 calls and 12 gas controls on Anvil and EELS, all 10,706 pairs in the Rattle evaluator and EELS | Reject changed bytes and jumps into immediate data at admission or in the theorem and keep the Osaka comparison optional |
| `E7` | `E3` and `E5` | `A1` on a saved local account and a [second project](#second-project) attached read-only | Reproduce identity and claim from a clean build and reject a different block, state, code, missing read or delegated target |
| `E8` | `E3` through `E7` | Installed CLI and skill, path-filtered tests and reproducible qualification reports | Test a clean external project, offline replay, full verification, rollback and existing commands without EVM tools |
| `E9` – optional | [Prerequisites by step](#browser-acceptance) | [Browser-native contract verification with Helios WASM](#browser-native-contract-verification-with-helios-wasm) | Compare the CLI, Chromium and Firefox and distinguish local checks from producer reports |

### Optional work alongside E7

Keep `E7` and `E8` usable with local accounts when no Ethereum client or endpoint is available

| Step | Requires | Acceptance |
|---|---|---|
| `E7a` – authenticated state acquisition | `E1` and `E0` for the Helios worker | Capture a single finalized block, full declared read set, raw proofs and code, with provider provenance |
| `E7b` – offline state proof verification | `E7a` and `E0` for the state worker | Recompute header identity, inclusion or exclusion, byte equality and read coverage with the network disabled |
| `E7c` – reproducible consensus verification | `E7b` and `E0` for the consensus worker | Reproduce finality from the independent checkpoint through a committee transition and bind exactly the execution header checked by `E7b` |

Require the original `E7` checks and all three optional steps before advertising an authenticated mainnet instance review

Reuse those interfaces and controls for [`E9b`](#browser-acceptance)

### State acquisition controls

Freeze the expected checkpoint, time, network, read set, header, roots, account and slot values, code and outcomes outside the worker under test

Derive expectations from reviewed consensus vectors and an independent execution reference

Use a recording endpoint for request assertions and separately pinned variants for semantic failures so a changed index cannot hide the intended error

| Input or change | Required result | Exit |
|---|---|---:|
| Valid finalized state, one present slot and one proven absent slot | `included` and `excluded` at the same header, exact code and `finalityEvidence=reproduced` after full verification | `0` |
| Proven absent account with no requested slots in an exclusion check | `accountProof=excluded`, no deployed instance | `0` |
| Checkpoint differs from the external approval | `checkpoint-mismatch` before sync | `3` |
| Expired, future or exactly age-limit checkpoint | `checkpoint-age` with no fallback | `3` |
| Optimistic header supplied as finalized | `not-finalized` even if the state proofs match | `3` |
| Mixed block hashes or changed execution header | `block-mismatch` with the offending read | `4` |
| Incorrect account proof or storage path | `invalid-account-proof` or `invalid-storage-proof` with the address and affected key | `3` |
| Changed runtime byte | `code-mismatch` with the expected and actual code hashes | `4` |
| Missing storage evidence | `missing-storage-proof` with the first absent key, including a requested zero | `5` |
| Duplicate or undeclared account or slot | `invalid-read-set` | `2` |
| Unsupported fork or a mainnet request for the chain-`31337` claim | `unsupported-fork` or `incompatible-instance`, retain independent state results | `2` |
| Provider lacks `eth_getProof` or hash selection | `unsupported-provider` without a fallback read | `2` |
| RPC unavailable or timed out | `rpc-unavailable` with no accepted capture | `5` |
| Ordinary execution responses only or missing required committee update | `missing-consensus-evidence` for a requested `E7c` check | `5` |
| Changed processing slot or reordered committee updates | `invalid-consensus-transcript` | `3` |
| Invalid finality update or execution branch | `invalid-finality` or `invalid-execution-link` | `3` |
| Complete capture, two fresh workspaces with network access denied | Identical replay conclusions and fresh state and consensus results, zero network attempts | `0` |

Use the [exit priority](#exit-status) and report all independent failures

Within one priority use stage order, address bytes and slot bytes to select the first diagnostic

Check completeness before validating dependent claims and suppress derivative errors for missing prerequisites

### Rollback

Disable the adapter in the external registry and restore the previous qualified tool and network locks

Retain indexed evidence and reports under their original versions and invalidate dependent caches and instance bindings

Block unavailable fresh checks explicitly and never reinterpret an authenticated snapshot as an ordinary RPC observation

Repeat the original local, formal and saved-account checks without Helios, credentials or network access

### Negative controls

Keep requirements, inputs and expected observations fixed

Build and pin each deliberate variant in an isolated run so an expected byte change cannot mask a semantic difference

| Change | Required result |
|---|---|
| Replace `>` with `>=` | Detect rejection of 40 from 60 |
| Remove the event or exchange its fields in separate runs | Report the event difference even if `H1` still closes |
| Return the previous balance | Detect the wrong return value |
| Change only the error payload | Fail the exact-byte assertion |
| Restore the original | Reproduce the original observations |

In separate runs alter the bundle index, delete a case, duplicate one ID, change the predecessor of an ordered call and remove a mandatory worker

Require each change to fail for its own reason

A missing proof cannot serve as the expected negative result for a false statement

### Second project

For `E7` use an external Foundry workspace with a minimal concrete subclass of [OpenZeppelin ERC20 v5.4.0](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/c64a1edb67b6e3f4a15cca8909c9482ad33a02b0/contracts/token/ERC20/ERC20.sol#L99-L105)

Pin the vendored dependency and [license](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/c64a1edb67b6e3f4a15cca8909c9482ad33a02b0/LICENSE), use name `Units` and symbol `UNT` and call only `_mint(msg.sender,100)` in the constructor

Keep inherited methods unchanged and attach after the build with no verification directory present

The first run must inventory unsupported mappings and indexed events and leave the transfer property open

Add a separate `evm-cancun-erc20-v1` profile for this review

Use the actual storage layout for the balance mapping, canonical address encoding, concrete slot derivation and the indexed `Transfer` event

Fix distinct nonzero addresses for deployer `A` with 100 units and recipient `B` with zero

Derive and compare both mapping keys independently, check they differ and pin all other slots

Separate mint logs from transfer logs and inspect the complete [update logic](https://github.com/OpenZeppelin/openzeppelin-contracts/blob/c64a1edb67b6e3f4a15cca8909c9482ad33a02b0/contracts/token/ERC20/ERC20.sol#L159-L204)

From fresh states test transfers of `0`, `1`, `100`, `101` and `MAX` to `B`, a self-transfer of 1 and a zero-address transfer of 1

Check both balances, unchanged supply and allowances, exact boolean or error bytes, event emitter, all three topics and data

Require an event and an unchanged balance on self-transfer
Use direct runtime claims and a pinned local instance binding for every `uint256 x` with fixed `A` and `B`

| Amount | Result | Balances | Event |
|---|---|---|---|
| `x ≤ 100` | `true` | `100 − x` and `x` | Exactly one transfer |
| `x > 100` | `ERC20InsufficientBalance(A,100,x)` | Unchanged | None |

Prove the sum and both component balances

Prove unchanged allowances by excluding all other slot writes

A single allowance read leaves this property open
Keep the two alternate recipients as concrete checks only

Exclude `approve`, `transferFrom`, arbitrary token implementations, proxies, other histories and live chain state

If the extension remains incomplete, report the first unsupported operation and keep `E7` open

Publish the exact scope of the first supported audit

### Delivery and review

Use the [CI graph](../ci.bzl) and [input classifier](../tools/ci/src/inputs.rs) to select focused profile and driver tests

Run expensive proofs manually on pinned workers and record cold and warm time, peak memory, graph sizes, evidence size and unresolved reasons

Promote only repeatable checks

[PR #137](https://github.com/ever-guild/rattle/pull/137) brought the [arithmetic checks](https://github.com/ever-guild/rattle/commit/86b6d64363dd0fe3b7bd313fcc574be93e46666a) into `main` after the [initial review](https://github.com/ever-guild/rattle/tree/1931d39d00b362f4ad2e2358b82cee14d2f8bbf1)

Before sharing checker or qualification code, recheck those changes and the status of [PR #112](https://github.com/ever-guild/rattle/pull/112) and [PR #131](https://github.com/ever-guild/rattle/pull/131) against the selected revision

Publish `skills/rattle-evm/SKILL.md`, the support table, a reproducible example and [agent guidance](../docs/llms.txt) only for capabilities in the selected release

Preserve the previous installation and verify rollback

For each result report the contract, runtime hash, fork, inputs, assumptions, checked properties, unsupported requests and one replay command

## Browser-native contract verification with Helios WASM

`E9` is an optional way to review one deployed contract from a static page

Enter an Ethereum mainnet address and, if available, open a published [verification bundle](#portable-verification-bundle) with its independently approved index digest

Show which bytes and storage values belong to the account, which claims apply to it and which checks the browser ran

Without a bundle, check the header, account, code and explicitly requested slots

Leave contract properties unassessed and never infer the storage layout from the address

Serve the page and its pinned assets from [GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) or another static host

A live read needs approved Ethereum endpoints that accept requests from that origin

The user needs no application server, local proof tools, wallet, private key, message signature or transaction

Keep Foundry, Kontrol, KEVM and AnTT in the [producer workflow](#what-each-check-establishes)

No step in `E0`–`E8` depends on `E9` and no Rattle installation requires Helios

### Two independent builds

| Module | Inputs | Responsibility |
|---|---|---|
| [Helios WASM](#helios-in-a-browser) | Approved checkpoint and network, address and frozen read set | Sync the light client, verify consensus relative to the checkpoint, select one finalized header and obtain account proofs, storage proofs and code |
| [Rattle WASM](#credit-in-the-browser) | Validated snapshot, supported claim records and call inputs | Decode the declared state, run the reference model, check premises and compare projections with the supplied observations |

Build, qualify and pin the modules separately

Use a small JavaScript or TypeScript host for the page, file selection, worker messages, deadlines and downloads

Pin the page and its workers independently of the contract publisher and make those assets available locally for offline review

Give each module a dedicated Web Worker with separate memory and pass bounded data by value

Keep network access in the capture worker and use the same offline interfaces for imported and freshly captured evidence

Use reviewed adapters for parsing, evidence checks, claim selection and report encoding

Require the Rattle module and its adapters to validate widths, types, identifiers, lengths and bindings before evaluating a rule

Admit only known relations and display unknown ones as `unsupported`

Resolve executable assets and endpoints only from the approved deployment and network locks

#### Resource limits

Pin the exact import and export names, kinds and signatures for each binary before instantiation

Allow only the reviewed Helios bindings and the [Rattle library imports](#credit-in-the-browser) in their respective workers

Exclude shared memory, WASI, wallet providers and application callbacks

Restrict the Helios transport to approved endpoint origins and read methods, deny redirects to other origins and give the model and proof checker no network access

Set finite limits in the external tool lock for initial and maximum memory pages, input and expanded bytes, depth, proof nodes, messages, output and elapsed time per stage

Check memory bounds before instantiation and block any build whose growth cannot be bounded

The [Rattle inspector](../tools/wasm/inspect.mjs#L119-L123) requires a maximum of 4,096 pages for ordinary private memory

Apply a separate deadline to synchronization and enforce all deadlines from outside the worker

On completion, replacement, cancellation or error, stop pending reads, close the provider, release buffers and object URLs and [terminate the workers](https://developer.mozilla.org/en-US/docs/Web/API/Worker/terminate)

Terminate a stalled worker even if cleanup never returns

Discard late messages by run ID and clear results for the previous address, network or bundle before starting another run

A trap, exhausted limit or interrupted check leaves that result unresolved

### Helios in a browser

Start with the [TypeScript provider](https://github.com/a16z/helios/tree/master/helios-ts) and the [pinned Rust client](#helios-source-review) on Ethereum L1

Qualify the following sequence against the actual outbound requests and the resulting light client store

| Step | Browser operation | Required check |
|---|---|---|
| Before initialization | Validate [the capture inputs](#pin-the-inputs) outside the client | Match the exact 32-byte root, independent source and approval, slot, trusted time, age, genesis, network and fork schedules before any request |
| Start | `await createHeliosProvider(config, "ethereum")` | Supply explicit `network: "mainnet"`, `executionRpc`, `consensusRpc`, `checkpoint` and `dbType: "config"` in a fresh worker |
| Sync | [`await provider.waitSynced()`](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/lib.ts#L128-L147) | Confirm the bootstrap used the approved root and require a finalized light client header |
| Pin | [`provider.request`](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/lib.ts#L281-L288) with `eth_getBlockByNumber` and `["finalized", false]` once | Bind its execution hash `H` and state root to that finalized header, rejecting an optimistic head |
| Read | [`provider.request`](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/lib.ts#L212-L220) with `eth_getProof` and `eth_getCode` | Use the same hash selector for every account and dependency and save the complete [E7a evidence](#read-one-block) |
| Close | [`await provider.shutdown()`](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/lib.ts#L420-L436) in `finally` after creation | Close on every exit and verify that later requests fail |

Call `provider.request({method, params})` with `[address, keys, selector]` for [`eth_getProof`](https://eips.ethereum.org/EIPS/eip-1186) and `[address, selector]` for `eth_getCode`

Use [`{blockHash: H, requireCanonical: true}`](https://eips.ethereum.org/EIPS/eip-1898) for `selector`

Read any further header data by `H` alone

#### What the provider still needs

The [factory](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/lib.ts#L44-L47) accepts a [configuration](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/lib.ts#L455-L491) with optional fields and [defaults to local storage](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/lib.ts#L86-L101)

The Rust constructor [substitutes the network checkpoint](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/src/ethereum.rs#L94-L102) for an absent or malformed value and [inherits defaults](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/src/ethereum.rs#L118-L135) that [disable strict age checking](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/ethereum/src/config/mod.rs#L124-L143)

Require the [in-memory configuration](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/src/ethereum.rs#L33-L46), strict age enforcement and disabled fallback inside the client as well as the preflight check

[Sync completion](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/core/src/client/node.rs#L273-L288) alone cannot establish finality for `H`

The Rust bindings decode [block and code requests](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/src/ethereum.rs#L265-L288) and [proof requests](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/src/ethereum.rs#L305-L321) into typed values

The [execution provider](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/core/src/execution/providers/rpc.rs#L235-L279) selects by hash and can infer empty code

[`helios_getCurrentCheckpoint`](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/lib.ts#L300-L302) does not return the sync transcript

The published API alone cannot supply the raw requests and responses required by `E7a` or the evidence needed by `E7c`

Prefer a small upstream extension to the existing bindings

1. Require the exact checkpoint and strict policy at construction and expose the effective settings and verified bootstrap identity
2. Expose the finalized beacon header, execution link and [ordered transcript](#consensus-transcript) from the same sync
3. Capture the original envelopes before decoding and enforce the canonical hash selector and explicit code read in the read-only transport, including when code is empty

Reuse the [E7b header, trie and code checks](#verify-state-offline) with Alloy in an offline instance of the qualified Helios build

Recompute `H`, check the account path under `stateRoot` and each slot under `storageRoot` and compare Ethereum Keccak-256 of the runtime with `codeHash`

Check the whole declared read set and preserve the distinction between exclusion and a missing response

Use [`helios-consensus-core`](#reproduce-consensus-offline) for a fresh `E7c` replay from the external checkpoint

Do not implement another light client or fall back to a trusted RPC

Report `unsupported` for a missing interface and `blocked` for a missing qualification or approval

Leave the affected checks unavailable even if a provider returned a plausible balance

### Portable verification bundle

Use the [existing bundle and index](#bundle-and-replay) in both directions

For a published contract add `inputs/portable.json` with exactly the following fields under the [record encodings](#record-formats)

| Fields | Meaning |
|---|---|
| `schema` | `rattle.evm.portable.v1` |
| `network`, `chainId`, `genesisHash`, `evmProfile`, `fork` | Network identity and execution semantics of the claims |
| `address`, `runtime`, `codeHash` | Target, reference to the complete runtime and its Ethereum Keccak-256 |
| `abi`, `storageLayout` | References to the exact ABI and compiler layout for those bytes |
| `project`, `lock`, `plan` | References to the reviewed project, pinned tools and dependencies, input domain and selected checks |
| `claims` | Ordered references to [claim records](#record-invariants) with unique IDs, statements, premises, proof identifiers, proof objects and producer results |
| `cases`, `observations`, `report` | References to the ordered inputs, expected and actual projections and producer report |
| `snapshot` | Reference to the original snapshot or `null` when the producer makes no instance claim |

Use SHA-256 references to indexed files of the expected type and require the complete transitive inputs for each requested check, including exact tool versions, proof dependencies and replay data

Bind each ordered object inventory, statement root and result to its claim ID and enforce the externally selected claim set even when the bundle omits a claim

Check the raw SHA-256 of `index.json` against a pin obtained independently of the download before accepting any producer attribution

Record who approved the pin and how it was obtained

A digest inside the archive cannot authenticate its publisher

Reject a substituted bundle even when every internal checksum agrees

Treat all imported bytes as data, including scripts, WASM, model sources and proof objects

Use only the separately pinned application and known decoders

| Direction | Action |
|---|---|
| CLI to browser | Open the indexed bundle, validate its closure offline, rerun supported comparisons and preserve each producer result alongside the fresh result |
| Browser to CLI | Export a new indexed directory with `snapshot.json`, original evidence, report and separate index digest, leaving any producer bundle unchanged |

For live reads use `rattle.evm.snapshot.v1` with `origin=helios` and the unchanged [authentication record](#authenticated-snapshots)

Bind the browser build and worker locks through `authentication.toolLock` and keep the original `authentication.reads` and `authentication.consensus` files

Preserve the producer index digest separately from the fresh capture digest and independently approve each before reuse

Run [`replay` and `verify --snapshot`](#recheck-a-capture) offline on the export

For full contract verification run [`verify --project`](#start-a-review) on the trusted project and original producer bundle, then repeat `A1` against the separately pinned capture

A state-only export supplies no contract proof

### What the browser checked

Extend the [report](#verdicts) with a closed `rattle.evm.browser.v1` record containing `schema`, `build`, `producerIndex`, `checks` and `metrics`

Use the external browser build digest for `build` and the approved bundle digest or `null` for `producerIndex`

Keep separate rows in `checks` for every planned check, subject and source

Each row contains exactly `field`, `subject`, `source`, `result`, `reason` and `evidence`

Identify the subject by block hash, address, slot, case or claim ID as applicable

Use `imported` for producer statements and `browser` for local work

Report `bundleProvenance=matched` only for a valid independently pinned bundle and `not-run` when none was supplied

For each result use the existing verdicts, a reason code and an ordered list of indexed evidence digests, including the consumer identity for a fresh proof

| Question | Required evidence |
|---|---|
| Which header is final? | [`consensusVerification` and `finalityEvidence`](#state-verdicts) with checkpoint, beacon root and `H` |
| Which state belongs to it? | `accountProof` and `storageProof` per address and key under the authenticated roots |
| Is this the same program? | `codeBinding` against the account and `artifactBinding` against the producer's exact runtime |
| Who supplied the claims? | `bundleProvenance` matched to the independently approved index and source |
| Does the rule apply here? | `instanceBinding` and the result for each premise of `A1` |
| What did the model do? | `observations` for the local model inputs, outputs and first difference from an independent expectation |
| Which formal results were checked here? | Separate `kontrolHarness`, `kevmRuntime`, `anttModel` and `anttBytes` entries with consumer identity and proof scope |

Never promote a result from one row or source to another

Keep imported `closed` or `checked` results visible as producer reports even when the corresponding browser result is `not-run`

Running Helios in WASM adds no formal proof of Helios

Running the Rattle library leaves [`proof: unchecked`](wasm.spec.md) unchanged

#### Bind a claim to the live account

Check [`A1`](#apply-a-claim-to-an-account) for each selected claim against the fresh snapshot

For [`K1a` and `K1r`](#direct-kevm-claims) match the full runtime, chain ID, fork, account and storage, sender, origin, calldata, value, environment, frame conditions, dependencies, warm state and gas

Check the branch guard against the decoded balance and amount

A proof of slot `0` alone cannot show that every other slot is zero

Require evidence for each premise or a checked theorem making that premise unnecessary

Show the first differing field with expected and actual values and list every unresolved premise

Require the [fresh state and consensus results](#state-verdicts) for an authenticated instance, even when the producer supplied its own snapshot

For example, the Cancun pilot expects `chainId=31337` and Ethereum mainnet has `chainId=1`

Report `incompatible-instance` even for identical code and retain any independent state results

Keep the harness, model and separate [88-byte program](#independent-bytecode-check) outside a claim about the deployed Forge runtime

### Credit in the browser

Build the [reference model](#native-model-and-antt) with [`rattle-wasm build --library`](../tools/wasm/README.md#share-a-rule-across-applications) in a separate trusted build

Pin `main.rt`, [`ffi.json`](../tools/wasm/driver.mjs#L132-L151), `build.json` and `program.wasm`

The [existing Credit library](../tools/wasm/examples/credit/ffi.json) uses `u64` and asks the host for a limit

Its [history theorem](../tools/wasm/README.md#check-the-proof-with-antt) assumes that the host commits each returned balance

Give the read-only Solidity model its own manifest, tests and proof obligations

| Proposed interface | Contract |
|---|---|
| Application imports | Empty list |
| Export | `deposit` with eight `i64` parameters and one `i32` result |
| Input | Four low-to-high limbs for `b` followed by four for `x`, with limit 100 fixed by the rule |
| Result | `0..100` for a successful new balance, `101` for a revert preserving `b`, any other result invalid |

Reject `b > 100` before calling the model

Decode each 32-byte big-endian word into four unsigned limbs with `BigInt`

Pass `signed = BigInt.asIntN(64, limb)` to each `i64` parameter after checking `BigInt.asUintN(64, signed) === limb`

Reject out-of-range values before conversion and never pass a word or limb through JavaScript `Number`

The result `101` carries only the rejection decision

Reconstruct `0x649e92e4 || word(x) || word(b)` from the original validated inputs and prove that the encoded result and reconstructed effects agree with the [native model](#native-model-and-antt) on both branches

Use only the [fixed runtime imports](../tools/wasm/vendor/src/driver.rs#L79-L95) for `rattle.abort`, `rattle.trap` and `rattle.remainder`

Treat a trap or abort as a failed model run, never as an EVM revert

Apply the [library host rules](../tools/wasm/SECURITY.md#check-the-host) even when the application declares no imports

#### What the user sees

Show the network, address, block number and hash with the checkpoint and [separate consensus, state and code results](#what-the-browser-checked)

List each property, who checked it, satisfied and missing premises, unchecked properties and the local model outcome

Offer the report and indexed snapshot for download

Run two independent [Credit cases](#credit-cases) from the same starting balance

| Balance | Amount | Limit | Model result | Expected contract effects |
|---:|---:|---:|---|---|
| 60 | 40 | 100 | Success, balance 100 | Return `word(100)` and emit `Credited(40,100)` once |
| 60 | 50 | 100 | Rejection, balance 60 | Revert with [the exact error](#credit-reference-contract) and emit no log |

Compare the expected effects with any independently recorded observations and identify the first difference

Label these as examples when the observed state differs or no compatible layout is available

Never replace a live balance with 60 or present a prediction as an observed transaction

### Independent browser proof checking

Treat `E9d` as research into a minimal WASM build of an existing [AnTT kernel](../antt/docs/core-checker.md)

Start with the model theorem for `M1` and its complete ordered [`.oantt` files](../antt/crates/antt-core/src/files.rs#L85-L116)

Pin [format `98`](https://github.com/ever-guild/rattle/blob/86b6d64363dd0fe3b7bd313fcc574be93e46666a/antt/crates/antt-formats/src/envelope.rs#L8-L17) and the producing build for this experiment

Reject source-only markers, interfaces without bodies and unsupported versions

Use a fresh offline worker, a bounded in-memory reader and an independently pinned statement, type, roots and dependency graph

Keep elaboration, tactics, project execution and dynamic extensions out of the browser

The [native checker](../antt/crates/antt-core/src/lib.rs#L4-L18) has two kernels

The [proved kernel](../antt/docs/kernel/proved.md#L50-L55) can reserve up to 128 GiB per heap and the [other kernel](../antt/kernels/judge/src/raw.rs#L70-L102) uses Linux mappings

Qualify the chosen kernel's allocator, stack limits, integer operations, input reader and any required native rules on the WASM target

Record the kernel revision, port changes, compiler, host, engine and trusted extensions, including `nat` when needed

Do not transfer a native implementation theorem to a changed memory model

Require agreement with [both native kernels](#native-model-and-antt) on complete types, root and dependency hashes, axiom sets and rejection cases

Require zero holes, skipped items, trusted cached bodies and unapproved axioms or extensions

Repeat the [`E3` controls](#implementation-order) in both browsers, including a false fold, stale cache, missing dependency, changed theorem type, invalid proof term and unexpected axiom in independently pinned variants

Allow `source=browser` and `anttModel=checked` only when the named consumer has rechecked the entire closure for the pinned root after qualification

Attach the object list, statement and dependency hashes, kernel digest, extension list and axiom report to that result

Keep the native two-kernel gate and require a separately checked bytecode theorem and binding to its exact bytes for `anttBytes`

Until qualified, leave browser rechecking `unsupported`

KEVM and Kontrol results remain imported until each has a separately qualified consumer

### Browser build records

Use the [Helios source and license](#helios-source-review) at `499f2af7670830932eadd85c4319b0d8c7569781` and its [`@a16z/helios` 0.12.2 build](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/package.json#L1-L33) as the first candidate

The [npm record](https://registry.npmjs.org/@a16z%2fhelios/0.12.2) names that commit

Verify the archive integrity before checking the individual files

| Published input | SHA-256 |
|---|---|
| [`helios-0.12.2.tgz`](https://registry.npmjs.org/@a16z/helios/-/helios-0.12.2.tgz) | `90992b0f1e29a35fb056961b92bf1231e1ec38c421d2db24322c79e5cd4cb35a` |
| `dist/lib.mjs` | `b0b980ce24b87385fbb6aa3925fd4d57e4b9dc3fccdc73c4c7f83c6a26562e35` |
| `pkg/index.js` | `92549113312cc2c419c1fd58ba10b63ea094cf59f8d47550ed1847441a31628f` |
| `pkg/index_bg.wasm` | `78e9d4cf9078943c85147c6a22b7fd37938e043ae505ca8e08b721350e164216` |

The [ES build](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/vite.config.js#L8-L23) embeds the same 2,665,945 WASM bytes

The module declares 22 initial memory pages and no maximum

Keep `E9b` blocked for this distribution until a bounded build, strict checkpoint policy and complete evidence export pass qualification

Run the browser controls explicitly because the [package test script](https://github.com/a16z/helios/blob/499f2af7670830932eadd85c4319b0d8c7569781/helios-ts/package.json#L15-L22) runs no tests

Use [Rattle `1.0.0-alpha.3`](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.3) at `055aa49879971af9367bf9e906cc157f63a80b9a` as the initial library toolchain and retain the [Apache-2.0 license](../LICENSE) and applicable third-party notices

The [driver](https://github.com/ever-guild/rattle/blob/86b6d64363dd0fe3b7bd313fcc574be93e46666a/tools/wasm/driver.mjs#L132-L151) reviewed on `main` matches the release file with SHA-256 `4c854cdf9b605013c40608f8b369e2c7be888ce7ad30cc1e5bd202979071db8b`

Recheck the [host assumptions](https://github.com/ever-guild/rattle/blob/86b6d64363dd0fe3b7bd313fcc574be93e46666a/tools/wasm/SECURITY.md#check-the-host) at the selected revision

Pin a separate deployment manifest outside the proof bundle

Record versions, full source commits, licenses, dependency locks, build flags, browser versions, worker policies and SHA-256 of every delivered page, script, worker and WASM binary, including embedded bytes

Require new pins for the proposed adapters, model and any kernel port before qualification

A package digest alone establishes neither build reproducibility nor formal correctness

Prefer upstream releases and small upstream changes to a maintained fork

### Browser acceptance

Freeze independent expectations, tool locks, clocks, input digests and limits outside the page

Use the [Credit reference executions](#independent-execution) and [state fixtures](#state-acquisition-controls), including separately pinned invalid inputs

| Step | Requires | Acceptance |
|---|---|---|
| `E9a` – offline browser verification | `E2` and the indexed bundle reader | Import the pinned bundle, run the model and reproduce the report with all network access denied |
| `E9b` – Helios WASM integration | `E9a` and the [E7a–E7c interfaces](#optional-work-alongside-e7) | Capture a finalized mainnet state, recheck state and consensus offline and round-trip the snapshot through the CLI |
| `E9c` – deployed contract binding | `E9b`, `E7` and a qualified claim for the target profile | Check `A1` for both admitted branches and explain every incompatible or unresolved premise |
| `E9d` – independent browser proof checking | `E9a` and `E3` | Recheck the [model root](#independent-browser-proof-checking) in both browsers and match both native kernels on the positive and negative controls |

While `E7a`–`E7c` are pending, use recorded fixtures with the same frozen read set, indexed capture, state verdicts and consensus transcript

Require `E7a`, `E7b` and `E7c` before admitting live capture in `E9b`

Treat the experimental `E9d` checker as a separate offline consumer outside the two required modules

Require the same offline cases on the CLI, Chromium and Firefox for every admitted check

Test browser-only failures in both browsers against the same expected stage and reason

Compare exact normalized outcomes, evidence digests, projections and ordered reasons for the same deterministic inputs

Report capabilities and consumer identities separately so an unavailable checker cannot count as agreement

| Input or change | Required result |
|---|---|
| Published CLI bundle, then browser export | Same independent outcomes in both browsers and a fresh CLI verification of the export |
| Offline reload from local assets and inputs | Zero network attempts, identical replay of the 13 calls and a separate model run on the 10,706 pairs |
| Amount `2^64`, `2^255` or `MAX` | Exact rejected amount and unchanged balance, with no truncation |
| One changed runtime byte or an invalid account or storage path | `code-mismatch`, `invalid-account-proof` or `invalid-storage-proof` at the affected read |
| Omitted slot and verified exclusion | `missing-storage-proof` for the omission and `excluded` with value zero for the proved absence |
| Missing, malformed, incorrect or stale checkpoint | Reject before client creation with no default, cached root or fallback request |
| Optimistic header, changed hash or wrong network | `not-finalized`, `block-mismatch` or `network-mismatch` even when returned code matches |
| Incompatible fork, chain, state, sender, dependency or gas | Keep `A1` open with the exact failing premise |
| Replaced index, internally consistent substitute bundle or changed object | Reject against the external pin or indexed digest before evaluation |
| Imported proof success without a browser consumer | Show only the producer's result and no fresh proof success |
| No bundle | Allow only supported state and identity checks, with no formal claim |
| Unavailable RPC, CORS denial, timeout or worker limit | Report the failed stage, close the worker and keep independent offline results |
| Repeated runs, cancellation and address changes | No live provider, retained buffer or stale verdict from an earlier run |

Record raw and compressed JS and WASM sizes, peak worker and linear memory, cold start, synchronization, state verification and proof recheck times under `metrics`

Use bytes and milliseconds and record hardware, browser builds, cache conditions and trial counts separately from reproducible conclusions

Measure each phase against the limits fixed before qualification, including a warm repeat of each supported check

Never report zero for an unavailable measurement or skipped check

To roll back, disable the affected profile, restore the previous pinned static assets and invalidate dependent caches

Retain the original evidence for offline review and repeat the [local checks](#rollback) without Helios
