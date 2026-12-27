# Rattle fork changelog

## Unreleased

- [Reconcile AVM balances](tools/contracts/README.md#reconcile-avm-balances) by account, block and currency and inspect each transfer and economics record
- [Inspect AVM messages](tools/contracts/README.md#inspect-avm-messages) by ID, account or DApp and replay the saved blocks offline
- [Compare AVM payment traces](tools/contracts/README.md#compare-the-sdk-router-and-shellnet) and [replay FUEL exhaustion and frozen delivery](tools/contracts/README.md#check-fuel-exhaustion-and-frozen-delivery) from Shellnet blocks
- [Check an AVM payment](tools/contracts/README.md#check-avm-payments) from the sender’s reserve to the receiver or callback. [Replay eight Shellnet calls](tools/contracts/README.md#repeat-the-shellnet-experiment) from public blocks
- [Trace an AVM call](tools/contracts/README.md#link-events-to-a-block-window) from indexed events to the delivery, callback and both accounts’ block totals
- [Pin an AnTT axiom](antt/docs/tooling.md#--allow-axioms-and-the-key-axioms-as-built) to its proposition and dependencies, and check assumptions passed on by public module exports
- AnTT [checks a plug-in’s fallback](https://github.com/ever-guild/rattle/issues/100) again when an optional name appears and refuses a private path
- Checked [four prepaid jobs](tools/contracts/README.md#check-metered-jobs) in every completion order on two AVM stands. AnTT checks the price against the Wasm function for every `u32` input
- [Prove a complete TVM arithmetic run](tvm-model/README.md#prove-and-verify-one-run) from its code cell through gas, halt and commit. [Verify the arithmetic receipt](tvm-model/README.md#qualify-the-arithmetic-profile) offline for 12 of 919 CP0 instructions
- Proved [which step the TVM interpreter takes](tvm-model/CLAIM.md#reachable-steps) for every reachable state in the 12-instruction arithmetic profile, including faults and gas exhaustion. [Check and replay the steps](tvm-model/README.md#check-reachable-steps) for a saved program
- Use the [agent prompts](docs/llms.txt) to compare builds of the [same Telegram game](docs/sample.spec.md) or [find a lending pool discrepancy](tools/tolk/README.md#reconcile-a-lending-pool) that leaves the net balance unchanged
- [Preview the built documentation](docs/ci/previews.md) from a pull request, including generated Guide chapters and their interactive examples

## 1.0.0-alpha.3

Build the [deposit rule](tools/wasm/README.md#share-a-rule-across-applications) once and call the same WebAssembly module from JavaScript, Go, Rust, Swift or C++

With a balance of 60 and a limit of 100, a deposit of 50 leaves the balance at 60 and a deposit of 40 brings it to 100

- Run a trusted program in Node.js 24, [Chromium or Firefox](tools/wasm/README.md#run-the-same-program-in-a-browser) with optional workers and shared memory
- Build a [WASI command](tools/wasm/README.md#choose-the-wasi-version) for a runtime that supplies the file and environment access the program needs
- [Check a packet sequence across zero](tools/wasm/README.md#track-a-packet-sequence-across-zero) for every pair of `u32` inputs and [replay the proof](tools/wasm/README.md#check-the-proof-with-antt) with the bundled AnTT checker
- [Replay a saved TON account](tools/tolk/README.md#compare-a-saved-ton-account), select a model by code hash and locate the first differing bit or reference
- [Run a TVM arithmetic program](tvm-model/README.md#run-an-arithmetic-program) from a saved code cell and replay the candidate trace offline
- [Compare individual TVM steps](tvm-model/README.md#compare-individual-steps) in Fift, the interpreter and AnTT from the source checkout

Use the [prebuilt tools](docs/index.md#install-the-release) from one tag. A WASM build reports `proof: unchecked`. Each [certificate](tools/wasm/README.md#read-the-evidence) names the property and assumptions you can check

The [order example](tools/wasm/README.md#check-an-order-when-memory-runs-out) prints `Order 17` and `Total 42`. If the allocator runs out of memory, only the first line reaches stdout. On two logical CPUs of a Ryzen 7 3700X with Node.js 24.21.0, checking all 77 paths took 9 min 41 s. Checking the certificate again and saving the AnTT files took 10 min 14 s. Each run started with an empty cache

AnTT can still accept a false statement or miss an assumption. Read the [open findings](antt/docs/soundness-record.md) and the [limits of a verified executable](rattle/docs/THREAT_MODEL.md) before relying on a result

[Alpha.4](https://github.com/ever-guild/rattle/milestone/2) tracks the [translation theorem](https://github.com/ever-guild/rattle/issues/62), [proof checks with both kernels](https://github.com/ever-guild/rattle/issues/82) and [reconciliation across accounts](https://github.com/ever-guild/rattle/issues/47)

<details>
<summary>Changes and verification details</summary>

- Clarified [EVAA lab prerequisites and saved replay files](tools/tolk/research/evaa/README.md#run-the-check)
- Compared the [individual TVM steps](tvm-model/README.md#compare-individual-steps) in Fift, the intermediate interpreter and AnTT, including two nested calls with different saved registers
- Proved [ordinary cell reads and both outcomes of a translated branch](tvm-model/CLAIM.md#cell-reads-and-a-fixed-branch) in AnTT and checked the two paths with Fift
- Proved [unique decoding of arithmetic programs](tvm-model/CLAIM.md#instruction-decoding) and added [checks for 280 concrete TVM runs](tvm-model/README.md#check-the-regression-corpus) against Lean, Fift and both AnTT kernels
- Proved the [single-root BoC format](tvm-model/CLAIM.md#single-root-boc) for arithmetic programs and added [offline replay of the exact input bytes](tvm-model/README.md#check-the-code-cell)
- Proved [signed division, rounding and the ADD and QADD stack rules](tvm-model/CLAIM.md#signed-arithmetic) in AnTT and checked 36 Fift results
- Indexed [919 TVM instructions](tvm-model/COVERAGE.md) and compared [24 arithmetic programs](tvm-model/README.md) in Lean and Fift
- Reported the module, definition, goal and kind of a [rejected Tolk proof](tools/tolk/README.md#read-the-result) in JSON
- Linked [checked Rattle rules](tools/tolk/README.md#check-a-rule-used-by-the-model) to their calls and reported snapshot properties separately from trace matches
- Followed [original messages between two saved accounts](tools/tolk/README.md#follow-a-message-between-accounts), including delayed replies and bounces, and kept each delivery order for offline replay
- Compared [aborted transactions](tools/tolk/README.md#check-an-aborted-transaction) and [reconciled the balance](tools/tolk/README.md#reconcile-the-balance) with storage, gas and message fees
- Replayed [saved shard accounts](tools/tolk/README.md#reproduce-the-starting-state) with a pinned block configuration, local TVM libraries and original internal messages
- Listed the selected [Tolk driver](tools/tolk/README.md#identify-the-installed-driver), supported commands and schema versions in `doctor --json` even when a tool is missing
- Selected [snapshot models by code hash](tools/tolk/README.md#select-a-model-by-code-hash) and located the first differing bit or reference in predicted TON cells
- Checked the nominal value and [offline replay](tools/tolk/tests/snapshot.test.ts) of internal messages sent with mode `1` in saved account traces
- Traced [TVM instructions and Tolk source locations](tools/tolk/README.md#follow-a-tvm-branch) and compared the first guard even when exit codes agree
- Ran [snapshot acceptance](tools/tolk/ACCEPTANCE.md#snapshot-acceptance) with the packaged driver and checked the compiler used for each run and replay
- Checked [required snapshot fields](tools/tolk/README.md#require-snapshot-fields) against the model, local execution and saved transactions

- Added [`rattle-wasm prove --from-mir`](tools/wasm/README.md#check-a-fare-from-mir) for finite Node.js programs. Check each write and the outcome against the linked MIR. The [order example](tools/wasm/README.md#check-an-order-when-memory-runs-out) shows what gets printed when the heap runs out
- Distinguished a [declined order](tools/wasm/README.md#check-a-declined-order) from a return of 1. AnTT checks stderr separately and shows which complete writes reach stdout at a timeout or output limit
- Matched [all 77 Counter paths](tools/wasm/README.md#check-every-counter-path) with linked MIR runs. The installed verifier checks each write and records the reason when the heap runs out
- Shipped the [Echo](tools/wasm/README.md#check-a-call-to-javascript), [Seconds](tools/wasm/examples/seconds/) and [Credit](tools/wasm/examples/credit/) examples with the WASM adapter
- Added [an independent check](tools/wasm/README.md#check-the-proof-with-antt) with `rattle-wasm verify --emit-antt DIR`. The certificate records the commands, input hashes and AnTT modules
- Checked [packet sequence numbers](tools/wasm/README.md#track-a-packet-sequence-across-zero) across zero. AnTT follows the call to `core` for every pair of `u32` inputs
- Added `rattle-wasm prove` and `verify` for the installed [Echo guest](tools/wasm/tests/echo-proof.test.mjs). AnTT matches each step and the host reply to the linked MIR
- Followed [nested callbacks](tools/wasm/tests/foreign.test.mjs) through guest memory
- Checked the [final Preview 1 module](tools/wasm/tests/preview.test.mjs) and proved how its write adapter handles short counts, errors and excessive counts
- Kept all three [Counter results](tools/wasm/tests/acceptance.mjs) and reported which runner first wrote a different line
- Added [`rattle-wasm build --wasi --component ADAPTER`](tools/wasm/README.md#wrap-a-preview-1-command). The Wasmtime adapter now uses the guest allocator, so [collections](tools/wasm/vendor/diagnostic/collections/main.rs) prints all 637 bytes
- Checked [both answers to each page request](spec/wasm.spec.md#check-the-command-allocator) in AnTT. The guest can allocate before, between or after the adapter calls
- Ran a [Rattle argument check](tools/wasm/README.md#check-argument-pairs-with-wasi-03) as a WASI 0.3 command. Checked the same Preview 1 output and file grants with and without a [WASI 0.2 adapter](tools/wasm/README.md#wrap-a-preview-1-command)
- Added a [WASM skill](skills/rattle-wasm/SKILL.md) and a [deposit example](docs/index.md#run-a-wasm-library) that shares one module between JavaScript and Go
- Compared [549 calls to seven WASM exports](tools/wasm/tests/exports.test.mjs) with the MIR interpreter and native Linux code
- Updated the [agent prompts](docs/llms.txt) to reuse the project pin, prebuilt tools and expected behavior for native programs, Tolk, WebAssembly and AnTT
- Documented how to [check a standalone AnTT library](docs/index.md#check-an-antt-library) with the checker included in the WASM archive
- Switched [new NEAR contracts](tools/contracts/README.md#check-a-fresh-local-project) and sandbox fixtures to Rust's default allocator
- Kept the [NEAR storage test](tools/contracts/adapters/near/tests/fixtures.rs) at 300 Tgas so the contract writes both values before rollback. The updated collector no longer depends on `zip`
- Matched [AVM sends and deliveries](tools/contracts/README.md#follow-a-call) across saved blocks. Replay calls and deploy callbacks offline and check SHELL balances against block totals
- AVM replay now flags cycles between blocks and keeps both queue positions for each affected message
- Fixed a false balance mismatch when an [AVM call transfers SHELL](tools/contracts/README.md#check-shell-transfers) alongside its FUEL reserve
- Checked [AVM storage rent](tools/contracts/README.md#check-storage-rent), rejection fees and returns before and after a receiver freezes
- Compared [72 payments](tools/contracts/adapters/acki/stand/README.md#check-payment-reserves) with the AVM stand and replayed 36 local sends under a different routing view
- [Replay saved AVM calls](tools/contracts/README.md#replay-avm-routes) under two routing rules and check the FUEL budgets offline
- Stopped [contract checks](tools/contracts/README.md#replay-the-example) before writing a bundle if the report exceeds the 16 MiB replay limit or a diagnostic nests a value too deeply
- Fixed [contract comparison and replay](tools/contracts/README.md#read-the-evidence) to report undeclared fields and preserve a complete contradiction when an anchor is missing
- Added [AVM event reads](tools/contracts/README.md#check-indexed-avm-events) by project and time window. Inspect queue positions and callbacks offline. Compare each block’s config hash with the SDK and [recover balances from an earlier read](tools/contracts/README.md#recover-balances-from-an-earlier-read)
- Added an [offline AVM router experiment](tools/contracts/adapters/acki/stand/) and checked both thread assignments before pricing a delivery across a partition split
- Added [AVM SDK examples and escrow checks](tools/contracts/README.md#run-the-avm-examples) and traced account images and fees in saved blocks
- Added [isolated contract checks and repeat runs](tools/contracts/README.md#check-a-fresh-local-project) for both SDKs and [NEAR receiver imports](tools/contracts/README.md#read-one-imported-receiver)
- Added [reservation projects and offline replay](tools/contracts/README.md#replay-the-example), a [Rattle model](tools/contracts/model/) and a [local NEAR sandbox test](tools/contracts/adapters/near/). Each settled operation keeps its peer
- Added [offline contract inspection](tools/contracts/) for NEAR and Acki Nacki Wasm modules and saved AVM account payloads
- Allowed comments and quoted literals such as `"thread"` in the [standalone WASM profiles](tools/wasm/tests/source.test.mjs) and rejected external modules across comments
- Selected both WASM and installer checks when the [report validator](tools/wasm/tests/validate-report.mjs) changes alone
- Stopped WASM on [integer overflow, division by zero and invalid shifts](spec/wasm.spec.md#strict-integer-arithmetic). AnTT checks `x + k` and `x - k` for every `u32` input and constant in a pure export
- Checked [user-defined u32 exports](tools/wasm/README.md#check-your-own-u32-exports) for every input with `rattle-wasm prove` and `rattle-wasm verify`. The [seconds example](tools/wasm/examples/seconds/) splits 125 seconds into two minutes and five seconds
- Stopped WASM before [an exact cast](tools/wasm/tests/casts/loss.rt) can turn `256u32` into `0u8`. Checked [two exports](tools/wasm/proofs/output/src/CastExports.antt) for every `u32` input in AnTT
- Derived the [three Counter writes](tools/wasm/proofs/output/src/CounterTrace.antt) from the installed module in AnTT and rejected a redirect to stderr and a trap before output
- Reproduced [redirected writes and a trap in Counter](tools/wasm/tests/address.test.mjs) and [worker reuse before an earlier send](tools/wasm/tests/threads.test.mjs)
- Separated the [installed WASM checks](spec/wasm.spec.md#required-for-alpha3) from the [open translation proof](spec/wasm.spec.md#translation-correctness-for-alpha4)
- Proved [worker reuse and two separate writes before collection](tools/wasm/tests/worker-run.antt) and checked how [waiting parents](tools/wasm/proofs/output/src/WorkerJoin.antt) observe a child's completion flag
- Checked [out-of-order worker startup](tools/wasm/tests/threads.test.mjs) and late messages after shutdown
- Checked the [linked Counter write call](tools/wasm/proofs/output/src/CounterExecution.antt) against the `sys.write` import
- Counted [reserved worker slots](tools/wasm/proofs/output/src/ConcurrencySimulation.antt) before startup and checked two callers racing for the last slot
- Required the [MIR loader](tools/wasm/proofs/output/src/MirBoot.antt) to initialize all seven libraries on `prove` and `verify`. Rejected overlapping statics even in unused code
- Bound each [WASM call proof](tools/wasm/proofs/output/src/InstalledCalls.antt) to the application and seven installed MIR libraries. Ruled out linked definitions of the credit query
- Matched the [loop counter](tools/wasm/proofs/output/src/WrappingCount.antt) after any number of calls to the installed `u32::wrapping_add` method
- Proved that [an empty loop](tools/wasm/tests/divergence.test.mjs) can always take another step in WASM and keeps taking turns in MIR
- Followed [six static reads](tools/wasm/tests/statics.test.mjs) from the WASM entry to the return. Checked the [pointer example](tools/wasm/tests/static-pointer.antt) with the seven installed MIR libraries
- Matched [guarded integer loads and stores](tools/wasm/proofs/output/src/MemoryOps.antt) with successful MIR accesses and checked that a store preserves neighboring blocks
- Matched [static data](tools/wasm/tests/statics.test.mjs) with guest memory before execution and checked both [credit linker records](tools/wasm/proofs/output/src/Crossings.antt) in AnTT
- Checked the first global read in [Counter’s display routine](tools/wasm/tests/address.test.mjs) with the full module as input
- Checked [worker exhaustion](tools/wasm/tests/threads.test.mjs) when a child finishes during a scan
- Checked [Counter imports, field stores, formatter entry and data](tools/wasm/proofs/output/src/CounterExecution.antt) and rejected six engine-valid changes
- Checked [worker reuse and f64 calls](tools/wasm/tests/host-step.antt) in AnTT
- Required [host calls](tools/wasm/proofs/output/src/Host.antt) to match the active instruction and preserve the caller’s continuation in the WASM proof models
- Checked the [Counter method](tools/wasm/proofs/output/src/Counter.antt) against the compiled MIR and compared the ordered guest output with the requests in `main.rt`
- Required a [source lowering proof](tools/wasm/proofs/output/src/Source.antt) for the entry and credit certificates
- Required [MIR function lookup](tools/wasm/proofs/output/src/MirDecoder.antt) in the entry and credit certificates and checked return values and shared memory in the simulation models
- Rejected [worker entry indices](tools/wasm/vendor/src/intrinsic.rs) above the wasm32 range before allocating a stack or calling the host
- Checked [shared memory initialization](tools/wasm/proofs/output/src/Initialize.antt) and proved that the worker region stack keeps at most 32 entries in last-in, first-out order
- Checked the four threaded allocator helpers and proved [mutual exclusion](tools/wasm/proofs/output/src/Mutex.antt) under the shared lock protocol
- Bound the WASM proofs to the host assumptions and checked [repeated deposits](tools/wasm/proofs/output/src/History.antt) across accounts
- Checked every Core path through a [WASM address guard](tools/wasm/proofs/output/src/Address.antt) and compared instruction offsets and opcodes with WABT

- Proved that [every Core execution](tools/wasm/proofs/output/src/Must.antt) of a checked `u8` entry returns the MIR result and preserves the store

- Decoded both [credit functions](tools/wasm/proofs/output/src/Sections.antt) from WASM and proved progress from their local declarations and instructions

- Tied the [entry and credit proofs](tools/wasm/proofs/output/src/Source.antt) to the exact source, MIR and WASM files and checked the final theorem in a separate AnTT module
- Proved that [every execution prefix](tools/wasm/proofs/output/src/Progress.antt) in the credit instruction model reaches the specified balance under the synchronous host contract
- Rejected duplicate MIR IDs, inconsistent type depth and malformed foreign lists in the [WASM generator](tools/wasm/vendor/src/main.rs)
- Checked [active vector addresses and lane indices](tools/wasm/vendor/src/vector.rs) before narrowing them to wasm32
- Checked the [binary MIR records](tools/wasm/proofs/output/src/Packed.antt) for `main`, `credit` and the limit wrapper against the functions used in the proofs
- Checked the [MIR machine return](tools/wasm/proofs/output/src/Trace.antt) for small `u8` programs and the [account update](tools/wasm/proofs/output/src/Deposit.antt) in the credit model
- Published shared stdout in [ticket order](tools/wasm/proofs/output/src/Output.antt) and kept partial writes out of the result when a WASM worker stops during a copy
- Resolved WASM exports, signatures and function bodies with an [AnTT section reader](tools/wasm/proofs/output/src/Sections.antt) for small entries and credit
- Checked the [module layout](tools/wasm/proofs/output/src/Layout.antt) and function indices for `u8` entries
- Added [`rattle-wasm check-memory`](tools/wasm/README.md#check-address-conversions) to check address conversions and report which integer loads and stores AnTT covers
- Added `rattle-wasm prove` and `verify` for the [credit example](tools/wasm/examples/credit/) and small `u8` entries. The general translation proof remains open
- Rejected undeclared JS bindings and checked all 41 WASM cases before signing and installation
- Added `rattle-wasm build --library` and [one deposit rule](tools/wasm/examples/credit/) shared by JavaScript, Go, Rust, Swift and C++
- Ran the recursive generic and fused arithmetic examples against the interpreter without fallback traps
- Added an experimental [WebAssembly adapter](tools/wasm/) for trusted Rattle programs in Node.js 24 and browsers, with optional workers, WASI Preview 1 output and JS bindings
- Reused browser and Node.js workers, added [explicit WASI imports](tools/wasm/tests/wasi/) and checked [one constant export](tools/wasm/proofs/check.mjs) with two AnTT models
- Checked the [emitted entry functions](tools/wasm/proofs/output/src/Entry.antt) against MIR for `u8` literals and sums that fit in `u8`
- Preserved stdout on timeout and checked 64-bit swizzle indices before narrowing them to memory offsets

- Added [offline replay for saved TON accounts](tools/tolk/README.md#compare-a-saved-ton-account) to locate the first difference in state or outgoing messages
- Added a [Tolk balance ledger](tools/tolk/src/ledger.ts) grouping confirmed, unconfirmed and outstanding amounts by asset, unit and owner, with per account and per receipt breakdowns, incomplete missing balances, open obligations settled in parts by named receipts, linked transaction conversion, native fees kept separate, position checked snapshots and grand totals kept apart by asset and unit

</details>

## 1.0.0-alpha.2

- Added a [Bash installer](docs/install) for signed compiler and Tolk releases
- Ported [EVAA Master, User and Blank](tools/tolk/research/evaa/) to Tolk for local research and checked the two sides of a position against pool totals
- Proved when a [position update](tools/tolk/research/accounting/) must succeed and how two deliveries settle it after acceptance or refusal
- Bound offline replay to the original manifest, proof status and completed cases
- Rejected ambiguous traces and incomplete JUnit results, distinguished saved interruptions from live failures and added an [optional digest check](tools/tolk/README.md#replay-a-saved-run) for the bundle index
- Checked the local proof tools in `doctor`, kept Acton logs and showed which inputs changed on `lock --update`
- Reported missing required tests even when an extra Acton test fails
- Identified missing replay files by their paths inside the saved run
- Added [proof scope and ABI review](tools/tolk/README.md#review-a-schema-change) and checks for incomplete traces, changed proof inputs and inconsistent replay bundles
- Accelerated [automatic builds](CONTRIBUTING.md#releases) with the latest attested compiler
- Added the experimental [Tolk driver](tools/tolk/README.md) with checked Counter and Relay models, local Acton trace comparison and offline replay of the first mismatched write

## 1.0.0-alpha.1

- Added [artifact attestations](https://github.com/ever-guild/rattle/attestations) for the compiler archive and checksum file
- Made alpha and stable builds available through [Latest](https://github.com/ever-guild/rattle/releases/latest)
- Added a [private Linux builder](.github/runner/) and automatic reuse of its verified archive for the same commit
- Fixed exponential backtracking in the [Mathlib translator](antt/mathlib/tools/port/link.py) when a clause has braced arguments but no body
- Checked [zlib allocation sizes](rattle/examples/zlib/benchmark/drivers/zlib.c) against the space left in the [benchmark arena](rattle/examples/zlib/benchmark/drivers/main.c)
- Kept the [miniz driver](rattle/examples/zlib/benchmark/drivers/miniz_oxide.rs) state on the calling thread and reset the format flags each time the decoder starts
- Widened the section count before calculating the vDSO image size in [x86-run](x86-model/x86-run/host.c)
- Replaced the import flag dump in the [AnTT cache test](antt/crates/antt/tests/cli_dir_cache.rs) with a message identifying which check failed

## [1.0.0-alpha.0](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.0)

- Added a [Linux x86-64 build](.github/workflows/release.yml) with compiler comparison, a sample program test, license notices and a SHA-256 checksum
- Added [contribution rules](CONTRIBUTING.md), issue forms, pull request checks and [private vulnerability reporting](SECURITY.md)
- Added a [weekly upstream check](.github/workflows/sync.yml) against [Anthropic Rattle](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56)
