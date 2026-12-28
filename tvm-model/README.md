# Prove and compare TVM arithmetic programs

The [arithmetic profile](profiles/cp0-arith-v1.json) covers 12 of 919 CP0 instructions. Start with a [single proof](#prove-and-verify-one-run) or [qualify the complete profile](#qualify-the-arithmetic-profile) against both reference implementations

Use Node.js 24 and run the commands below from the repository root

## Check the saved results

```bash
npm ci --prefix tools/tolk --ignore-scripts --no-audit --no-fund
npm ci --prefix tools/tvm --ignore-scripts --no-audit --no-fund
npm run typecheck --prefix tools/tvm
npm test --prefix tools/tvm
node tools/tvm/cli.ts inventory --check --json
```

The last command checks the [source lock](sources.lock.json), the CP0 fingerprint and saved results for [24 fixed programs](fixtures/cp0-arith-v1/vectors.json) and [256 mixed programs](fixtures/cp0-arith-v1/mixed.json)

It works offline with the TVM dependencies installed, without Lean, Fift or Acton

Omit `--sources` for the offline check. An empty `--sources` value gives exit `2`

The [coverage table](COVERAGE.md) tracks [decoding](#check-the-instruction-stream), [reachable steps](#check-reachable-steps), [concrete programs](#check-the-regression-corpus) and end-to-end proofs separately

## Run an arithmetic program

Use a [request](schemas/request.schema.json) with one ordinary code cell, a bottom-first stack, gas and fuel from the [arithmetic profile](../spec/tvm.spec.md#5-first-accepted-profile)

Run the example from the repository root with Node.js 24 and the dependencies above

```bash
tvm=(node tools/tvm/cli.ts)
casefile=tvm-model/fixtures/cp0-arith-v1/add42.json
result=$("${tvm[@]}" run --request "$casefile" --json)
bundle=$(jq -r .bundle <<<"$result")
pin=$(jq -r .indexSha256 <<<"$result")
jq '{steps, events, observation, proof}' <<<"$result"
jq '.events[] | [.index, .kind, .instruction.bits, .gasAfter, .after.stack]' "$bundle/trace.json"
"${tvm[@]}" replay --bundle "$bundle" --index-sha256 "$pin" --json
```

The two pushes and ADD leave 42 on the stack. The implicit return brings the total to 75 gas. The fifth step halts and commits the two empty cells, giving six events

With `fuel` set to 4, both commands exit with 5 and retain the prefix through the return at bit 40 in `trace.json`. The bundle contains `stop.json` in place of `observation.json`

With `gasLimit` set to `"74"` and the original fuel, the VM halts with visible exit −14, stack [75] and no commit. The command exits with 0 for this complete observation

Keep the index digest outside the bundle. Replay uses the same local TypeScript interpreter to regenerate every event from the saved request and checks the [fixed environment](profiles/oracle60-v1.json), profile, lock, driver, outcome and report

The interpreter shares arithmetic rules with the step comparison. It assumes the fixed registers and unused host state, including the donor's `c7`, and does not execute the donor or a proof checker. Both commands keep `proof`, `coreRecheck`, `traceVerification` and `comparison` at `not-run`

## Check signed arithmetic

For `−5 / 2` TVM returns −3 for DIV and −2 for DIVR and DIVC

Check the [addition rules](antt/src/Addition.antt), [rounding proofs](antt/src/Division.antt) and [boundary cases](antt/src/Boundaries.antt) with the checker from this checkout

```bash
(cd antt && cargo build --locked --package antt --bin antt)
node tools/tvm/rounding.ts --antt antt/target/debug/antt
```

The [runner](../tools/tvm/rounding.ts) turns 36 [saved Fift results](fixtures/rounding-v1.json) into AnTT equations in a temporary project and checks the entire project with `--no-cache`

It then changes just the tie direction in the temporary copy and requires the checker to refuse `negative-tie`

To compare all 36 captures against the pinned Fift build again, use the directory prepared in [Rebuild the sources](#rebuild-the-sources)

```bash
node tools/tvm/rounding.ts --sources "$TVM_SOURCES" --antt antt/target/debug/antt
```

Each request puts the numerator below the divisor on the stack and runs one of `a904`, `a905` and `a906` with 1000000 gas

The instruction uses 26 gas and the implicit return uses 5

These three instructions exercise rounding separately from the twelve IDs in `cp0-arith-v1`

See [the limits of the proof](CLAIM.md#signed-arithmetic) before using the results

## Check the code cell

Use the [P01 consumer](consumer/src/P01.antt) to check which bytes the model reads from a single-root BoC

Use a matching `antt` and `antt-core` pair from one checker distribution and the Node.js dependencies above

From the repository root, set `ANTT_BIN` and `ANTT_CORE_BIN` to those executables and run

```bash
work=$(mktemp -d)
request=tvm-model/fixtures/cp0-arith-v1/add42.json
node tools/tvm/p01.ts check --request "$request" --antt "$ANTT_BIN" --core "$ANTT_CORE_BIN" \
    --witness "$work/p01.json" --json > "$work/report.json"
pin=$(jq -er .witnessSha256 "$work/report.json")
node tools/tvm/p01.ts replay --request "$request" --witness "$work/p01.json" \
    --witness-sha256 "$pin" --json
```

For `add42`, the 18 input bytes contain root 0 and the five code bytes `80148016a0`

The fresh check uses an isolated copy of the projects, first with `--no-cache` and then with a fresh object cache for both kernels

It requires the [seven roots](CLAIM.md#single-root-boc) with no axioms and writes a new [witness file](schemas/p01-witness.schema.json) only on success

Keep the pin separately and retain the original request file byte for byte

Offline replay requires Node.js and the reviewed checkout with its dependencies

It rebuilds the two literal lists, byte count and source identities, checks the external pin and returns `proof=not-run` and `coreRecheck=not-run`

Use `check` again for a new proof verdict

Exit 2 indicates invalid arguments or an inadmissible request

Exit 3 indicates a missing or rejected theorem or an unapproved axiom

Exit 5 indicates an inconclusive check, for example when a tool is unavailable or a proof object is missing or damaged

If `antt` exits successfully but the fresh cache lacks `TvmConsumer.P01.oantt` or `TvmConsumer.Literal.oantt`, the driver names the missing object and reports `coreRecheck=not-run`

Neither a rejection nor an inconclusive check writes a witness

The check covers the [BoC format](CLAIM.md#single-root-boc) only

## Check the instruction stream

Use the [P02 consumer](consumer/src/P02.antt) with the same matching checker pair and dependencies as [P01](#check-the-code-cell)

```bash
work=$(mktemp -d)
request=tvm-model/fixtures/cp0-arith-v1/add42.json
node tools/tvm/p02.ts check --request "$request" --antt "$ANTT_BIN" --core "$ANTT_CORE_BIN" \
    --witness "$work/p02.json" --json > "$work/report.json"
jq '.instructions' "$work/p02.json"
pin=$(jq -er .witnessSha256 "$work/report.json")
node tools/tvm/p02.ts replay --request "$request" --witness "$work/p02.json" \
    --witness-sha256 "$pin" --json
```

| Bit offset | Width | Bytes | ID | Operand |
|---:|---:|---|---|---:|
| 0 | 16 | `8014` | `PUSHINT_8` | 20 |
| 16 | 16 | `8016` | `PUSHINT_8` | 22 |
| 32 | 8 | `a0` | `ADD` | `null` |

The [witness](schemas/p02-witness.schema.json) contains the original BoC, payload, three instructions and total width of 40 bits

A replacement such as `80158015a0` leaves the same integer 42 on the stack, but changes the first two instructions

The checker requires all [22 roots](CLAIM.md#instruction-decoding), including the exact byte and instruction lists, with no axioms

An unknown or truncated suffix fails before execution, even if an earlier instruction would throw or exhaust the gas budget

P01 through P09 use the same [checker driver](../tools/tvm/lib/consumer.ts) to check staged files after every invocation, including a failed check, cache build or core recheck

A rejection on unchanged inputs gives exit 3

A change to the staged inputs takes precedence even if the checker rejects the proof. The driver returns exit 5 and leaves the witness unwritten, as it does when a successful check leaves an incomplete cache

Keep the original request and the external digest. Replay checks every field against the request, the reviewed source trees and regenerated literals offline. A successful replay reports `proof=not-run` and `coreRecheck=not-run`

## Check reachable steps

[Check the rules](CLAIM.md#reachable-steps) for all 12 operations and a particular chain of moves with the same Node.js 24 setup and AnTT pair as [P01](#check-the-code-cell)

```bash
work=$(mktemp -d)
request=tvm-model/fixtures/cp0-arith-v1/add42.json
node tools/tvm/rules.ts check --request "$request" --antt "$ANTT_BIN" --core "$ANTT_CORE_BIN" \
    --witness "$work/moves.json" --json > "$work/report.json"
jq -r '.moves[] | [.event, .pc, .paid, .destination] | @tsv' "$work/moves.json"
pin=$(jq -er .witnessSha256 "$work/report.json")
node tools/tvm/rules.ts replay --request "$request" --witness "$work/moves.json" \
    --witness-sha256 "$pin" --json
```

| Event | Next bit | Gas paid so far | Destination |
|---|---:|---:|---|
| `execute` | 16 | 26 | `running` |
| `execute` | 32 | 52 | `running` |
| `execute` | 40 | 70 | `running` |
| `ret` | 40 | 75 | `returning` |
| `quit` | 40 | 75 | `succeeded` |

The [witness](schemas/p03-p05-witness.schema.json) includes the original bytes, budgets, initial stack, exact instruction bits, faults and bottom-first stack after each step

With fuel 4, the last move above is `ret`. The checked chain stops at `returning` and makes no claim of a successful halt. An instruction fault and its transfer share one step, followed by `exc-quit` if the transfer fits the budget

A fresh check requires all 43 [roots](CLAIM.md#a-concrete-chain) including the P01 and P02 claims, P03–P05, the chain theorem and this concrete instance. Offline replay regenerates the proposed moves, checks every field and reports `proof=not-run` and `coreRecheck=not-run`

## Prove and verify one run

Use the [matching checkers](#check-the-code-cell) from the reviewed checkout. Set `ANTT_BIN` and `ANTT_CORE_BIN` or pass `--antt FILE --core FILE`. The defaults are `antt/target/debug/antt` and `antt/target/debug/antt-core`

```bash
tvm=(node tools/tvm/cli.ts)
casefile=tvm-model/fixtures/cp0-arith-v1/add42.json
result=$(env -u TVM_SOURCES "${tvm[@]}" prove --request "$casefile" --json)
bundle=$(jq -er .bundle <<<"$result")
pin=$(jq -er .indexSha256 <<<"$result")
"${tvm[@]}" replay --bundle "$bundle" --index-sha256 "$pin" --json
"${tvm[@]}" verify --bundle "$bundle" --index-sha256 "$pin" --json
```

`prove` checks the [byte-indexed observation](CLAIM.md#byte-indexed-results) and writes an [indexed bundle](schemas/index.schema.json) under `.rattle-tvm/runs`. It includes the request, environment, profile, lock, trace, observation or stop, [proof](schemas/proof.schema.json), [report](schemas/report.schema.json) and any [raw references](schemas/references.schema.json)

For an exact corpus request the default comparison uses both locked captures. Other requests without local runners have `comparison=not-run`. Set `TVM_SOURCES` or pass `--sources DIR` to capture both references afresh. With a local Fift build, supply its independently recorded `--fift-sha256 HEX` to all three commands. The report's `replay` arguments include `<external-fift-sha256>` when that extra pin is required

If fresh capture fails, `prove` still publishes the bundle. The CLI separates the checker diagnostic in `message` from the local capture error in `referenceMessage`. The saved report records `referenceFailure=FRESH_CAPTURE_FAILED` and `comparison=incomplete`. A proof rejection returns 3 and a successful proof with this capture failure returns 5

Replaying or rechecking this bundle preserves the incomplete comparison. Any archived pair must match the locked captures in full, including the original Fift digest. You can repeat the local `--fift-sha256` argument. It applies only to a successful fresh capture

`verify` reconstructs the terms from the saved data and runs the local consumer and both kernels afresh. It never imports code from the bundle. Offline `replay` checks membership, all evidence fields and comparison results without the checkers, Lean or Fift. It always reports `proof=not-run`, `coreRecheck=not-run` and no proof roots

A checked prefix at a fuel cutoff can have `traceVerification=checked` but the terminal claim remains `inconclusive` with process status 5. A VM exception with complete evidence is a valid outcome. See the [status codes](../spec/tvm.spec.md#8-reference-execution-and-developer-interface)

## Check the regression corpus

[Replay](../tools/tvm/mixed.ts) compares the 24 fixed requests and [256 generated programs](fixtures/cp0-arith-v1/mixed.json) with their saved Lean and Fift outputs. It requires Node.js and the installed dependencies

```bash
node tools/tvm/mixed.ts replay --json
node tools/tvm/mixed.ts check --antt "$ANTT_BIN" --core "$ANTT_CORE_BIN" --json
```

The second command checks 59 [roots](CLAIM.md#concrete-programs) including the joint theorem for all 280 cases in one isolated project and rechecks them in both kernels. Each case contributes its listing, mark projection, chain of moves and complete P09 observation

Compare `generatedSha256` for the generated terms and `resultsSha256` for the candidate traces and observations across runs

The [generator](../tools/tvm/lib/generator.ts) uses seed `0xc0de0013`. It permutes all 256 signed bytes and pairs each tiny byte with 16 instruction sequences

The [manifest](schemas/mixed.schema.json) fixes the order from `m000` through `m255`, full code cells, stacks, gas and fuel. The [capture schema](schemas/mixed-captures.schema.json) requires both runner records for every input

To repeat the generated programs with [local builds](#build-the-runners), record the exact Fift binary digest separately and use a new output file

```bash
work=$(mktemp -d)
fift=$(sha256sum < "$TON_FIFT_BIN" | cut -d' ' -f1)
node tools/tvm/mixed.ts capture --sources "$TVM_SOURCES" --output "$work/runs.json" \
    --fift-sha256 "$fift" --json > "$work/report.json"
pin=$(jq -er .capturesSha256 "$work/report.json")
node tools/tvm/mixed.ts replay --captures "$work/runs.json" --captures-sha256 "$pin" \
    --fift-sha256 "$fift" --json
```

The 24 original cases still use their [pinned records](fixtures/cp0-arith-v1/captures.json). Use [corpus.ts](#compare-and-replay) to regenerate those separately

The [new captures](fixtures/cp0-arith-v1/mixed-captures.json) use the same TON revision and the local build identified by `fift.mixedBuildSha256` in the [source lock](sources.lock.json)

The capture command saves the raw runner outputs before comparing them. Exit 4 gives the first differing input, the local trace prefix and the differing final field. Neither runner exposes intermediate states in this mode

Exit 5 covers incomplete evidence, including stale digests, missing cases, cutoffs and runner failures

## Compare individual steps

Run these commands from the repository root with Node.js 24 and the dependencies from [the saved comparison](#check-the-saved-results)

```sh
(cd antt && cargo build --locked --package antt --bin antt)
node tools/tvm/cli.ts steps --antt antt/target/debug/antt --json
node tools/tvm/cli.ts steps --case Saved --antt antt/target/debug/antt --json
RATTLE_TVM_ANTT=antt/target/debug/antt node --test tools/tvm/tests/steps.test.ts
```

The first command after the build checks the [recorded VM steps](fixtures/steps-v1.json) against the intermediate interpreter and the normal forms of a freshly checked AnTT module

Use `--case V04` for the one-byte ADD with 17 and 25 on the stack, `--case Saved` or `--case Live` for [the nested calls](reference/fift/nested.fif)

The report records the checker, model and adapter digests and rejects changes during comparison

Each result includes its input, three separate traces, the AnTT normal form and the command to replay that case offline

Offsets and widths count bits from the start of the code cell, step numbers start at zero and the top of the stack is on the right

A row records the state just before its instruction, so the next row or the final state shows its effects

For example, the return at bit 224 resumes at bit 232 with `c4` restored only in `Saved`

A difference reports the instruction that produced it and the location where it became visible

The command exits with 0 for agreement, 4 for a difference, 5 for incomplete evidence and 2 for invalid arguments

To repeat the capture, use the [pinned Ninja build](#build-the-runners) with `CMAKE_EXPORT_COMPILE_COMMANDS=ON`

```sh
node tools/tvm/cli.ts steps --sources "$TVM_SOURCES" --antt antt/target/debug/antt --json
```

The [observer](reference/fift/observe.py) builds a temporary copy of the VM object and links it with the original Fift libraries

It decodes a copy of the slice before dispatch and reads the location, remaining gas, `c4` and the saved value of `c4` in `c0`

The command runs the original Fift binary too, checks its output and ordinary log against the observed run, then compares the full capture with the saved one

See [the limits of this comparison](CLAIM.md#individual-steps)

## Check a fixed branch

The [Fift program](reference/fift/branch.fif) loads eight bits, swaps the value above the remaining slice and compares it with 42

`IFJMP` takes the one-byte continuation at bit 48 on equality or continues at bit 64 on inequality

The [AnTT source model](antt/src/Branch.antt) executes seven steps and retains the stack below the slice

The translated block uses a field, a stack slot and two successors

```sh
node tools/tvm/cli.ts fragment --antt antt/target/debug/antt --json
node tools/tvm/cli.ts fragment --antt antt/target/debug/antt --boc b5ee9c7201010101000b000012d30701ff2a9171e070 --json
RATTLE_TVM_ANTT=antt/target/debug/antt node --test tools/tvm/tests/fragment.test.ts
```

The first command checks the exact BoC, the field at the comparison and the whole branch in a fresh AnTT project, then checks the [recorded VM steps](fixtures/branch-v1.json)

Add `--sources "$TVM_SOURCES"` to repeat both original and observed Fift runs with the [same build](#compare-individual-steps)

The second command leaves the comparison and transition unchecked and exits with 5

The report keeps the verified prefix up to the unsupported byte at bit 24

The last command substitutes a different operand index and then a different jump target in private copies of the translator and requires the checker to reject both at `lift`

| Input bits | Branch | Return at bit | Stack above the initial tail | Gas used |
|---|---|---:|---|---:|
| `00101010 101` | Taken | 56 | Three-bit slice and 1 | 129 |
| `00101011 101` | Fallthrough | 72 | Three-bit slice and 0 | 129 |

The 42 is a comparison constant until a separate declaration identifies the field as an operation tag

See [the exact theorem and its assumptions](CLAIM.md#cell-reads-and-a-fixed-branch)

## Follow a request

```mermaid
flowchart TD
    catalogue[Two TVM catalogues] --> inventory
    leanIndex[Lean index and test IDs] --> inventory
    inventory --> table[CP0 inventory]
    counter[Counter in Tolk] --> acton[Acton build, disassembly and test]
    acton --> sites[Three sites in Counter]
    sites --> table
    request[Request with exact BoC bytes] --> profile[Check profile and decode the whole program]
    profile --> lean[Lean adapter]
    profile --> fift[Fift mode 60]
    lean --> compare
    fift --> compare
    compare --> bundle[Request, build, lock, profile, captures and report]
    bundle --> replay[Offline comparison with a pinned index]
    replay --> table
```

[Counter](COVERAGE.md#follow-counter) uses the [Tolk driver](../tools/tolk/src/acton.ts) separately from the two arithmetic runners

With the pinned Linux build of Acton 1.2.1 on `PATH`, run

```bash
node tools/tvm/cli.ts inventory --check --counter --json
```

## Rebuild the sources

Use Linux x86-64, Bash, Git, curl, jq, tar, zstd, a C++ toolchain and the [donor build dependencies](https://github.com/Gusarich/tvm-lean/blob/e1f334f71a06eb507a5459f1376c5f35826ffc77/.github/workflows/ci.yml#L15-L18)

Start with an empty directory outside this checkout and keep it for later runs

```bash
set -euo pipefail
export TVM_SOURCES="$(mktemp -d)"
lock=tvm-model/sources.lock.json
for name in tvm-lean catalogue ton
do
    repo=$(jq -r --arg name "$name" '.repositories[$name].repository' "$lock")
    commit=$(jq -r --arg name "$name" '.repositories[$name].revision' "$lock")
    dir="$TVM_SOURCES/$name"
    git init -q "$dir"
    git -C "$dir" remote add origin "https://github.com/$repo.git"
    git -C "$dir" fetch --depth 1 origin "$commit"
    git -C "$dir" checkout --detach FETCH_HEAD
done
node tools/tvm/cli.ts inventory --check --sources "$TVM_SOURCES" --json
node tools/tvm/rebuild.ts "$TVM_SOURCES" "$TVM_SOURCES/coverage.json"
cmp tvm-model/coverage.json "$TVM_SOURCES/coverage.json"
```

The donor already carries the first catalogue, including its original blob and license

Use the [notices](NOTICE.md) and [origins](origins.json) when reusing the table or adapters

## Build the runners

```bash
git -C "$TVM_SOURCES/ton" submodule update --init --recursive --depth 1 --jobs 3
cmake -S "$TVM_SOURCES/ton" -B "$TVM_SOURCES/build" -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DTON_ARCH=x86-64
cmake --build "$TVM_SOURCES/build" --target fift -j4

archive="$TVM_SOURCES/lean-4.24.0-linux.tar.zst"
curl -fL https://github.com/leanprover/lean4/releases/download/v4.24.0/lean-4.24.0-linux.tar.zst -o "$archive"
printf '%s  %s\n' "$(jq -r .lean.archiveSha256 "$lock")" "$archive" | sha256sum --check
tar --zstd -xf "$archive" -C "$TVM_SOURCES"
export PATH="$TVM_SOURCES/lean-4.24.0-linux/bin:$PATH"
export TON_FIFT_BIN="$TVM_SOURCES/build/crypto/fift"
export TON_FIFT_LIB="$TVM_SOURCES/ton/crypto/fift/lib"
(
    cd "$TVM_SOURCES/tvm-lean"
    lake build TvmLeanModel TvmLeanSemantics TvmLeanValidation
    lake build tvm-lean-tests
    lake exe tvm-lean-tests -- --filter ADD --unit-only
    lake exe tvm-lean-tests -- --filter ADD --oracle-only
)
```

By default the next commands require the exact Fift binary recorded for the saved runs

A different local toolchain can produce different bytes from the same TON revision

For a reviewed local build, pass `--fift-sha256 HEX` to `compare`, `replay` and `corpus.ts` using that build's digest from `sha256sum "$TON_FIFT_BIN"`

Keep the digest with the run and leave the checked-in source lock unchanged

## Qualify the arithmetic profile

Use Linux x86-64, GNU time at `/usr/bin/time`, util-linux `/usr/bin/flock`, Node.js 24, Git, the matching AnTT pair and the [runner dependencies](#rebuild-the-sources). The [build script](../tools/tvm/reference-build.sh) automates source retrieval and both builds in a dedicated directory. It also runs the donor's ADD unit and oracle tests

```bash
export TVM_SOURCES="$(mktemp -d)"
bash tools/tvm/reference-build.sh
fift=$(sha256sum < "$TVM_SOURCES/build/crypto/fift" | cut -d' ' -f1)
tvm=(node tools/tvm/cli.ts)
git fetch origin main
"${tvm[@]}" accept --profile cp0-arith-v1 --check-only --fift-sha256 "$fift" --json
```

Run `--check-only` on a clean branch to exercise the qualification before merge. It reports `acceptance=pending` and writes no receipt. For issuance the clean revision must also be on the history of the checkout's `origin/main`

```bash
result=$("${tvm[@]}" accept --profile cp0-arith-v1 --fift-sha256 "$fift" --json)
receipt=$(jq -er .receipt <<<"$result")
receipt_sha=$(jq -er .receiptSha256 <<<"$result")
env -u TVM_SOURCES "${tvm[@]}" verify-receipt --receipt "$receipt" \
    --receipt-sha256 "$receipt_sha" --json
```

Only one `accept` or `accept --check-only` can run per checkout. A concurrent attempt returns status 5 with `QUALIFICATION_BUSY` and leaves the active run alone. After an interruption, repeat the command. The new owner clears only recognised staging files and refuses unexpected files or links

The [issuer](../tools/tvm/lib/acceptance.ts) invalidates the previous receipt in the profile's own slot before starting. It rebuilds the 919-entry ledger, checks all 282 executable encodings across 280 programs against fresh Lean and Fift, checks P01–P09 with both kernels, exercises [22 controls](../tools/tvm/lib/controls.ts) and replays the captures offline. A successful issuance atomically publishes four files under `.rattle-tvm/acceptance/cp0-arith-v1/`

| File | Contents |
|---|---|
| [receipt.json](schemas/acceptance.schema.json) | Merged revision, tree and tool identities, obligations, counts, limits, command lines, wall time and peak resident size |
| [proof.json](schemas/qualification.schema.json) | Joint roots, generated terms digest and the request, trace and observation identities for each case |
| [references.json](schemas/references.schema.json) | Raw Lean and Fift outputs in manifest order, with tool and input identities |
| [controls.json](schemas/controls.schema.json) | Each deliberate change, its input digest, expected refusal stage, status and reason |

Keep the SHA-256 of `receipt.json` outside that directory. The [main workflow](../.github/workflows/checks.yml) publishes the pin in its summary and archives the four files and a separate matching checker pair. Use trusted executable paths and compare their hashes with the trusted receipt before running them

`verify-receipt` needs the reviewed local sources, matching checkers, installed Node.js dependencies and Git history. It verifies the external pin, revision and complete input closure, compares the saved reference data offline and reruns the proofs and all refusals. It reads the Fift identity from the pinned receipt. An optional `--fift-sha256 HEX` further constrains that identity

A later unrelated descendant may verify the same receipt. Changes to the covered sources, assumptions, checker, fixtures or library mounts require requalification. The receipt is limited to `cp0-arith-v1`. The getter and message profiles and the [K gate](../spec/tvm.spec.md#10-formal-model-acceptance) remain separate

## Compare and replay

```bash
tvm=(node tools/tvm/cli.ts)
casefile=tvm-model/fixtures/cp0-arith-v1/add42.json
result=$("${tvm[@]}" compare --request "$casefile" --references lean,fift --json)
bundle=$(jq -r .bundle <<<"$result")
pin=$(jq -r .indexSha256 <<<"$result")
jq '{comparison, proof, lean, fift}' <<<"$result"
"${tvm[@]}" replay --bundle "$bundle" --index-sha256 "$pin" --json
node tools/tvm/corpus.ts --sources "$TVM_SOURCES" --output "$TVM_SOURCES/captures.json"
```

V01 runs `80148016a0` from the same serialized code cell in both runners

Both return 42 on the stack, exit 0 and use 75 gas

The last command writes a new file and checks every program against its expected result

Fift includes timestamps in its raw diagnostic output, so compare the parsed observations across runs

Keep the index digest separately from `.rattle-tvm/runs/`

[Replay](../tools/tvm/lib/bundle.ts) checks the six regular files, their sizes and hashes, the profile, source lock, adapter, driver and tool pins, then computes the report again from the captured outputs

It runs no code from the bundle

If a reference fails to start, the capture keeps the process error and records empty output streams

Replay reports the same failure with exit `5`

| Exit | Meaning |
|---|---|
| 0 | All requested comparisons agree, including expected exceptional VM exits |
| 2 | Invalid input, unsupported profile or command usage |
| 4 | Comparable observations disagree |
| 5 | Incomplete evidence, cutoff, tool failure or stale input |

See [what this establishes](CLAIM.md) before relying on a saved result
