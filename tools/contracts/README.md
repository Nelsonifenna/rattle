# Check Rust contract evidence

[WC/1](../../spec/wasm-contracts.spec.md) is in development. See the [36 acceptance gates](acceptance/matrix.json) before relying on a result

## Replay the example

Run from `tools/contracts`. Keep both binaries together. The example uses a synthetic six-step trace and an independent Rust reference. It makes no claim about a deployed contract

```sh
cargo build --locked
export PATH="$PWD/target/debug:$PATH"
rattle-contract init --target near-wasm-v1 --template reservation --out reserve
rattle-contract generate --project reserve --check
rattle-contract lock --project reserve --update
rattle-contract compare --project reserve --evidence templates/common/observations.json \
  --bundle saved-run > result.json
rattle-contract replay --bundle saved-run --index-sha256 "$(jq -r .indexSha256 result.json)"
```

Keep the digest outside the bundle. Replay verifies the files and recomputes each step with the installed oracle. It never runs code from the bundle

The driver reads the serialized report with the replay decoder before writing the bundle. A report over 16 MiB returns `BYTE_LIMIT`. A mismatch nested too deeply returns `INVALID_INPUT`. Both exit 5 and leave no bundle

Use `acki-avm-v2` for the other starter. Both start with open obligations. A fresh `check` exits 3. A matching comparison leaves these obligations open

Use `attach` with the same selection as `inspect` and a fresh `--out` outside the source tree. The sidecar records the source inventory and a copy of the selected bytes. It excludes Git metadata and Cargo target directories. Run `generate` and review the diff before `lock --update`

## Review a change

Edit `verification/interface.json` with the wrapper. Keep the origin of each declaration explicit. A raw attachment starts with no declared methods. Exports remain separate

`generate --check` returns 2 on drift without writing. Review `changes` for added, removed and changed methods, callers, codecs, state, effects, gas, dependencies, tests and proof coverage. The driver reads the AVM manifest, Cargo inputs and wrapper hashes without running build scripts. A changed Rust file still needs review

`generate` writes only `verification/generated.json`. Then `lock --update` shows the file and tool changes and invalidates earlier evidence. Neither command approves the semantics. Execution requires the recorded worker programs. Offline replay checks the saved tool inventory without running those programs

## Inspect a contract offline

Run from `tools/contracts` with Rust and Cargo. The example uses WABT to assemble a fixture whose start function would trap if called

```sh
cargo build --locked
wat2wasm tests/fixtures/near.wat -o target/near.wasm
target/debug/rattle-contract inspect --target near-wasm-v1 --wasm target/near.wasm
```

Expect two imports, five exports, `reserve` as a candidate method and `sha3_host_fns` as a required host feature. Inspect the same bytes with `--target acki-avm-v2` to see the incompatible imports and missing exports

## Select a workspace output

```sh
target/debug/rattle-contract inspect --target near-wasm-v1 \
  --source ../workspace --package vault --features none --methods reserve,cancel \
  --wasm target/near/vault.wasm
```

Use a root package or literal workspace members. Supply the package name, comma-separated features or `none`, method exports and exact workspace-relative output. The driver reads manifests and records the selection without invoking Cargo. It cannot establish which flags or sources produced the bytes

## Read a saved account

Supply the decoded bytes of the `boc` field and the expected 32-byte account ID as lowercase hex

```sh
target/debug/rattle-contract inspect --target acki-avm-v2 \
  --readback account.boc --account-id "$ACCOUNT_ID"
```

The AVM reader checks field lengths, option tags, account ID, ascending ECC IDs, code state and the BLAKE3 data digest. A native BoC routes to `acki-tvm` for separate inspection. Only its envelope is checked, including the space for an optional checksum. Cell contents, checksum validity and account identity require a TVM codec

## Read the evidence

Read the [JSON report](schemas/inspect.json) on stdout and the summary on stderr. Invalid CLI syntax prints usage on stderr

| Exit | Meaning |
|---|---|
| 0 | Requested operation finished |
| 1 | Unexpected build or test failure |
| 2 | Invalid selection or a profile conflict, with inventory when available |
| 3 | Missing or rejected proof |
| 4 | Comparable contradiction |
| 5 | Incomplete input, malformed bytes, digest mismatch or an exceeded limit |

`compare` and `replay` require exactly the [declared fields](src/project.rs) at each step. An undeclared field stays in `actual.json` with its JSON Pointer in the diagnostics. A gap through the disputed step returns 5

A complete contradiction returns 4 even when a `fork`, `deployed` or `historical` claim lacks an anchor. A matching trace without the anchor returns 5. A missing required proof takes precedence in `check` and returns 3

Static inspection never instantiates the guest, executes build hooks or contacts a node. Use an immutable input tree. Limits include 16 MiB per binary, 512 sections, 4096 interface entries, 64 memories, 128 values per signature, 64 workspace members and 4096 account balances

