# Trust boundaries of the WASM adapter

Build trusted projects with a verified compiler and a matching source tree. Run the compiler, the generator, WABT and the host as ordinary local tools. Keep credentials out of their environment

## Check the imports

| Import | Local boundary | Check |
|---|---|---|
| [MIR generator](vendor/src/) and worker pool | [prepare.sh](prepare.sh) checks the compiler and tree. The generator link uses `--unproved`. [inspect.mjs](inspect.mjs) reads call targets from the module, rejects imported functions in exports and callback slots and checks memory limits | Compare with the interpreter, reject fallback traps and run the [swizzle regression](tests/profile.test.mjs) |
| [MIR reader](vendor/src/main.rs) | Read the foreign names after the two item tables. Require a common type depth and unique IDs within each table across all input files | [Recompute the checksum](tests/vector-access.rt) for malformed payloads and check that the generator writes no module |
| [Vector lowering](vendor/src/vector.rs) | Check each active address before conversion and each index before computing a lane address. An inactive lane may carry an invalid pointer | Run the [MIR cases](tests/vector-access.rt) against the installed generator and check the [sentinel bytes](tests/vector-access.mjs) after each call |
| [Integer arithmetic](../../spec/wasm.spec.md#strict-integer-arithmetic) | A library host must stop on `rattle.abort(6)`, `rattle.abort(7)` and `rattle.abort(8)`. The [proof](proofs/output/src/StrictGuest.antt) covers adding and subtracting a constant in a pure `u32` export | [Check](tests/arithmetic.test.mjs) all 8-bit operand pairs and the boundaries through 128 bits. [Change](tests/pure.test.mjs) the guard or its abort code and require fresh evidence to fail |
| [Signed results](proofs/output/src/CheckedResult.antt) | The finite checker accepts `i32.wrap_i64` on a negative `i64` only inside the [signed check](proofs/output/src/CounterCode.antt). Storing the result requires [exact sign extension](proofs/output/src/CounterInteger.antt). Address conversions keep their own bound | [Change](tests/finite-proof.test.mjs#L969) the source local, the call or the abort code. Keep the engine result and require the decoder to leave the arithmetic unproved |
| [Exact casts](vendor/src/casts.rs) | A library host must stop on `rattle.abort(5)`. The [two export proofs](proofs/output/src/CastExports.antt) assume engine validation and a fresh call frame. The host model preserves the store and earlier events | [Change](tests/casts.test.mjs) the source, ABI, MIR, import, upper bound or abort code. Keep prior output on Node.js, in both browsers and under Preview 1 |
| [Pure exports](proofs/output/src/PureLink.antt) | Read the entire source and ABI, reject duplicate keys and names, resolve all functions in a shared MIR program and check every exported body in the validated module. A call needs a fresh frame and the abort contract. The proof excludes host code and unused helpers | [Change](tests/pure.test.mjs) one source operand, a MIR name, an export slot, a remainder instruction or a host assumption and ask for fresh evidence |
| [Entry layout](proofs/output/src/Layout.antt) | The [section reader](proofs/output/src/Sections.antt) derives the integer Core projection for small entries. The engine validates all sections | Redirect `_start`, change memory limits or rename the credit import and require AnTT to reject each valid module |
| [Core steps](proofs/output/src/Predict.antt) | For small entries, require a legal Core path and prove that every permitted step along it has the same successor. A missing prediction leaves the obligation open | [Reject](tests/entry.test.mjs) a different return value and a step after the final return |
| [Credit instructions](proofs/output/src/Sections.antt) | Decode the local groups, nested blocks, branches, integer operations and calls in both reachable functions. Use the resulting frames for [execution](proofs/output/src/Progress.antt) | [Change](tests/proof.test.mjs) a local type, branch depth, arithmetic operation or the target of the limit call. Each module must pass engine validation and fail the AnTT check |
| [Host contract](proofs/contracts.json) | AnTT fixes the wording and order of the assumptions, the credit ABI and both Echo host files. The [history proof](proofs/output/src/History.antt) assumes a synchronous callback, fixed limits and one commit per request. Review each host implementation separately | [Remove the commit condition](../../.github/scripts/wasm-check.sh) and require a fresh proof to fail |
| [Address fragments](proofs/address.mjs) | The JS reader walks every function body and compares instruction boundaries and opcodes with WABT. Trust their agreement on site selection. AnTT checks the [unique effect](proofs/output/src/MemoryStep.antt) of each selected integer access | Rebuild from source, compare the bundle and [reject changed traps and offsets](tests/address.test.mjs) |
| [Integer decoder](proofs/model/) | The local change exposes `then-check` for the cross-model fixture | Check the selected projects with AnTT without cache |
| [Core rules](proofs/core/) and [output refinement](proofs/output/) | The original target has 32-bit addresses. The application generator narrows checked 64-bit addresses | Keep the constant fixture, address guard and application checks separate |
| [Worker entry](vendor/src/intrinsic.rs) | Check the full index before passing an i32 to the [spawn helper](vendor/src/runtime.rs). The worker uses a typed indirect call | [Compare](tests/vector-access.mjs) indices 7 and 4294967303 with a recording host and check memory on rejection |
| [Shared initialization](proofs/output/src/Initialize.antt) | The inspector checks the worker exports and passive segment lengths. AnTT reads the copy instructions. Assume one fresh page, successful growth and a single initializer call before the first spawn | [Redirect the export](tests/address.test.mjs), change a write destination or length and fill and drain all 32 region slots |
| [Allocator lock](proofs/output/src/Mutex.antt) | Check the four wrapper bodies by index, including their local declarations. Assume an initialized shared memory, exclusive use of the lock word, atomic compare-exchange and store, and release by the owner | [Change](tests/address.test.mjs) the heap cursor, comparison, wait address, release value or wake count and require AnTT to reject the wrapper |
| [Shared stdout](host.mjs) | Each ticket consumes at least one byte of the 1 MiB budget. Only the current owner writes past the published prefix. Progress assumes each owner eventually releases its ticket | Compare [1,024 writes](tests/threads.test.mjs) with their tickets. Interrupt a copy and check that the reader sees only complete writes |
| [Preview 1 declarations](wasi.mjs) | Each signature describes the wasm32 boundary. The runtime controls access to files and environment variables | Compare all 46 signatures with wazero. Run [the same bytes](tests/wasi.test.mjs) with two hosts and with the preopen removed |
| [Host transitions](proofs/output/src/Host.antt) | The [echo proof](proofs/output/src/Echo.antt) pins the source, two application MIR bodies, f64 caller, manifest and binding and assumes the JavaScript host returns its argument without other effects. General host steps still take a table and an effect contract as inputs. Bind both to the installed guest and host before certifying them | [Change](tests/host-step.test.mjs) a declaration, callback argument, exit code, write count or worker ID and require AnTT to reject the step |
| [Simulation bindings](proofs/output/src/Source.antt) | The `u8-entry`, `credit`, `echo`, `pure-u32` and `word-u32` certificates require a simulation and a [MIR lookup proof](proofs/output/src/MirDecoder.antt). The other profiles still depend on unproved step and progress assumptions | Remove the lookup proof from [entry](tests/entry.test.mjs) or [credit](tests/proof.test.mjs). Change a return word or resume a worker with stale memory. AnTT must reject each claim |

The [import history](README.md#upstream-and-local-changes) preserves the donor commits. Compare the generator at import and the local edits separately

```bash
git diff --exit-code eddf48289:src 132e10e21:tools/wasm/vendor/src
git diff 132e10e21 HEAD -- tools/wasm/vendor/src
git diff b91791ecc:wasm-model/src HEAD:tools/wasm/proofs/model/src
```

## Check the host

The default guest has no FFI or WASI grants. Shared memory requires the worker profile. A deadline limits a test run and says nothing about whether an arbitrary program terminates

The [spawn control](tests/threads.test.mjs) probes each slot once. A child can finish after its probe and leave a free slot when the host reports `worker-limit`. The [pool proof](proofs/output/src/ConcurrencySimulation.antt) counts held, sent and started slots once. A failed reservation can increase the atomic counter to 17 without creating a seventeenth child. Delivery can start slot 15 before slot 14. Shutdown discards late messages. The [worker test](tests/worker-run.antt) checks both guest jobs before the earlier slot starts

The [scan](proofs/output/src/WorkerProgress.antt) requires a turn for each runnable caller. The [join](proofs/output/src/WorkerJoin.antt) assumes the child stores its completion flag, the flag stays visible and selected notifications arrive. A fault stops the supervisor even if the parent is asleep. A guest that never releases its flag can leave a join blocked

The [worker pool](host.mjs) serializes writes to the shared output buffer. The supervising thread reads the published length without taking the lock, so it can stop a guest in the middle of a write

The [FFI adapter](tests/ffi/) runs with Node.js privileges. Inspect its source and dependencies before use. A matching signature leaves the implementation, side effects, pointer checks and callback behavior in the host's hands

In the library profile the application controls imports, memory and budgets. Apply the same rules in each embedding. A WASI preopen grants access to the selected directory. Use a fresh directory with only the files required by the guest

For [WASI components](README.md#choose-the-wasi-version) inspect the final interfaces before granting access. The 0.2 adapter can import clocks and files even when the Core guest only prints. The [driver](driver.mjs) checks its digest and uses the guest page allocator for the adapter stack and state. A different adapter needs its own allocation and exit checks

The 0.3 example reads the command arguments into a separate 1 MiB memory and passes only their count to the verified function. Its wrapper and the runtime lie outside the certificate

## Check the evidence

A local build report detects drift. Anyone who can replace the bundle can replace the report. Use the signed release and run `rattle-wasm verify` with a trusted installation. The verifier regenerates the proof obligation from the rebuilt module and never executes a proof supplied by the project

The [claim in Lib.antt](proofs/entry.mjs) imports the final theorem and requires evidence indexed by the exact source, MIR and WASM bytes. The entry check also fixes the return value. The [pure library consumer](proofs/pure.mjs) reads the original `ffi.json` bytes separately from the rebuilt copy. A missing theorem, a hole, an axiom or evidence for a different file fails the check. The certificate records separate digests for the libraries, proof and claim

[Export the proof](README.md#check-the-proof-with-antt) only to a new private directory. The generated inputs may include source, library data and host code. Its project file points to the installed libraries. The [verifier](proofs/project.mjs) checks the selected projects without a cache and allows the native extensions for natural numbers, characters and strings. It rejects additional axioms

The [build receipt](proofs/output/src/Artifact.antt) checks the argument order and requires the original digests to match the rebuild. The local driver supplies the bytes and computes SHA-256. A successful AnTT run on an exported project checks the claims in that project. Use `rattle-wasm verify` to compare them with the current files

The [application check](proofs/output/src/MirLink.antt) reads each function and declaration, verifies the three file checksums and resolves the expected functions. For entry and credit the [foreign names](proofs/output/src/Packed.antt) must match. Checksums detect damaged files. The verifier still compares the inputs with a fresh build

The [call proof](proofs/output/src/MirSource.antt) starts with a tree that lowers to the selected function. Outside these scopes, the parser and the compiler still supply that tree. The compiler assigns the IDs

The [two-argument proof](proofs/output/src/WordLaunch.antt) resolves the method in the linked program. The [test](tests/word-proof.test.mjs) swaps the arguments to addition. The result agrees for every pair, but the changed call no longer matches the original MIR. The proof assumes enough time and stack for each call and a validating engine. The caller must interpret the unsigned result and decide whether wrapping fits the application

The [link proof](proofs/output/src/MirTogether.antt) keeps the selected function and the type depth for every successful link. The [certificate](proofs/output/src/MirPackage.antt) checks all function and declaration payloads, the checksums and the complete link on each run

The driver supplies the file order and verifies the stage inventory. The [installed library check](proofs/output/src/MirInstalled.antt) reconstructs the records, compares the allocator declaration before and after adding the application and rules out a linked definition of the selected host function for credit and Echo. The [call proof](proofs/output/src/InstalledCalls.antt) uses the same application and library bytes

Both passes of the [MIR loader](proofs/output/src/MirBoot.antt) must succeed on x86-64. The [placement](proofs/output/src/MirStartup.antt) reserves at least one 4 KiB block for each application static and rounds larger layouts up to whole blocks. The low 24 bits of each library ID select a 1 MiB slot. These addresses are proposals. The loader rejects invalid alignment, overlaps and failed initializers. The [archive test](tests/mir-libraries.mjs) also decodes individual payloads in batches

The [memory proof](proofs/output/src/InstalledMemory.antt) keeps all library blocks in the MIR world and checks that none have exposed addresses. The application gets the same blocks as in the separate start with the allocator declaration. These calls pass only scalars and leave the library blocks unchanged

For `finite-mir`, a [table of string references](tests/finite-proof.test.mjs#L546) needs types from `core`. The [separate load](proofs/output/src/MirApplication.antt) can use the installed types only after checking that the allocator alone lacks a layout. It starts with empty memory and keeps the original indices for pointers. Both passes must succeed. The blocks must match the application part of the full load

The [guest loader](proofs/output/src/GuestStartup.antt) checks both memory limits, both globals and the absence of data segments. The sparse store and the Core store agree on every initial byte. [Entry](proofs/output/src/EntryLaunch.antt) runs on the decoded Core module. [Pure calls](proofs/output/src/PureLaunch.antt) and [credit](proofs/output/src/CreditLaunch.antt) use their own instruction models with frames from that module

The Core model reserves a slot for each import with an unreachable body. The host contract still supplies the behavior of imported functions

The [memory check](proofs/output/src/InitialMemory.antt) compares the initialized bytes of live blocks after applying the data segments in order. It ignores holes, uninitialized bytes and pointer provenance. The MIR loader checks placement. Agreement on bytes alone cannot justify a later dereference

[Credit](proofs/output/src/LaunchMemory.antt) keeps two private linker records in MIR. AnTT checks their IDs, roles, names, function signatures, slice flags and checksums. Only the allocator block needs a guest address in this example

The [load and store proofs](proofs/output/src/MemoryOps.antt) require a successful MIR access, matching bytes, the correct base address and valid local indices. The MIR pointer must identify the live block. A store preserves disjointness and the bytes in the other blocks. The store proof starts at the guard

The [loop proof](proofs/output/src/LoopInstalled.antt) covers [two programs](tests/divergence.test.mjs). One has an empty loop. The other increments a word using [the installed method](proofs/output/src/WordMethod.antt). Both machines keep running with one thread and unchanged memory. The host can still cut execution short. The proof makes no timing claim

For [four read-only programs](tests/statics.test.mjs), the [execution proof](proofs/output/src/StaticSimulation.antt) starts at the exported entry. It checks every read against the MIR in order and preserves the store at every prefix. The [pointer example](proofs/output/src/StaticInstalled.antt) also checks the seven installed libraries. The [lookup proof](proofs/output/src/StaticIndex.antt) skips a library block only when its ID cannot match the requested static. Other access paths, concurrent writes and arbitrary library data remain open

The [Counter certificate](proofs/counter.mjs) checks the source, both application bodies, format strings and [linked functions](proofs/output/src/CounterLinks.antt). It compares the direct calls with the MIR. A matching name alone cannot establish what a library function does

The [execution proof](proofs/output/src/CounterTrace.antt) assumes a validated module, successful instantiation, enough engine stack and the single-worker [write contract](proofs/output/src/CounterHost.antt). For each growth path, the [linked proof](proofs/output/src/CounterSteps.antt) matches a terminating MIR execution, checks the bytes behind each write and rules out a trap or an unsupported instruction. The engine test instruments a separate copy. The proof uses the original module. Other inputs and hosts remain open

With [`--from-mir`](proofs/finite.mjs) the worker proposes the exit reason, code and stdout. AnTT checks the import slot, the function table, each write and the last instruction against the original guest and linked MIR. It distinguishes a [user abort](README.md#check-a-declined-order) from a return of 1. For [one heap initialization](proofs/output/src/HeapReport.antt) the worker records at most 64 buffers of at most 4 KiB each. AnTT checks the recorded pointers when every allocation succeeds. On a retry it checks the actual address in guest memory. It checks the stream, byte count and contents on every path

Both streams use one output budget. Only stdout reaches the parent. The [proof](proofs/output/src/WorkerPublication.antt) assumes ordered delivery or a shared buffer with the [ticket protocol](proofs/output/src/Output.antt). It covers the visible prefix when the timer fires during a copy. The compiler supplies MIR. Use this scope for one terminating call on a Node.js worker under the [stated limits](../../spec/wasm.spec.md#finite-programs-from-mir). A timeout, an unsupported effect or an exhausted budget during certification leaves the claim unproved

The [Echo certificate](proofs/output/src/EchoProof.antt) pins both host files. It assumes JavaScript returns the same 64 bits synchronously without changing the store. [AnTT](proofs/output/src/EchoExecution.antt) matches each guest step and the one exchange to the linked MIR. The [replay check](tests/echo-proof.test.mjs) rejects any other binding. A successful replay leaves the JavaScript engine and host behavior as assumptions

The [callback checks](tests/foreign.test.mjs) and [Preview 1 checks](tests/preview.test.mjs) use a validating engine, a fixed contract and transfers of up to 4 KiB. They compare the final bytes, call order, replies and memory effects. They leave the host implementations and general translation open

The [release checks](../../.github/scripts/wasm-check.sh) run outside the signing job. The installer checks provenance against the tag revision and validates the cases with code from that revision before activation

The [translation requirements](../../spec/wasm.spec.md#required-for-alpha3) remain open for general programs. Treat the results as scoped evidence