- NEAR checks the [98 env signatures](src/adapters/near.tsv) from the [pinned nearcore interface](https://github.com/near/nearcore/blob/b93ea8499e8956462f72a60fa9ecdb68b2ef042a/runtime/near-vm-runner/src/imports.rs) under its [MIT license](src/adapters/near.LICENSE). The columns give the host name, Wasm signature and required feature. Keep gated imports conditional. An exported `() -> ()` function outside the `__` namespace is only a method candidate
- AVM checks [SDK exports](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/lib.rs) and [the optional precompile signature](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/crates/avm-contract-sdk/src/crypto.rs). Raw Wasm alone leaves the descriptor, ACAB, execution mode and runtime profile unverified
- Both profiles record hashes of the original bytes. Runtime admission, network identity, source correspondence and model proofs remain open. No result establishes implementation equivalence

## Validate saved records

The [WC/1 schema](schemas/wc.json) covers the project, lock, oracle protocol, complete observations, index and comparison report. Use [the inventory schema](schemas/inspect.json) for static inspection. The driver also checks canonical integers, confined paths, byte limits, order and hashes

With Python `jsonschema` installed, run `python3 -B acceptance/schema.py target/debug near-check/bundle avm-check/bundle` after the host checks. The check compares the inventory before and after each AVM companion error

## Reproduce the checks

```sh
cargo test --locked
python3 acceptance/schedules.py
python3 acceptance/audit.py
cargo clippy --locked --all-targets -- -D warnings
```

[Integration tests](tests/inspect.rs) cover C02, C03, the static part of C11 and A01. The [21 readback cases](tests/fixtures/avm/account-readback-vectors.json) come from the [pinned AVM SDK](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/examples/wallet/account-readback-vectors.json) under its [MIT license](tests/fixtures/avm/LICENSE.md)

## Check the model

Use the prebuilt Rattle 1.0.0-alpha.2 and its matching sources with Bazel 9.3.1

```sh
cd model
ln -s "$HOME/.local/share/rattle/1.0.0-alpha.2/source" .rattle
bazel build //:program
bazel-bin/program 1 2 3 4 5 6
cd ..
python3 acceptance/schedules.py --rattle
```

The columns are command, decision, free credit, P balance, Q balance, A phase, B phase and send. Decision 2 leaves the handler uncommitted. Decision 3 leaves a terminal ticket unchanged

[AnTT](model/specs/Lib.antt) proves that a valid send creates one request, success credits the bound slot and a refusal restores the reserve once. The history proof uses the balances returned by the [Rattle transition](model/src/main.rt). It preserves the sum by induction. The command codec, slot mapping, host authentication and SDK wrappers remain trusted

## Prove the reference model

Set `WC_BAZEL_PATH` to the absolute path of the Linux x86_64 Bazel 9.3.1 binary. Build the trusted model once as above to populate the local cache. For a separate copy use a clean directory and let Bazel create its own workspace link. The checker refuses downloads, drift in its source graph and changes to the model after review

```sh
export WC_MODEL_HOME="$PWD/model"
rattle-contract init --target near-wasm-v1 --reference --out example
rattle-contract lock --project example --update
rattle-contract prove --project example
```

The checker builds only the trusted model. It compares project proof inputs as data and reads each declaration, its kernel digest and dependencies from the checked AnTT module. A checked run repeats all 15 causal orders with two independent models and exercises eight negative controls. A failed handler leaves the admitted ticket pending. A stale resolution fails admission. The host trace covers its own order

## Build and run the hosts

On Linux x86_64 install Bubblewrap, Rust 1.99.1 and its `wasm32-unknown-unknown` target. Cache the Cargo dependencies before disconnecting. For AVM set `SDK_SOURCE` to the extracted Linux x86_64 SDK 0.7.7

```sh
rattle-contract build --project example --out near-build
adapters/near/run.sh near-build near-evidence
rattle-contract init --target acki-avm-v2 --reference --out vault
rattle-contract lock --project vault --update
rattle-contract build --project vault --out avm-build
adapters/acki/run.sh avm-build avm-evidence
```

Each guest builds twice in fresh network namespaces. Compare the original bytes with `build.json`. The two builds establish local repeatability under that recipe. A different toolchain, path or recipe can change the bytes

For AVM, both `inspect` and `attach` accept `--acab` and `--descriptor` together. Add `--build-report avm-build/build.json` to match all three files to exactly one actor by size and SHA-256 in both builds. A supplied report does not prove deployment or source identity

For an attached binary, `build --project review --rebuilt other.wasm` reports the first changed byte. This mode never runs project hooks

- [NEAR](adapters/near/) checks both guests built with near-sdk 5.33.0. Set `NEAR_SANDBOX_BIN_PATH` to the Linux x86_64 sandbox 2.13.0 binary, protocol 86. The test saves the deployed Wasm, receipt outcomes and raw storage reads. Use a fresh directory
- [AVM](adapters/acki/run.sh) deploys the vault and two peers, rejects the wrong key and external value before admission, then charges a duplicate request after admission
- [SDK smoke test](acceptance/avm-stand.sh) checks the SDK manifest, builds the official contract A example, deploys to an isolated local stand and replays its journal. Set `SDK_SOURCE` to the extracted Linux x86_64 SDK 0.7.7. Run `acceptance/avm-stand.sh /tmp/avm-evidence` with Rust 1.99.1, the Wasm target and jq installed

The local sandbox and stand do not establish network identity, historical execution or delivery guarantees

## Check a fresh local project

Use the trusted model, tool paths and cached inputs above. Prepare the NEAR collector once in the reviewed checkout. Keep its absolute path and digest outside the contract tree

The collector uses `near-workspaces` 0.24.2 with automatic installation disabled. Calls that used the library maximum now request [300 Tgas](adapters/near/tests/support/mod.rs). After an upgrade, rebuild the collector and start a fresh project to record its digest. Keep the original driver and oracle for older bundles

```sh
export WC_NEAR_RUNNER=$(cargo test --manifest-path adapters/near/Cargo.toml \
  --locked --offline --test sandbox --no-run --message-format json | \
  jq -er 'select(.target.name=="sandbox" and .executable!=null) | .executable')
export WC_NEAR_RUNNER_SHA256=$(sha256sum "$WC_NEAR_RUNNER" | cut -d' ' -f1)
```

Read [the local scope](src/project.rs) before using `--approve-scope`. The two tickets start with ten application credits. The operator trusts the local host, its meter, account authentication and the SDK codecs. The scope covers the six ordered host steps and 15 causal model orders. It excludes liveness, deployed identity and Rust equivalence

```sh
rattle-contract init --target near-wasm-v1 --reference --approve-scope --out local
rattle-contract lock --project local --update
rattle-contract check --project local --bundle run > check.json
index=$(jq -er .indexSha256 check.json)
rattle-contract replay --bundle run --index-sha256 "$index"
rattle-contract reexecute --project local --bundle run --index-sha256 "$index" --out again
```

Only `check` can report a scoped pass. It runs the host in an isolated network namespace. A supplied recording leaves strict execution open. Replay does no build or network I/O. Reexecution rebuilds both guests, starts a new host and maps the new identities to the original roles and causal positions. Both fee journals remain available

Run the complete acceptance check for each profile. Each invocation creates a new project, runs both executions and rejects seven reindexed substitutions

```sh
acceptance/reference.sh near-wasm-v1 near-check
acceptance/reference.sh acki-avm-v2 avm-check
```

## Replay interleaved NEAR requests

```sh
python3 acceptance/interleaved.py near-evidence
rattle-contract audit near-trace --evidence near-evidence
rattle-contract compare --project example --evidence near-evidence --bundle near-run > near.json
rattle-contract replay --bundle near-run --index-sha256 "$(jq -er .indexSha256 near.json)"
```

Two peers hold their replies. Q completes B first. The malformed response from P leaves A pending. P confirms its refusal twice. Only the first confirmation restores four credits

The NEAR starter stores each settled ID with its peer. Only that peer can repeat a confirmation. The state view lists `consumed` and `consumed_peers` in the same order. Start a fresh sandbox or migrate the old Borsh state before upgrading. Keep the original driver for earlier recordings

The driver checks seven Borsh snapshots against the views, follows the yield tokens and checks the requests, callbacks, recoveries and refunds. The archive retains all six transaction responses. A supplied recording alone cannot establish host provenance

## Replay interleaved AVM requests

```sh
python3 acceptance/avm_trace.py avm-evidence
rattle-contract audit avm-trace --evidence avm-evidence
rattle-contract compare --project vault --evidence avm-evidence --bundle avm-run > avm.json
rattle-contract replay --bundle avm-run --index-sha256 "$(jq -er .indexSha256 avm.json)"
```

P defers A. Q confirms B. The vault rejects a stale notification from P and accepts its versioned refusal once. A second notification leaves all credits untouched

The audit binds both Wasm triples to the local registry, checks all 19 receipts and follows 13 guest calls after setup. The vault emits two requests. Each callback preimage confirms the earlier write before the queue drained. The stand replays its journal before discarding private state. These checks cover one recorded order

## Exercise NEAR callbacks

Run `adapters/near/fixtures.sh near-fixtures` with the pinned sandbox and cached Cargo dependencies. The [sandbox tests](adapters/near/tests/fixtures.rs) retain receipt outcomes and state alongside each guest

- Round-trip JSON and Borsh through the SDK wrappers. Read the custom state key and the lazy value after the write commits
- Resume one yield. Let another time out. Check both tokens and reject a second completion
- Transfer 10, spend 7 before resolution and report 8 unused. The SDK refunds 3 to a registered sender or burns 3 after unregistration. Check supply, events and used amounts separately

The token and receiver share one fixture account. Only the pinned SDK resolver is under test. The fixture controls the spend and registration timing

## Check AVM upgrades

Run `acceptance/avm-upgrade.sh upgrade-evidence` with the same SDK. The stand builds both versions of contract A. A publish and a default change leave the running account on v1. The explicit upgrade writes the migration marker, retains the owner key and keeps one forward without a successful callback. The v2 probe checks the new code. Replay checks both roots and cumulative fees

The application counters record an unanswered request. The stand queue is empty. This test cannot establish callback delivery after upgrade

## Bind code to a read

Build both binaries first. Use an HTTPS origin without a path, query or credentials. The NEAR reader selects one block, resolves code on the receiver, checks any global reference and scans one prefix. Supply a base64 key prefix with `--prefix-base64` to limit the read

```sh
rattle-contract capture --target near-wasm-v1 --network "$CHAIN_ID" \
  --account "$ACCOUNT" --block final --endpoint "$RPC_ORIGIN" --out snapshot > capture.json
rattle-contract bind --project review --snapshot snapshot \
  --index-sha256 "$(jq -r .indexSha256 capture.json)"
```

For AVM use `--target acki-avm-v2 --network "$NETWORK" --genesis "$DISCRIMINATOR" --account "$DAPP:$ACCOUNT_ID"` and omit `--block`. This reader returns a latest-only account. A code hash leaves the ACAB, descriptor and history open

`bind` runs offline against a locked project. It checks every request, response and saved byte again. Use `--wasm` to select an independent module for a starter. A provider observation cannot authenticate inclusion or finality. Keep captures private and retain the index digest separately

Run `python3 acceptance/bind.py near-fixtures` after the sandbox stops. It checks the code selected at each revision call and rejects changed pages, code and verdicts after reindexing

## Check indexed AVM events

Choose a Block Manager v2 origin that serves `/v2/account` and `/graphql`. Only `capture` contacts it. Run from `tools/contracts` with a locked AVM project and a fresh output directory

```sh
run=$(mktemp -d)
rattle-contract capture --project review --network "$NETWORK" \
  --endpoint "$BLOCK_MANAGER" --genesis "$DISCRIMINATOR" --account "$DAPP:$ACCOUNT_ID" \
  --events --event-blocks --event-from "$FROM" --event-to "$TO" \
  --out "$run/snapshot" > "$run/capture.json"
index=$(jq -er .indexSha256 "$run/capture.json")
rattle-contract audit avm-events --evidence "$run/snapshot" --index-sha256 "$index"
```

The project selects the reader. `bind` checks the saved lock digest before comparing code. For a standalone read replace `--project review` with `--target acki-avm-v2`. You supply the network and discriminator

Both times are inclusive Unix seconds. Omit both to follow all indexed pages. The window filters events only. Account state is still latest. The reader filters by both IDs and saves each distinct block once. The limit is 64 requests and 40 MiB. An account reader 404 with `account_not_found` leaves a replayable snapshot and exits 5

The audit reconstructs the read offline. Initial selection belongs to the deploy event. Later selection requires upgrade evidence. An empty index cannot rule out delivery. Use `--include-block BLOCK_ID` with `--events --event-blocks` to capture a known queue entry outside the index. Repeat for more blocks

### Replay AVM history offline

Build the optional reader once on Linux x86_64. Set `SDK_SOURCE` to the extracted [AVM SDK 0.7.7](https://github.com/gosh-sh/avm-sdk/releases/tag/avm-dev-7df503c0d9af-sdk-da280e8cb8c6). Install Rust 1.98.0, Cap’n Proto, Python 3, jq and Bubblewrap. Only the dependency fetch needs network access

```sh
cargo +1.98.0 fetch --locked --manifest-path "$SDK_SOURCE/host/Cargo.toml"
worker=$(mktemp -d)
export WC_AVM_HISTORY_RUNNER="$worker/reader"
adapters/acki/build-history.sh "$WC_AVM_HISTORY_RUNNER" > "$worker/reader.sha256"
WC_AVM_HISTORY_RUNNER_SHA256=$(cut -d' ' -f1 "$worker/reader.sha256")
export WC_AVM_HISTORY_RUNNER_SHA256
```

Keep the executable and its digest outside the evidence directory. Use the same build for review and replay

```sh
rattle-contract history --project review --snapshot "$run/snapshot" \
  --index-sha256 "$index" --out "$run/history" > "$run/result.json"
rattle-contract audit avm-history --evidence "$run/history" \
  --index-sha256 "$(jq -er .indexSha256 "$run/result.json")"
jq '.findings.links.calls[] | {messageId, delivery, callback}' "$run/result.json"
```

Add `--peer PATH INDEX_SHA256` for each participant. Use the same network, discriminator and lock. The limit is 16 captures including bases and 48 MiB of inputs. Use `--target acki-avm-v2` to read without a local project. Only `--project` checks the current lock

The default minter list is empty. For a network with minters pass `--system-minters FILE`. Sort by address, selected code and numeric currency ID. Each line holds `DAPP:ACCOUNT SELECTED_CODE CURRENCY_ID` with lowercase hex IDs and a decimal currency ID

Keep the outer index digest separately. The audit checks each nested capture, reconstructs the reads and runs the pinned reader without network access. It recomputes both the SDK output in `history.json` and the [report](schemas/avm-history.json) in `report.json`

### Inspect AVM messages

Follow a message in public blocks with the [pinned reader](#replay-avm-history-offline), then replay the report offline

```sh
minters="$SDK_SOURCE/host/verification-tests/fixtures/shellnet/system-minters.txt"
rattle-contract inspect avm --endpoint https://shellnet.ackinacki.org \
  --system-minters "$minters" --from 1798445344 --to 1798445368 \
  --message "$(jq -r '.calls[0].originId' acceptance/shellnet-boundaries.json)" \
  --out "$run/inspection" > "$run/inspection.json"
jq '.graph.calls[] | {messageId, delivery, status: .callback.remoteStatus}' "$run/inspection.json"
rattle-contract audit avm-history --evidence "$run/inspection" \
  --index-sha256 "$(jq -er .indexSha256 "$run/inspection.json")"
```

Choose one selector and use 64 lowercase hex digits per ID

| Selector | Follow |
|---|---|
| `--message ID` | An external input, request or callback in either direction |
| `--account DAPP:ACCOUNT` | Messages sent or received by the account |
| `--dapp DAPP` | Messages involving the DApp, including calls to other DApps |
| `--dapp DAPP --find-splits` | Keep the graph and restrict routing candidates to this DApp |

For other endpoints, add `--network NAME --genesis ID` or pass `--config FILE` with a JSON object containing `endpoint`, `network` and `genesis`

For offline selection, use `--snapshot DIR --index-sha256 HASH` and repeat `--peer DIR HASH` for older windows from the same provider, each window must share a block with the preceding window and reach further back

Use Unix seconds, including `--from` and excluding `--to`

The reader starts with up to 256 blocks before `--to`, which defaults to the current second, and keeps shorter windows when the provider runs out of history

With `--from` the reader overlaps windows until it reaches an earlier block, runs out of history, stops making progress or reaches 16 windows or 48 MiB of inputs

Keep the index digest separately for [offline audit](#replay-avm-history-offline), without `--out` the driver discards the temporary bundle

| [Report](schemas/avm-history.json) | What to check |
|---|---|
| `graph.edges` | Each callback matches its request, execution positions apply within a block and `isolated-input` marks an inferred link |
| `economics.calls` | Count each transfer once, even when both ends of a queue appear |
| `economics.balances` | Check the sender at production and the receiver at delivery, SHELL totals cover the whole account block |
| `economics.reconciliation` | With `--reconcile`, check each currency against both account images and follow each amount to a record or message |
| `economics.unresolved` | Check missing images and unexplained changes, the fee and its payer remain unknown |
| `routing.configuration` | Compare SDK and block hashes, a difference leaves the changed parameter unknown |
| `routing.candidates` | Inspect same-DApp wire inputs delivered across different provider thread labels, the labels alone cannot establish a split or settlement |

When several inputs share an execution position, the report marks each selected input and child with `AMBIGUOUS_ORIGIN` and leaves the parent unset

Exit 5 preserves a partial report for a missing selection, incomplete window, ambiguous origin or missing delivery

Exit 0 means the selected graph has no reported gaps, the ledger can still have unresolved entries and the candidate list can be empty

Run the [read-only check](acceptance/inspect_avm.sh) against eight published calls and replay saved pages on localhost with a missing callback, a short first window and an earlier history cutoff

```sh
bash acceptance/inspect_avm.sh rattle-contract "$minters" "$run/trial"
```

### Reconcile AVM balances

Add `--reconcile` to any [inspection](#inspect-avm-messages) or reuse its saved blocks

```sh
sender=$(jq -er .actors.sender.address acceptance/shellnet-boundaries.json)
rattle-contract inspect avm --snapshot "$run/inspection/captures/000" \
  --index-sha256 "$(jq -er '.captures[0]' "$run/inspection/request.json")" \
  --system-minters "$minters" --from 1798445344 --account "$sender" --reconcile
```

For each selected account and block, the report includes SHELL and every currency in either balance image, economics records or transfers, including calls outside the graph

`residual = before + credit + incoming − after − debit − outgoing`

Count outgoing value at production and incoming value at delivery, including callback transfers. The reserve is a budget and burn is already recorded alongside the debit

A failure callback can return value without crediting the receiver. `UNRESOLVED_INCOMING_VALUE` keeps the incoming amount visible, leaves the receiver’s residual null and excludes that currency row from both counts. Four of the 20 rows in the eight-call trial have this gap

When a reason 11 credit and incoming value share an account, block and currency, the records do not show how much they overlap. With both images available, `POSSIBLE_CREDIT_OVERLAP` gives the residual range from maximum overlap to none. The row stays out of both match and difference counts, with a null residual and exit 5

A missing currency in a known image counts as zero with `beforePresent` or `afterPresent` set to false. A missing image leaves the amount, presence and residual null

Exit 5 keeps the report for any gap, including `UNEXPLAINED_BALANCE` for each nonzero residual and `ACCOUNT_IMAGE_UNAVAILABLE` once per incomplete account block. Without `--reconcile`, a contradiction in checked SHELL totals still exits 4

A zero residual establishes arithmetic agreement only. Fee attribution, settlement and the active partition remain open

### Replay AVM routes

Choose a Block Manager and an exclusive upper bound in Unix seconds. Read 1–256 blocks across all threads. No account lookup or transaction is needed

```sh
run=$(mktemp -d)
rattle-contract capture --project review --network "$NETWORK" \
  --endpoint "$BLOCK_MANAGER" --genesis "$DISCRIMINATOR" \
  --block-count 50 --before "$BEFORE" --out "$run/blocks" > "$run/capture.json"
rattle-contract history --project review --routes --snapshot "$run/blocks" \
  --index-sha256 "$(jq -er .indexSha256 "$run/capture.json")" \
  --out "$run/history" > "$run/result.json"
index=$(jq -er .indexSha256 "$run/result.json")
jq '.findings.routes | {counts, reserveShells, providerThreads}' "$run/result.json"
```

Use the [pinned reader](#replay-avm-history-offline) and the network’s minter list. For Shellnet one example uses `BLOCK_MANAGER=https://shellnet.ackinacki.org`, `BEFORE=1797787728` and `--system-minters "$SDK_SOURCE/host/verification-tests/fixtures/shellnet/system-minters.txt"`. The provider may prune old blocks

Add windows with `--peer`. Overlaps count once. For an account’s calls, use `history --routes` on [event snapshots](#check-indexed-avm-events). To keep the window and check its events, [add an event source](#link-events-to-a-block-window). Supply [earlier account images](#recover-balances-from-an-earlier-read) with `--base`

Each case keeps the exact bytes of an ordinary internal call between distinct accounts of one DApp. A same-block delivery or a unique send and receipt must agree on the bytes. Unpaired calls stay in the report. An empty case set exits 5

Run the [open stand](adapters/acki/stand/README.md#replay-captured-calls) twice and check the journal against the saved blocks

```sh
export WC_DRIVER="$(command -v rattle-contract)"
acceptance/avm-open.sh "$run/stand" --routes "$run/history" "$index"
rattle-contract audit avm-history --evidence "$run/history" \
  --index-sha256 "$index" --route-journal "$run/stand/routes.json"
```

The stand changes the local routing rules and computes each FUEL budget under `MessageIsolated`. It runs no guest. Provider thread labels cannot prove the active partition. `--require-settlement` still exits 5. Keep the captures and journals private

### Link events to a block window

Two payments can have the same sender, recipient and amount. Follow the request ID. Set `run` to the [block window](#replay-avm-routes) directory and `events` to a separate [event capture](#check-indexed-avm-events) directory. Include both accounts’ earlier images and every event block in the window

```sh
rattle-contract history --project review --routes --snapshot "$run/blocks" \
  --index-sha256 "$(jq -er .indexSha256 "$run/capture.json")" \
  --event-source "$events/snapshot" "$(jq -er .indexSha256 "$events/capture.json")" \
  --require-event-link "$REQUEST_ID" --out "$run/linked" > "$run/linked.json"
rattle-contract audit avm-history --evidence "$run/linked" \
  --index-sha256 "$(jq -er .indexSha256 "$run/linked.json")"
```

Repeat `--event-source` for each account and `--require-event-link` for each request. Use the same minter list as for the window. The network, discriminator, project lock and shared block fields must match. Event sources add no blocks. The SDK checks each event against the AVM part. Account reads stay latest-only

In `findings.eventLinks.calls`, `producer`, `receiver` and `callback` index `eventLinks.inputs`. Each `checkedEvents` entry indexes `checked` in `history.json`. A batch can run several inputs together. A producer needs one input with a matching local execution ordinal and account. Several outputs can share that input. A bundle slot alone leaves the producer unknown

One observed role satisfies a link. `coverage.events` counts all checked events. `eventLinks.counts.linkedEvents` counts those linked to calls once each

In a block window an empty page needs no `--include-block`. Events from other accounts still count. With no links or a missing required link, the driver saves the report and exits 5. A callback mismatch still exits 4

Use [callback checks](#follow-a-call) to require a reply. `senderBalance` and `receiverBalance` index `findings.ledger.balances` for the whole block. Check `netChecked`. A null index means no matching observation. Settlement stays unknown

### Follow a call

Use `--require-callback MESSAGE_ID` with the original request ID to require both deliveries. Repeat for more calls. This includes internal deploys with a callback handler. They carry `deploy: true` and stay out of the ordinary call ledger

The reader checks the cause, handler and both addresses. The request can start outside the capture. The block that consumed it must show the reply being sent. For two local messages the execution ordinals must also match. `remoteStatus` belongs to the callee. The callback handler can still fail

For a cross-block delivery, the sending block must precede the receiving block. The reader checks all unambiguous pairs in the supplied queues. If they form a cycle, `BLOCK_ORDER_CYCLE` lists both positions for each affected participant message. A requested reply on that cycle exits 5. You can still check independent calls. Chain order and finality remain unverified

For an expected reply use `--expect-callback MESSAGE_ID STATUS BODY_SHA256` instead. Supply the decimal status and lowercase SHA-256 of the raw callback body from your application case. An empty body has the digest of zero bytes. The driver checks delivery, then status and body in the order you supply the requests. Use each request ID once

Exit 0 covers the indexed events and requested checks. Check `findings.links.gaps` for other missing or ambiguous messages. Missing event links or requested callbacks leave the evidence and exit 5. An external message delivered to a participant counts for `--include-block` even if it produced no output

A different status or body exits 4 even if other evidence is missing. `firstMismatch` gives the JSON Pointer and queue positions. `matchedCallbackPrefix` counts consecutive matching expectations from the start. Replay checks both fields

To test a capture with known replies, set `WC_DRIVER` to the installed driver and run [the offline checks](acceptance/avm_history.py) with Python 3 and `jsonschema`. The test changes the last expected status and body digest separately, then checks the first difference after replay. For a known cross-block call, add `--require-paired-call` to compare both queue positions, decoded fields and body digests

```sh
python3 -B acceptance/avm_history.py --project review --snapshot "$run/snapshot" \
  --index-sha256 "$index" --peer "$peer/snapshot" "$(jq -er .indexSha256 "$peer/capture.json")" \
  --require-paired-call "$REQUEST_ID" \
  --expect-callback "$REQUEST_ID" "$STATUS" "$BODY_SHA256" --out "$run/checks"
```

`blockAssertions[].queueInternal` lists each block’s internal messages. Read `position` by queue

| Queue | Position |
|---|---|
| `consumed` | Sequence number in the destination account queue |
| `same-block` | Producer execution, output and consumer execution in this block |
| `produced` | Source thread, source block, destination slot and index in the bundle |

A destination slot alone cannot identify the receiving thread or prove delivery. The provider reports the block thread

The Merkle root binds leaf 9 of 16 to the supplied block ID. Compare each block’s `configHash` with `sdkConfigHash` derived from the SDK profile and chosen minters. If `matchesSdkConfig` is false, the parser still checks the wire data under the hash from the block. The provider supplies the order. Network configuration, anchor, attestation and finality stay open

`findings.ledger` compares same-DApp reserves with receiver credits and checks SHELL balance changes against block totals. Missing images have `null` balances. A block total cannot tell you which message paid a fee. A routing view ID alone cannot locate a partition. Use `--require-settlement` to retain the gaps and exit 5. The supplied blocks lack a trusted partition map, per-call meter, terminal outcome and finality

### Recover balances from an earlier read

Before the next update, capture the account with `--events`. Choose a window that includes its `avm.account.init` event. Keep the snapshot and index digest. Then capture the blocks as above

```sh
rattle-contract history --project review --snapshot "$run/snapshot" --index-sha256 "$index" \
  --base "$earlier/snapshot" "$(jq -er .indexSha256 "$earlier/capture.json")" \
  --out "$run/balances" > "$run/balances.json"
jq '.blockAssertions[].accountUpdates[] | select(.body) | .body' "$run/balances/history.json"
```

Repeat `--base` for each participant. The SDK rebuilds the active account from its initial code selection, balances and data. A base needs zero rent debt and an exact match for the address, image size and old hash. A duplicate index exits 2. An unmatched base exits 5

Read `previousBalances` and `nextBalances` per update. Each base stays latest-only. Matching bytes cannot establish a shared snapshot, settlement or finality

### Check SHELL transfers

With 10,000 SHELL credited, 79,536 debited and 32 [transferred as value](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/fuel-and-fees.md#message-fields), the receiver’s balance falls by 69,504 SHELL

```text
after − before = credit − debit + incoming − outgoing
```

[The ledger](src/avm_history/ledger.rs) counts a produced message at the sender, a consumed message at the receiver and a same-block message at both ends

In `findings.ledger.balances[]`, `transfers.incomingQueue` and `transfers.outgoingQueue` index the block’s `queueInternal` array, including calls to other peers and explicit zeros for currency 2

For reason 2 the ledger checks only records with zero credit and a positive debit equal to the burn, counting that debit once

Check `netChecked` before using a balance change, as missing images, unsupported charges and unresolved returns leave gaps

Use `--require-shell-transfer MESSAGE_ID` in [the offline checks](acceptance/avm_history.py) to require a nonzero same-block transfer with both account totals checked

### Check AVM payments

A call sends 5 SHELL and reserves 8. Excluding storage rent, a successful delivery credits the receiver with 13 locally and 12 across DApps. On refusal the callback carries that amount back. A failed handler leaves the credit in place

Start with the [local SDK setup](#run-the-avm-examples), Rust 1.99.1 and `wasm32-unknown-unknown`. From `tools/contracts` run

```sh
run=$(mktemp -d)
export WC_DRIVER="$PWD/target/debug/rattle-contract"
acceptance/avm-routing.sh "$run/sdk"
python3 -B acceptance/avm_settlement.py --sdk-run "$run/sdk" --out "$run/settlement"
```

The [checker](src/native/avm/settlement.rs) follows nine `route.send` calls through 27 receipts. It checks sender fees, 5 SHELL and 11 units of ECC 7, guest inputs, outputs, callbacks and account images. The SDK repeats all 23 guest executions with their original budgets. The last four deliveries stop before receiver Wasm. On frozen rejection 3 SHELL pay the fee and 10 return. The receipt leaves the fee source unknown

For a single [report](schemas/avm-settlement.json) run `rattle-contract settlement --sdk-run DIR --out NEW`. Keep `indexSha256` separately. Replay with `rattle-contract audit avm-settlement --evidence NEW --index-sha256 HASH`. The audit trusts SDK admission, recorded meters and replay roots. It executes no guest code. In `firstMismatch.case`, 0 covers setup, 1–9 identify the call and 10 checks the final replay

To compare the [local router](adapters/acki/stand/README.md), run `acceptance/avm-open.sh "$run/router" --reference "$run/sdk"` and add `--router-run "$run/router"` on a fresh output. Only the model moves a same-DApp peer between enqueue and delivery. A06 still needs the target runtime’s split receipt

### Repeat the Shellnet experiment

The [probe](adapters/acki/probe/src/lib.rs) uses SHELL only. It tests success, refusal, handler failure and both failures in each DApp. Start with the [pinned reader](#replay-avm-history-offline) and the local setup above. These commands read public blocks and send no messages

```sh
acceptance/avm-probe.sh "$run/probe"
python3 -B acceptance/avm_probe.py --wasm "$run/probe/contract.wasm" > "$run/payments.json"
python3 -B acceptance/avm_payments.py --expect "$run/payments.json" \
  --system-minters "$SDK_SOURCE/host/verification-tests/fixtures/shellnet/system-minters.txt" \
  --endpoint https://shellnet.ackinacki.org --before 1798420675 --block-count 256 \
  --out "$run/observed"
```

The [public inputs](acceptance/shellnet-probe.json) fix the opening states, message IDs and block times. The probe predicts 20 account changes for eight calls. The reader checks queues, hashes and balances. None of the 256 blocks matched the local SDK configuration hash. The observations leave active partitions, per-call FUEL, handler status and finality open

A window with only cross-DApp payments exits 5 even if every payment matches. The route replay needs at least one same-DApp case

Use `history --routes --expect-payments FILE` with your own [ordered payments](schemas/avm-history.json). Keep the reply status and values independent of the captured reply. An optional `changes` entry checks the external origin and isolated account updates. For one block, use the sender’s combined change and `changes.callback = null`. A busy account or missing image leaves a gap. Read `findings.payments.checked` in input order. Exit 4 gives the first difference. Missing evidence alone gives 5. `--require-settlement` still gives 5 on matching provider data

Keep the digest from the `match` case. Replay offline with `rattle-contract audit avm-history --evidence "$run/observed/match/bundle" --index-sha256 HASH`. Providers may prune old blocks

**New trial** The first command submits three test mints, three deploys and eight payments to public Shellnet. It uses the [SDK minter](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/network.md#get-test-shell), the committed probe code and disposable keys. The keys are deleted on exit. The second command reads the blocks and checks the trial. Retry it with a fresh output directory without sending again

```sh
python3 -B acceptance/shellnet_probe.py --submit-shellnet --sdk-run "$run/probe" --out "$run/trial"
python3 -B acceptance/probe_window.py --trial "$run/trial" --wasm "$run/probe/contract.wasm" \
  --out "$run/checked"
```

### Compare the SDK, router and Shellnet

The [boundary trial](acceptance/shellnet-boundaries.json) sends 5 SHELL. Local reserves are 0, 1, 1031 and 1032. Across DApps the first reserve is 1. The last two budgets straddle the SDK cap of 1,031,871,955 FUEL. On the last refusal the callback returned 1037 locally and 1036 across DApps

Start with the [local SDK setup](#check-avm-payments) and Rust 1.98.0. Use a fresh output directory for each command. Only the dependency fetch needs network access

```sh
acceptance/avm-open.sh --fetch
acceptance/avm-open.sh "$run/router" --reference "$run/sdk"
acceptance/avm-probe.sh "$run/boundary" --boundaries
python3 -B acceptance/probe_compare.py --sdk-run "$run/boundary" \
  --stand target/avm-open/debug/rattle-avm-stand --plan acceptance/shellnet-boundaries.json
```

The router replays the SDK’s signed inputs. The checker compares 24 guest executions and 24 account images. To include Shellnet, repeat the [public read](#repeat-the-shellnet-experiment) with `--plan acceptance/shellnet-boundaries.json` on `avm_probe.py`, `--before 1798445368` and 256 blocks. Pass the saved `match` bundle and its digest to both commands

```sh
python3 -B acceptance/probe_compare.py --sdk-run "$run/boundary" \
  --stand target/avm-open/debug/rattle-avm-stand --plan acceptance/shellnet-boundaries.json \
  --evidence "$run/observed/match/bundle" --index-sha256 "$index"
python3 -B acceptance/partition_candidates.py \
  --evidence "$run/observed/match/bundle" --index-sha256 "$index"
```

A candidate pairs an ordinary same-DApp send and receipt on different provider threads. Keep the bundle, index digest and candidate together. A thread change alone leaves the active partition rules and settlement unknown. To start another boundary trial, add `--boundaries` to `shellnet_probe.py` and use the matching local run

### Check FUEL exhaustion and frozen delivery

[Six payments](acceptance/shellnet-limits.json) to a fresh receiver exercised the same [fixed workload](adapters/acki/limits/src/lib.rs) on the SDK and Shellnet. The SDK measured 2,945,945 FUEL on success. Shellnet exposed the replies and receiver updates

| Call | Reserve | Status | SHELL returned |
| --- | ---: | ---: | ---: |
| Budget exhausted | 1 | 31 | 5 |
| Completed | 8 | 0 | 0 |
| First two unpaid attempts | 8 | 56 | 8 each |
| Third unpaid attempt | 8 | 12 | 8 |
| Already frozen | 8 | 12 | 10 |

Run the SDK first. The second command uses the [pinned reader](#replay-avm-history-offline) to read public blocks. It checks the six replies, the `Freeze` update and the absence of a receiver update on the last delivery

```sh
acceptance/avm-limits.sh "$run/limits"
python3 -B acceptance/limits_window.py --plan acceptance/shellnet-limits.json --out "$run/limit-read"
```

The recorded window spans 511 blocks. All six replies matched. History returned 5 with `NO_REPLAYABLE_ROUTE` because the window had no same-DApp case. Keep the printed index digest for `audit avm-history` on `$run/limit-read/checked`

To repeat on fresh accounts, run the following separately. The first command sends two test mints, two deploys and six payments on Shellnet. It waits 125 seconds after the second payment to accrue rent. The second command also compares the saved account reads

```sh
python3 -B acceptance/shellnet_probe.py --submit-shellnet --limits --sdk-run "$run/limits" --out "$run/limit-trial"
python3 -B acceptance/limits_window.py --trial "$run/limit-trial" --out "$run/limit-check"
```

## Read one imported receiver

`fork` imports a complete protocol 86 receiver into a new isolated NEAR sandbox. It checks every key, balance and code byte before calling one view. It resolves a global reference at the source block and installs those bytes locally. The sandbox has a fresh block context and no imported keys or dependencies

```sh
export WC_FORK_RUNNER=$(cargo test --manifest-path adapters/near/Cargo.toml \
  --locked --offline --test fork --no-run --message-format json | \
  jq -er 'select(.target.name=="fork" and .executable!=null) | .executable')
export WC_FORK_RUNNER_SHA256=$(sha256sum "$WC_FORK_RUNNER" | cut -d' ' -f1)
rattle-contract fork --project review --snapshot snapshot --method revision \
  --index-sha256 "$(jq -er .indexSha256 capture.json)" --out fork-run
```

The example calls `revision` with `{}`. Supply other arguments with `--args-base64`. A filtered prefix, stale module or absent code leaves the fork incomplete. The output preserves provider trust and the original snapshot. It cannot certify a past execution

Run `python3 -B acceptance/fork.py near-fixtures fork-check` to read three imported receivers around a global code update

## Install the offline tools

Build a local candidate with Python 3.11 or later and Rust on Linux x86_64. Choose a new directory and a unique revision label

```sh
cargo build --release --locked
python3 packaging/bundle.py pack . candidate "$(git rev-parse --short HEAD)"
```

Retain the printed digest separately. Verify it through a trusted channel before installation. Keep the installation root private

```sh
python3 packaging/bundle.py install "$HOME/.local/share/wc" candidate "$SHA256"
export PATH="$HOME/.local/share/wc/current/bin:$PATH"
python3 packaging/bundle.py rollback "$HOME/.local/share/wc" "$OLD_REVISION" "$OLD_SHA256"
```

The installer checks both binaries, the model, templates, collector sources and schemas before changing `current`. Run Bazel in a separate working copy of the exact model. Keep generated files and the `.rattle` link out of installed versions so their manifests stay valid

Run `packaging/smoke.sh` after a debug build to test missing files, rollback and old replay. Pass a previous source tree with its own debug binaries to exercise a previous driver

`python3 acceptance/audit.py` checks the inventory and lists open gates. Add `--require-complete` to return 5 while any gate remains open. Run the host checks separately

**Release decision** Keep WC/1 in draft. The offline package excludes the AVM runtime, NEAR sandbox and proof toolchain. [A06](acceptance/matrix.json) still needs an observed reserve transfer after a same-DApp split

## Run the AVM examples

Use the [official SDK](https://dev.ackinacki.com/avm-sdk-rust-webassembly/getting-started) pinned above. Set `SDK_SOURCE` to the verified bundle. The SDK test script also needs Python `blake3==1.0.8`

```sh
acceptance/avm-examples.sh sdk-examples
python3 acceptance/examples.py sdk-examples
acceptance/avm-escrow.sh escrow
python3 acceptance/escrow.py escrow/award-seller
```

The [SDK scenarios](acceptance/avm-examples.sh) run A v1, B, A v2 and the isolated patch contract. Compare receipts and roots after public command replay. A separate stand checks declared event reads across three DApps, ring limits and rejected reads

The [escrow](adapters/acki/escrow/src/lib.rs) is a local fixture. The buyer deposits 11 units of ECC 7 and can release them to the seller. The seller can refund the buyer. Either party can open a dispute. Only the arbiter can then choose the recipient

Read each `trace.json` alongside the journal. A refused payout permits a retry by the same recipient after all 11 units return. An unresolved payout stays pending. The guest binds the recipient and attempt. It relies on the host to link a callback to its outbound index. The [checker](acceptance/escrow.py) compares the cause hash with the actual receipt, checks all five balances and rejects a second payout. The unrelated wallet shares the buyer's key. The [negative guest vectors](acceptance/escrow_vectors.py) run separately from the journal

## Check metered jobs

A buyer prepays 82 units of ECC 7 for four jobs. The service can report usage or decline a job. The contract trusts the reported quantity and caps each charge at that job’s deposit. At 375 per thousand, 37 units cost 13

The buyer closes the ledger to new jobs. Once all four have a decision, the service can claim 30 and the buyer can reclaim 52. Each can retry only after an explicit refusal returns the full amount. A missing or ambiguous reply leaves that claim pending

Use the Linux x86_64 bundles for [0.7.7](https://github.com/gosh-sh/avm-sdk/releases/tag/avm-dev-7df503c0d9af-sdk-da280e8cb8c6) in `SDK_SOURCE` and [0.7.4](https://github.com/gosh-sh/avm-sdk/releases/tag/avm-dev-3875e2abc74a-sdk-54ec233286ad) in `SDK_074`. Use Rust 1.99.1 with `wasm32-unknown-unknown`, Python 3.11+ and `blake3==1.0.8`. Run from `tools/contracts`

```sh
cargo build --locked
out=$(mktemp -d)
acceptance/avm-metered.sh "$out/stand"
jq '.hosts["0.7.7"].results.retry, .shellDelta' "$out/stand/settlement.json"
python3 -B acceptance/meter_check.py "$out/stand" | cmp - "$out/stand/settlement.json"
```

The [runner](acceptance/avm-metered.sh) builds the [guest](adapters/acki/metered/src/lib.rs) twice with 0.7.7 and compares the Wasm, ACAB and descriptor. Both stands run the same bytes in separate states. They cover all 24 completion orders with either claimant first, two refusals and retries, a full refund and a payout above `u32`

The [checker](acceptance/meter_check.py) follows each message to its receipt and checks balances and replayed FUEL use. On success, 0.7.4 returns the unused seven SHELL to the sender and 0.7.7 credits the recipient. Both return them on refusal

The [overlap checks](acceptance/meter_vectors.py) put two claims in flight using constructed guest inputs. The stands drain the queue after each command. These runs use separate DApps and leave A06 open

### Replay the whole guest in Node.js

With Node.js 24 and the saved stand directory, run the [pinned guest](acceptance/meter_guest.mjs) without the SDK

```sh
node acceptance/meter_guest.mjs "$out/stand" > "$out/guest.json"
```

V8 calls `process_message` in a fresh instance for each recorded input and compares the output bytes. It also checks the same 8,192 generated ledgers with each stand’s addresses. The largest request draws 17,179,869,180 units across four jobs. These cases stop at the request. They check the recipient and amount before the host delivers anything

### Check the price proof

Use [the pinned Rattle and Bazel tools](#prove-the-reference-model) and Node.js 24. Set `WC_BAZEL_PATH` to the Bazel binary and use a new workspace. The check runs offline

```sh
target/debug/rattle-contract audit metered-price --evidence "$out/stand/contract.wasm"
python3 -B acceptance/meter_proof.py "$out/stand" "$out/model" > "$out/price-proof.json"
```

The audit finds the exact 29-byte body, its signature and a direct call path from `process_message`. The [proof](adapters/acki/metered/proof/specs/Lib.antt) decodes this instruction subset and checks the capped price for every triple of `u32` inputs. Changing the divisor from 1000 to 1001 fails both checks

The [runner](acceptance/meter_proof.py) compares a standalone copy of the body with [Rattle](adapters/acki/metered/proof/src/main.rt) and Python on 8,192 inputs. The job and retry proofs cover abstract transitions. The stand supplies message authentication, routing and metering. The call path alone cannot prove which arguments the dispatcher passes or establish equivalence of the whole guest

## Review host effects

Run from `tools/contracts` after the corresponding local builds

```sh
python3 acceptance/receipts.py near-evidence
rattle-contract audit near-rpc --evidence near-evidence/fail-rpc.json
acceptance/avm-batch.sh batch-evidence
acceptance/avm-rotation.sh rotation-evidence
acceptance/avm-boundary.sh boundary-evidence
acceptance/avm-ingress.sh boundary-evidence ingress-evidence
acceptance/avm-history.sh block-evidence
acceptance/avm-memory.sh memory-evidence
acceptance/avm-routing.sh routing-evidence
acceptance/avm-cross.sh near-evidence rotation-evidence cross-evidence
acceptance/avm-profiles.sh "$SDK_074" "$SDK_075" profile-evidence
acceptance/avm-split.sh routing-evidence split-evidence
```

The NEAR audit follows the reservation fixture through all action receipts, dependencies and refunds. It expects one gas refund per call receipt. The fixture suite also runs both arrival orders, a gas-starved callback, deployment before a callback and a storage stake failure

The codec test compares the full key set after collection writes, drop and deletion. It flushes one write, detects an alias through a second map and checks that the failed receipt rolls back the flushed key

The AVM batch test uses two internal messages. The second pair traps in `process_batch`. Both messages run individually with the original bytes and order. The stand records the committed state and fees

Run `python3 acceptance/batch.py batch-evidence` to recheck the separate SDK payment previews. Each batch pays once for two ending pages. Of the 40 SHELL reserved, 39 go to the library collector on success or remain for fallback after the trap. The preview cannot establish a committed credit

The wallet test rotates keys twice over five stand heights. The boundary test reads the mode from each guest input and compares the entire update with the committed data. Run `python3 acceptance/boundary.py boundary-evidence` to repeat the comparison offline

The history test reads five SDK blocks. Two Shellnet blocks cover two of five indexed rows. The other three blocks come from a separate node build and carry messages without events

The ingress, history and split tests build the SDK host crates with Rust 1.98.0. Cache the locked dependencies first with `cargo +1.98.0 fetch --locked --manifest-path "$SDK_SOURCE/host/Cargo.toml" --target x86_64-unknown-linux-gnu`

The stand identifies runtime `7df503c0d9af`. The bundled host sources identify `3875e2abc74a` in `host/PROVENANCE.md`. This is a compatibility check. It verifies five recorded message IDs, signatures and nonce changes, including two charged failures. The library rejects each repeated input in the current batch and in the next block

Run `python3 acceptance/upgrade.py upgrade-evidence` to recheck the published package, both selections and the pending forward across migration. The sender retains a forward count of one and a callback count of zero. Queue delivery remains unknown

The memory test records a successful guest output that the stand discards with status 56. Check the compute meter, page price, reserve and total debit with `rattle-contract audit memory --evidence memory-evidence/memory.json`. Zero reserve fails external routing, so the preflight control uses the SDK payment preview on the captured input

The routing test deploys the same receiver in two DApps. It checks every callback against its cause, separates fees from transferred value and verifies the unpaid rent threshold. The ninth delivery reaches a frozen account. Review `routing-evidence/settlement.json` for the nine outcomes

Use `rattle-contract audit resources --evidence fee.json` for one ordinary internal delivery. [The schema](schemas/wc.json) names the inputs. Each endpoint carries the same view and epoch, its 34-byte thread and its DApp and account IDs concatenated as lowercase hex. Amounts and meter readings use decimal strings. The audit checks the supplied route, cap, charge and recipient. It cannot authenticate the view or prove a transfer

[Replay the A06 router offline](adapters/acki/stand/README.md) with `acceptance/avm-open.sh /tmp/a06`. The router changes the partition between send and delivery. The audit checks the ordered rules in `routing.routerRules` against the local view ID and resolves both addresses before pricing the call. A network view ID alone leaves the partition rules unknown

[Check payment reserves](adapters/acki/stand/README.md#check-payment-reserves) on 72 local and cross-DApp sends, then replay each local send with a split after enqueue

The split test saves `split.json` and exits 5 on SDK 0.7.7. Check `missing` for the evidence still needed. The `splitQuote` field has no committed balance changes

The split test passes that same-DApp message to the SDK routing index. Both addresses start on one thread. A change to one account bit in the routing rule puts them on different threads. The paid guest replay costs one SHELL. The audit rejects stale routing, mixed epochs and a refund to the callback on success. Extract the unsplit example with `jq .localFeeInput split-evidence/split.json > fee.json`. Each external deploy starts a new DApp. The stand has no partition switch. A06 still needs the active routing rules, delivery receipt and both balance changes for a [same-DApp split](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/fuel-and-fees.md#reserves-and-dapp-splits)

The cross-target test deploys the same bytes on both local hosts. AVM rejects the NEAR imports after charging. NEAR stores the AVM module and rejects its method signature on invocation

Use separate Linux x86_64 SDK directories for [0.7.4](https://github.com/gosh-sh/avm-sdk/releases/tag/avm-dev-3875e2abc74a-sdk-54ec233286ad) and [0.7.5](https://github.com/gosh-sh/avm-sdk/releases/tag/avm-dev-7df503c0d9af-sdk-9e56dad96f38). The profile test checks the same contract source with fresh builds, state and replay journals. Both SDKs must refuse the other journal on inspect and replay without changing it

### Check storage rent

In this example a frozen receiver owes 87,430 SHELL. Sending 87,429 with a reserve of 8 leaves it frozen. Sending 87,430 lets it run. On local success it receives the full reserve

```sh
rattle-contract audit resources --evidence tests/fixtures/avm/frozen-rent.json
```

In this [saved case](tests/fixtures/avm/frozen-rent.json) the rejection fee takes all 3 SHELL. No callback was requested, so `callbackStatus` stays null. `expectedStatus` is the [stand rule](https://github.com/gosh-sh/avm-sdk/blob/da280e8cb8c6ddebbba7b74f8bd3910403a9a6fc/docs/runtime-limits.md#storage-rent)

Send 3 SHELL with a reserve of 8 and no handler. The receiver starts with zero. Neither call reaches Wasm

| Receiver | Delivery receipt | Rent paid | Rejection fee | Reserve burned | Returned |
| --- | ---: | ---: | ---: | ---: | ---: |
| Third unpaid call | 3 | 3 | 0 | 8 | 0 |
| Already frozen | 8 | 0 | 3 | 5 | 3 |

The sender prepaid the reserve. Adding both receipts would count it twice on the second row. The stand exposes no block economics record for either call

Run the [rent contract](adapters/acki/rent/src/lib.rs) with SDK 0.7.7 and the built driver. Use a fresh output directory. The last command [checks the saved calls](acceptance/rent.py) offline

```sh
export WC_DRIVER="$PWD/target/debug/rattle-contract"
acceptance/avm-routing.sh rent-evidence --rent
python3 -B acceptance/rent.py rent-evidence
```

The 288 calls vary the unpaid count, transfer, reserve and handler. Each `rent.json` records one isolated same-DApp delivery from a sender with no prior debt. The audit checks both balances, the sender’s receipt and the receiver’s debt. Network settlement remains unknown

Set `guest` to `null` if the receiver never started. Otherwise `guest.status` records the final delivery result. Check `vm_status`, then the contract status in bytes 4–7 of `ACMO` as a little-endian `u32`. Both can be zero when the stand rejects a transfer above the receiver’s balance

Record zero only when the stand applied the output. Check the callback when requested. Without a handler, exact rent payment can leave the same balances on success and failure. This [receiver](adapters/acki/rent/src/lib.rs) increments its counter on success. An unchanged counter shows a rollback but gives no error code. Leave `guest.status` null in that case. The audit exits 5 for failed or unknown deliveries after rent payment

## Review a saved run

Keep the index digest outside the archive. Replay verifies the recorded inputs against the project lock and checks the installed driver, oracle and proof graph before prediction. Use the original tool version for an older run

`audit capture --evidence archive.json` reports provider observations. Two latest account reads cannot establish a shared block. An event or a consumed message leaves settlement open

Use `route: "tvm-runwasm"` for a recorded TVM `RUNWASM` response. The audit validates the nested component bytes and reports the missing WIT and instruction semantics. A bridge needs both legs, transfer correspondence, fees, scales and final credit. Leg names alone leave the check incomplete
