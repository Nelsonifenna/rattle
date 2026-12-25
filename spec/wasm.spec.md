# WebAssembly for 1.0.0-alpha.3

Build a trusted Rattle program on Linux x86-64 with AVX2 and run the same program in Node.js 24, a browser and a WASI runtime

[Release plan](https://github.com/orgs/ever-guild/projects/4/views/1) · [Delivery board](https://github.com/orgs/ever-guild/projects/4/views/2) · [Proposal](https://github.com/ever-guild/rattle/issues/4)

**Release blocked** · [PR #9](https://github.com/ever-guild/rattle/pull/9) meets four of the [five requirements](#required-for-alpha3) on the experimental candidate

General translation correctness and the final check of all five requirements on one main revision remain open

## Candidate evidence and next decisions

The [untagged build](https://github.com/ever-guild/rattle/actions/runs/51529849966) of [e52c48c01](https://github.com/ever-guild/rattle/commit/e52c48c0110de3ad80f8c31c007236b722026b1d) passed the installed compiler, Tolk and WASM checks. All 41 case records match the [reference run for PR #9](https://github.com/ever-guild/rattle/actions/runs/51523062559/job/159231439166). Repeat the installed checks when the [translation proof](https://github.com/ever-guild/rattle/issues/62) is ready

On 24 December 2026 the [reference run](https://github.com/ever-guild/rattle/actions/runs/51491304931/job/159127672920) for `4347b94ac` used merge ref `19ff53920` and the signed [alpha.2 compiler](https://github.com/ever-guild/rattle/tree/b49407d26f132d3c2dc5433d9f2c59a73d01c19c)

All 26 reference cases, 13 diagnostics and two Counter cases met their expectations with no skips or fallback traps. The [separate checks](https://github.com/ever-guild/rattle/actions/runs/51491304961) passed the installer and skipped the standalone AnTT and Tolk jobs on that revision

The [review changes](https://github.com/ever-guild/rattle/commit/7a33aa0bb6acde563f25bd61f72b78032e2a6d64) add [installed source checks](../tools/wasm/tests/source.test.mjs), [Counter observations](#counter-execution) and [worker reuse](../tools/wasm/tests/threads.test.mjs) while an earlier sender waits

The local archive used Node.js 24.21.0, the same alpha.2 compiler and the [pinned generator](#evidence-from-the-fork-imports). All seven source checks, 39 runtime tests and 71 proof and execution tests passed without skips

The [PR #9 checks](https://github.com/ever-guild/rattle/pull/9/checks) test the merge ref. Changing the [report validator](../tools/wasm/tests/validate-report.mjs) alone selects both WASM and installer checks

The [certificates](../tools/wasm/proofs/certificate.mjs) cover a `u8` literal or a non-overflowing sum of two such literals, the credit library, the [Echo call](#host-calls-in-the-final-module), [single-argument exports](#pure-u32-exports) and [two-argument exports](#two-u32-arguments) under their [host contracts](../tools/wasm/proofs/contracts.json)

Keep `proof: unchecked` on application reports and reject unsupported or stale certificates

The [Counter proof](#counter-execution) covers the installed example. Track [host calls](https://github.com/ever-guild/rattle/issues/60) and [worker progress](https://github.com/ever-guild/rattle/issues/61) separately. The release still needs [trace refinement](https://github.com/ever-guild/rattle/issues/62) for every accepted program

For each change record the tested revision, build inputs, positive run, negative controls, skipped checks and remaining assumptions here and in the PR checklist, [usage guide](../tools/wasm/README.md) and [changelog](../CHANGELOG.md)

Preserve the [pilot measurements](#pilot-on-the-released-compiler) separately

## Candidate commands

Install the [prebuilt tools](../docs/index.md#install-the-release) and follow the [WASM skill](../skills/rattle-wasm/SKILL.md) for a standalone `main.rt`

| Command | Result |
|---|---|
| `rattle-wasm build` | Read a local project and emit a module, its matched JS host and a build report |
| `rattle-wasm build --threads` | Share guest memory across Node.js workers or isolated browser workers |
| `rattle-wasm build --wasi` | Emit `program.wasi.wasm` for a Preview 1 runtime with the declared imports |
| `rattle-wasm build --ffi` | Bind the declarations in `ffi.json` to reviewed functions in `ffi.mjs` |
| `rattle-wasm build --library` | Export the functions named in `ffi.json` for direct calls from a host application |
| `rattle-wasm run` with the matching `--threads` or `--ffi` flag when needed | Check the bundle and its limits before instantiation, run the program and record stdout and the reason it stopped |
| `rattle-wasm check-memory` | Rebuild a generator bundle and check the address fragments found in the emitted bytes |
| `rattle-wasm prove` | Check a supported bundle with AnTT and save the scope and inputs in `.rattle-wasm/certificate.json` |
| `rattle-wasm verify` | Rebuild, regenerate the obligation and compare the fresh evidence with the saved certificate |
| `rattle-wasm verify --emit-antt DIR` | After verification, save the checked AnTT project in a new directory |

Check standalone restrictions against source tokens before compilation

Ignore line comments, nested block comments, lifetimes and quoted contents while passing the original bytes to the compiler

Accept `println!("thread")` and `// env` and reject both `mod x;` and `mod/**/x;`. Keep access to threads, foreign declarations and host calls specific to the selected profile

Keep the adapter under `tools/wasm/` outside the [verified Linux compiler](../rattle/docs/THREAT_MODEL.md) dependency graph

Keep the default Node.js profile single threaded with bounded output and no access to host files, inherited environment, network, FFI or WASI

Record source and tool revisions, flags, input and output digests, applied limits and per-case results separately from proof status

The pilot used [unproved linking](https://github.com/ever-guild/rattle/blob/eddf482896cb6552ec5566c951a60f856d181f8c/scripts/build-with-rattle.sh) and checked no AnTT proofs

Report `proof: unchecked` even when every execution agrees because the WASM translation has no correctness theorem

## Required for alpha.3

The [release workflow](../.github/workflows/release.yml) accepts only the untagged `build` channel on main until all five rows have reproducible evidence for one installed revision

This blocks every tagged release, including a Tolk-only change

| Requirement | PR candidate | Acceptance check |
|---|---|---|
| Browser | Passed | Load the installed bundle over HTTP in Chromium and Firefox, compare stdout and termination with the interpreter and interrupt a runaway guest |
| Threads | Passed | Run the same shared memory program in Node.js and isolated browser workers, check atomics, joins, thread local storage, nested spawns, failure propagation and resource limits |
| WASI | Passed | Run a standalone module in independent Preview 1 runtimes, check stdout, stderr, exit, short writes and denied capabilities without the Rattle JS host |
| Arbitrary FFI | Passed | Link user defined foreign functions without changing the generator for each symbol, exercise scalar and aggregate arguments, pointers, callbacks and indirect calls, reject ABI mismatches and undeclared bindings |
| Translation correctness | Open | Check an AnTT theorem from the semantics of accepted Rattle programs through MIR and lowering to the emitted WASM bytes, including memory, traps, concurrency and host calls |

State the assumptions on the engine, scheduler and each host implementation explicitly

For every host satisfying its declared contracts, show that each observable target trace refines an allowed source trace and preserve progress under the stated scheduling assumptions

Include divergence, return values, output, failure reasons and memory visible to foreign code in the statement

Tie the checked result to the actual compiler, generator, inputs, host contracts and module digest, reject changed artifacts, admitted obligations and missing proofs

The [41 baseline cases](../tools/wasm/tests/results.mjs) cover the default profile only

A passing comparison, a proof of one lowering rule or a proof of the guest program alone leaves the release blocked

## Trace refinement

Use the [MIR machine](../rattle/logic/semantics/machine/src/Machine.antt) as the source of allowed executions. A finite target prefix must have a matching `MayHaveTrace`. A completed execution must have a `MayEnd` with the same outcome and ordered platform events. Check the bytes visible to foreign code at each matched state

The [simulation rules](../tools/wasm/proofs/output/src/Simulation.antt) lift local step proofs to finite paths and construct one consistent MIR run for an infinite path, allowing a silent instruction to take a MIR pause, splitting host operations with several MIR effects into steps, and keeping every live target state paired with a running source state

For progress, show that continuously runnable workers take turns and that atomic reads eventually stop skipping old writes, so a nonterminating target yields a fair nonterminating source run that contradicts source termination

For [the empty loop](../tools/wasm/tests/divergence.test.mjs), check the source, the application and all seven MIR libraries, then follow `_start` into `app::main`. Prove that [every prefix](../tools/wasm/proofs/output/src/LoopTrace.antt) admits another instruction with the same store and no output. Rule out both return and trap. Show that the matching MIR run [takes infinitely many turns](../tools/wasm/proofs/output/src/LoopProgress.antt). A pause must decrease a natural number that only a real MIR step can replenish

Change the branch depth from 0 to 1. The module still validates and now traps. Reject the old proof with the changed bytes. Also reject the source or MIR of a loop that breaks and returns 42

For `let mut n: u32 = 0; loop { n = n.wrapping_add(1); }`, [resolve the method](../tools/wasm/proofs/output/src/MirSelected.antt) through the installed registry. Its symbol, ID and complete body must belong to one linked record. Check [its result](../tools/wasm/proofs/output/src/WordMethod.antt) and [the guest method](../tools/wasm/proofs/output/src/WordCore.antt) for all pairs of `u32` operands

[Follow](../tools/wasm/proofs/output/src/WrappingSchedule.antt) the call, both reservations, the return and the back edge on each iteration. After `6 + 15 × k` instructions, [prove](../tools/wasm/proofs/output/src/WrappingCount.antt) that WASM local 3 and MIR local 1 both hold `k mod 2³²`. Replace addition with subtraction or change the increment to two. All three guests time out without output. The proof must reject both changes

[EntrySimulation](../tools/wasm/proofs/output/src/EntrySimulation.antt) and [CreditSimulation](../tools/wasm/proofs/output/src/CreditSimulation.antt) concretely discharge `Match`, `Rules.advance`, `Rules.finish`, `Rules.active`, Core instruction lifting, finite prefix and ending refinement, non-divergence, and foreign-visible memory preservation for the certified `u8-entry` and `credit` scopes, and [Source](../tools/wasm/proofs/output/src/Source.antt) binds both obligations directly into `EntryEvidence` and `CreditEvidence`

All certificate scopes read the [complete application MIR](../tools/wasm/proofs/output/src/MirLink.antt) and resolve each required function by ID. Its name, written body and meaning at entry must agree with the source proof. [StructuredSource](../tools/wasm/proofs/output/src/StructuredSource.antt) checks the trees built from the parsed source operands. [Prove](../tools/wasm/proofs/output/src/MirSource.antt) that every decoded function lowers back to itself. For any tree that lowers to the selected function, require its evaluation to agree with `enter` for all type arguments, argument values and result types. Include the prologue, witness scopes and resume dispatch

[Memory](../tools/wasm/proofs/output/src/MemorySimulation.antt), [workers](../tools/wasm/proofs/output/src/ConcurrencySimulation.antt) and [FFI](../tools/wasm/proofs/output/src/FfiSimulation.antt) compare the decoded return words with the MIR result. Each worker reads the current shared memory before its next Core step

The [host call model](../tools/wasm/proofs/output/src/Host.antt) reads the call index, checks the declaration and argument widths, and preserves the caller’s stack, locals, labels and continuation. The [section reader](../tools/wasm/proofs/output/src/Sections.antt) resolves function imports by index and reads i32, i64, f32 and f64 signatures. Counter checks all five imports in order. The [import-only fixture](../tools/wasm/tests/host-step.antt) checks f64 argument and result widths

### Host calls in the final module

The [Echo guest](../tools/wasm/tests/echo/) passes 1.0 to JavaScript. The binding returns the same 64 bits, leaves memory untouched and makes no other call. The [archive test](../tools/wasm/tests/echo.test.mjs) compares the source, manifest, binding, argument, reply and exit status

[AnTT](../tools/wasm/proofs/output/src/EchoSource.antt) lowers the caller and adapter, follows both calls in MIR and derives the zero return. The [link check](../tools/wasm/proofs/output/src/CounterLinks.antt) reads the application and all seven library units. Both function bodies must match. A local definition of the foreign symbol fails the check

The [Core proof](../tools/wasm/proofs/output/src/Echo.antt) starts at the exported entry with 130 zeroed pages. Under the identity contract every [execution prefix](../tools/wasm/proofs/output/src/GuestProgress.antt) can finish. Every terminal run makes the same call once, preserves the store and returns zero. An infinite sequence of guest steps is impossible

For `rattle-wasm prove` and `verify`, check the [Echo certificate](../tools/wasm/proofs/output/src/EchoProof.antt) on the installed `--ffi` build. Index the [consumer](../tools/wasm/proofs/echo.mjs) by the original `main.rt`, `ffi.json`, `ffi.mjs`, application MIR, final WASM, seven library files and ordered assumptions. AnTT must derive the link, both MIR loader passes and the guest instance

[Resolve the caller and adapter](../tools/wasm/proofs/output/src/EchoSchedule.antt) in that program. For any synchronous host that returns the original bits without effects, [pair](../tools/wasm/proofs/output/src/EchoExecution.antt) the seven steps before the call, the exchange and the twelve steps after it with MIR transitions. A live source thread may pause to match a silent instruction. At import slot 3, require the exact suspended source frames and the resumption with the original argument

After every [prefix](../tools/wasm/proofs/output/src/ScalarTrace.antt), require the same exchanges in order and a matching source state. Keep the [linker record](../tools/wasm/proofs/output/src/EchoMemory.antt) and the library blocks private. Match the allocator block to guest memory while the source is live. Both machines must return zero

[Reject](../tools/wasm/tests/echo-proof.test.mjs) a different source, binding or declaration and a missing host assumption. Require AnTT to reject the wrong host ID, a changed descriptor or the wrong frame even when the file digests are fresh. This scope assumes the binding implements the identity contract. It covers the installed call with `1.0`. Other FFI programs keep their own proof obligations

On 25 December 2026 the local archive at `b3ac824c0` used Node.js 24.21.0, the [alpha.2 compiler](https://github.com/ever-guild/rattle/tree/b49407d26f132d3c2dc5433d9f2c59a73d01c19c) and generator `460a6146f`. All 41 comparisons passed. `prove` and `verify` agreed on `20 + 22`, Seconds, Credit and Echo. AnTT checked 2,619 declarations in 114 output modules without a cache. The Echo module had SHA-256 `a443dcd34f617b93c5632779f5a4b84ed071a88e799ee7d23858e3c6b76576f6`

For the other examples the [decoder](../tools/wasm/proofs/output/src/HostImage.antt) reads the final import and export sections, the table, globals, memory and function bodies. The [interpreter](../tools/wasm/proofs/output/src/HostRun.antt) runs the reachable integer instructions. Each [checked exchange](../tools/wasm/proofs/output/src/HostDialogue.antt) has one next boundary and cannot run forever before reaching it. An unsupported instruction or exhausted budget gives no proof

| Guest | What AnTT checks |
|---|---|
| [Nested callbacks](../tools/wasm/tests/ffi-nested/) | The host calls `outer`, then `inner`, reads 41 and stores 42. Each return resumes the most recent caller with the current memory. Reversing the table entries changes the trace even when the result stays 42 |
| [Pair](../tools/wasm/tests/ffi/) and [pointer](../tools/wasm/tests/ffi-pointer/) | Check the callback target, both results of the swap, the bytes read at the pointer and the output. A bad pointer or null slot stops the nested call |
| [Two streams](../tools/wasm/tests/wasi-streams.antt) | For every pair of legal counts from 0 to 3 or errors from 1 to 65535, derive the exact calls, committed prefixes and result. Only two counts of 2 produce `ER` on stderr, `ou` on stdout and exit 23 |
| [File access](../tools/wasm/tests/preview.test.mjs) | Read five bytes from `note.txt`, deny access without a preopen or exit 1 if the file is missing. Retry short writes one byte at a time. Stop on zero or an error, even if the diagnostic write also fails |

The [Preview 1 proof](../tools/wasm/proofs/output/src/WasiImage.antt) reads `program.wasi.wasm` after adaptation. It checks the signatures, all five wrapper bodies and both sides of each guard. For every caller and post-call store with a readable count, the [write continuation](../tools/wasm/proofs/output/src/WasiReturn.antt) returns the reported count, traps if it exceeds the request and returns −1 for any nonzero 16-bit errno without reading the count

The [file contract](../tools/wasm/proofs/output/src/Preview.antt) grants both growth requests and fixes the arguments, environment, clock, random bytes and file contents. The checked file runs cover specific reply sequences. The [Node.js and wazero checks](../tools/wasm/tests/wasi.test.mjs) run separately. The proofs assume a validating engine and the declared host behavior. They do not prove the host implementations or issue a CLI certificate

At [a188031f8](https://github.com/ever-guild/rattle/commit/a188031f878cd1f3d1089b992a9369ad660f58dd) the local archive used Node.js 24.21.0 with the compiler, generator and libraries from the [untagged build](https://github.com/ever-guild/rattle/actions/runs/51529849966). AnTT checked 1,679 declarations in 57 output modules without a cache. All 41 case records matched with no skips. The [negative checks](../tools/wasm/tests/foreign.test.mjs) change a signature, slot, payload, memory write, reply or final file while keeping the module valid

### Local transition rules

| Modeled operation | What determines the successor |
|---|---|
| Abort and refused allocation | The abort code selects the kind. The allocator must run and return zero with the same store |
| Preview 1 exit and single-buffer write | The exit argument determines the terminal event. A successful write requires access and stores the reported count at offset 8 |
| Foreign call and tail callback | The full declaration, host permission, checked memory patch, appended events and callback table slot determine the return or callback frame |
| Shared execution | An enabled worker may print, spawn, release a lock with an aligned i32 store or return from a mismatched wait. Supervisor stops are separate from guest returns |

The [pool model](../tools/wasm/proofs/output/src/ConcurrencySimulation.antt) scans child slots in ascending order. In a stable pool a spawn reuses the first idle child before allocating another. The child keeps its globals, reads current shared memory and receives the argument reconstructed from two 32-bit words. Reuse preserves pool size

The [host](../tools/wasm/host.mjs) probes each slot once. If a child finishes just after its probe, the caller continues at the next slot. After 16 misses, a reservation that returns 16 stops the run with `worker-limit` even if an earlier slot has become idle. The [Node tests](../tools/wasm/tests/threads.test.mjs) reproduce this schedule, successful reuse and exhaustion with all children busy

[AnTT](../tools/wasm/proofs/output/src/ConcurrencySimulation.antt) uses the same scan history for reuse, allocation and exhaustion. Each pending call keeps its cursor. A second call can interrupt the first, reserve slot 15 and send its job before the worker starts. The first call then reads 16 and stops. The counter reaches 17, while the pool still has 15 children and one queued job. The capacity proof counts each slot once from reservation through startup

The [witnesses](../tools/wasm/tests/host-step.antt) separate reservation, send and delivery. A can reserve 14 and pause. B can then reserve 15, send its job and start before A sends. With 15 children, A reserves the last slot and B reaches the limit before A sends. The closed supervisor discards the delayed message

The model holds a child that started out of order in its slot until earlier slots join the worker list. It does not model guest instructions in that interval. Child completions use current shared memory and project to worker steps. Arbitrary interleavings, competing claims on an idle slot, blocking waits, notification delivery, joins and fair scheduling remain open

In the [host test](../tools/wasm/tests/threads.test.mjs) A reserves slot 14 and waits. Slot 15 runs B with entry 66, becomes idle and runs C with entry 67 before A sends. The guest stores each entry atomically at address 16 and writes its first byte to stdout

Five repeated runs observed 16 reserved slots, an unpublished slot 14, an idle slot 15, memory word 4 equal to 67 and stdout `BC`. Reusing slot 15 caused no extra send or limit stop. A sent once for slot 14 after release

The [worker model](../tools/wasm/proofs/output/src/ConcurrencySimulation.antt) still needs an executable state per started slot, independent of collection. Prove single execution, preserve memory and output on collection and reject duplicate dispatch, a lost or repeated byte, stale state and an unjustified limit stop

Keep shutdown and late delivery separate and state the fairness assumptions for claims, waits, notifications and joins

To certify these profiles and [WASI Preview 1](../tools/wasm/proofs/output/src/WasiSimulation.antt), supply the step, completion and progress proofs for the emitted instructions and host effects. The worker theorem also requires a scheduling argument. These obligations remain open

Whole-program lowering across arbitrary Rattle crates, linked standard libraries, floating-point and SIMD instructions, coroutines, trait witness tables, and verification of the Rust compiler front end and generator binaries remain open, so keep `proof: unchecked` and publication blocked until those premises are discharged

## Source and progress checks

Read the exact bytes of `main.rt`, `program.rtm` and `program.wasm` into one [AnTT statement](../tools/wasm/proofs/output/src/Source.antt). For a decimal `u8` literal or a strict sum of two literals, check the operands as well as the result. Replacing `20 + 22` with `21 + 21` must break the proof for the original MIR

For a small entry, use the [Core step relation](../tools/wasm/proofs/core/src/Machine.antt) for all paths from the exported function. Each [predicted step](../tools/wasm/proofs/output/src/Predict.antt) must exist in the relation. Every legal transition from that state must reach the same successor. Leave instructions without a prediction outside this proof. For example, the engine can refuse a memory growth request

After any prefix, [prove](../tools/wasm/proofs/output/src/Must.antt) that the store is unchanged and that execution can finish. Exclude faults, infinite paths and a stop before the return. For any instruction budget, every completed invocation must return the certified byte and preserve the original store. Reject an extra step after the return

For credit, read the declarations, query, guards and returns. Evaluate the guards from left to right. When the balance exceeds the limit, return it before subtracting. When the amount exceeds the remaining room, return the balance before adding. For all unsigned 64-bit inputs, relate the parsed rule to the same query and balance in the MIR and WASM models

For a finite sequence of deposits with fixed limits, [carry the balance map](../tools/wasm/proofs/output/src/History.antt) across calls. Require progress from the decoded instructions, a matching MIR execution and an unchanged balance for every other account at each step. Preserve the unsigned range across all commits. Check the four returns `60, 60, 100, 0` and both final balances from the example

Check the exported theorem in a separate AnTT module. Index the evidence type by the three byte strings and the ordered host assumptions. For credit, also require the import and export names, parameter types and result types. Drop the commit obligation from the installed contract and require a fresh proof to fail even without a saved certificate. Replacing the result with an axiom or leaving only valid intermediate lemmas must fail. Change the source whitespace, MIR checksum, WASM name data and expected return separately and reject the previous evidence

Read the callback table and the mutable i32 stack and heap cursors from the module. Check the initial values and carry the globals into the Core projection. Reject a different table size, a shifted stack address and a negative initializer

Decode the local declarations and instruction sequences of `credit` and its limit wrapper from their length-delimited bodies. Match each `else` and `end` with its enclosing construct. Consume each body in full. Initialize the entry frame and the callback transition from the decoded pair. Require the progress theorem for this pair in the certificate

Reject a changed local type, branch depth, subtraction or call target in AnTT even when the engine validates the changed module

The [instruction proof](../tools/wasm/proofs/output/src/Progress.antt) must cover every prefix, including the call into the limit wrapper and the return to credit. The call history is empty or contains the requested account once. Each reachable state can finish. A state with no successor must be the specified return. Rule out infinite instruction paths under the synchronous host contract

These checks use a restricted source grammar and the two decoded credit bodies. They leave the full compiler front end, other instruction sequences, asynchronous hosts and worker scheduling open

## Runtime contracts and evidence

Use the Rattle MIR semantics for the Linux x86-64 target and the WASM instructions of the emitted module. Compare the ordered output bytes, host calls and effects on shared or foreign-visible memory. Observe a return value, an abort, a trap or divergence. Keep timeout, worker exhaustion and output exhaustion separate from guest failures

Assume a conforming engine, successful instantiation and enough resources for each claimed execution. A bounded run cannot establish divergence. A progress proof needs weak fairness for runnable workers, eventual delivery of notifications and completion of each permitted host call

| Profile | Contract | Evidence on the alpha.2 compiler |
|---|---|---|
| Node.js and browser | The host supplies only inspected imports and enforces the declared memory, time and output limits | Counter, repeated writes and timeout in Chromium and Firefox |
| Packet sequence | Each call starts in a fresh frame with two unsigned 32-bit values | [Follow both frames](#two-u32-arguments) and return the result modulo 2³² without changing the store |
| Workers | All workers see one shared memory and follow WASM atomic ordering. Browser workers require cross-origin isolation | One depth-600 module in Node.js and both browsers, nested joins, child abort and the worker limit. Keep depth 6,000 in Node.js |
| Preview 1 | Each runtime grants the declared descriptors, preopens, arguments and environment. Model short writes and errors as host responses | Node WASI and wazero read the same modules with and without a preopen. Both write two of three bytes to each stream and exit 23 |
| JS FFI | The trusted adapter implements exactly the declared functions. Describe its allowed effects on guest memory, callbacks and host state for each program | [Scalar and aggregate calls](../tools/wasm/tests/ffi/), checked data pointers and indirect calls. No general native ABI or proof of arbitrary adapters |
| Pure library | Start each call in a fresh frame and stop on a lossy cast | AnTT checks each [export](#pure-u32-exports). The host supplies the input bits and interprets the returned word |
| Credit library | The host owns the balance and commits the return value once. The limit query terminates without re-entry or memory effects | The same credit module runs in five hosts. The theorem covers the guest under the [credit contract](../tools/wasm/proofs/contracts.json) |

Before reserving a worker stack, check the full 64-bit entry index. Forward the checked i32 value and the original argument to the host. In the [MIR regression](../tools/wasm/tests/vector-access.mjs), forward index 7 once and trap on 4294967303 without a host call or a change to linear memory. The indirect call still checks the table slot and function type

Check the [allocator lock](../tools/wasm/proofs/output/src/Mutex.antt) in the installed thread diagnostic. Read code bodies 0, 1, 13 and 14 by index. Check the local declarations, compare-exchange, wait loop, protected instructions, release store, notification and return. Require the same aligned address in all four helpers

Require the worker and initializer exports to point to bodies 16 and 17 with their declared signatures. Reject active data segments. For one fresh page and successful growth, [decode the initializer](../tools/wasm/proofs/output/src/Initialize.antt) including its page counts, memory index, segment indices, source offsets, copy lengths and drops. Read the actual heap cursor bytes from the first passive segment. Prove that the little-endian word equals the end of grown memory. For any contents of the remaining segments, prove that the lock and count start at zero and the writes fit in the requested memory

Start with a zeroed lock. Assume that only the protocol writes this word, compare-exchange and store are atomic and only a holder releases it. Prove that at most one worker holds the lock after every finite interleaving. Match each release to the worker that acquired the lock. For region indices below 32, keep the four-byte slot inside the reserved array. Prove that every completed [region operation](../tools/wasm/proofs/output/src/Regions.antt) preserves this bound and the last-in, first-out order in the serialized model. Test the actual wrappers on empty, full and drained stacks. The proof leaves the page allocator calls, general worker scheduling and worker failure open

Check [concurrent stdout](../tools/wasm/tests/threads.test.mjs) with distinguishable writes from four workers. Preserve each worker’s order, keep every write intact and return only the completed prefix if the host stops during a copy

Issue a ticket after reserving the output budget for a nonempty stdout write. Publish its length after the last byte and wake all waiters on handoff. The reader may load the length before another worker starts a copy

The [queue proof](../tools/wasm/proofs/output/src/Output.antt) relates each published prefix to the ordered write requests and replies. The prefix stays readable across later copies and publications. If every earlier owner releases its ticket, each waiting writer gets a turn. Check the first four writes against the observed bytes and reject a one-byte edit

The model assumes atomic handoff, stable input bytes and successful copies. It allows a stop during a copy. It leaves the JS memory model, recovery after a failed copy, stderr and the full MIR thread schedule open

The [case validator](../tools/wasm/tests/results.mjs) checks the source, outcomes and output against the pilot and independent expectations. Packaging, attestation and installation use the same validator and compare the reported tools and limits with the archive

## One module for five hosts

Copy [credit](../tools/wasm/examples/credit/) from the installed `wasm/examples/` directory. Build it once, check its digest before each run and call it from JavaScript, Go, Rust, Swift and C++ on Linux x86-64

Keep account limits and balances in the host, apply the deposit rule inside the module and check the balances `60, 60, 100, 0` in every host

Check both directions of the ABI, reject a changed import or export signature and reject undeclared imports

The [AnTT model](../tools/wasm/proofs/src/Credit.antt) relates the unsigned guard to a comparison of the unbounded sum with the limit

The [credit theorem](../tools/wasm/proofs/src/Deposit.antt) checks a fixed module layout, encodes the two reachable bodies and proves existence and uniqueness of the account query and returned balance in a restricted instruction model

The [MIR refinement](../tools/wasm/proofs/output/src/Deposit.antt) uses Rattle’s `run_function` on `app::credit` and its `app::limit` wrapper. For every unsigned 64-bit account, balance, amount and limit, it constructs an execution and shows that every completed run in the instruction model matches the MIR query and return value. The [verifier](../tools/wasm/proofs/deposit.mjs) also compares seven calls with a live instance, including two at the u64 boundary

The [settlement proof](../tools/wasm/proofs/output/src/Deposit.antt) constructs a MIR machine execution through the foreign call and its reply for each completed run in the instruction model. Applying the returned value once to the balance map sets the selected account to the specified balance and leaves every other account unchanged

The verifier pins the source, ABI and MIR listing. [AnTT](../tools/wasm/proofs/output/src/Packed.antt) reads the complete `program.rtm`, checks both table boundaries and the foreign names, and finds the functions used by the machine proof by ID. The credit check covers `app::limit` and `app::credit`. The entry check covers `app::main`. Reject a different foreign symbol or summand even when the WASM bytes match

The [generator](../tools/wasm/vendor/src/main.rs) must read the foreign list and consume the full payload. Reject a duplicate function or declaration ID across input files, inconsistent type depth, a truncated list or extra bytes. Exercise these checks with valid file checksums

## MIR files and function calls

The [file reader](../tools/wasm/proofs/output/src/MirFile.antt) checks the version block, compilation limits and unit against their checksums. Re-encoding must recover every byte. Decode the [functions](../tools/wasm/proofs/output/src/MirRead.antt) and [declarations](../tools/wasm/proofs/output/src/MirDeclaration.antt) before using any ID. Distinguish a coroutine’s written body from the function run on resume. Preserve the order of static initializers

[Link](../tools/wasm/proofs/output/src/MirLink.antt) only files with the same compiler, versions and type depth. Construct the MIR program from those files and the supplied target, Any trait and host calls. [Test](../tools/wasm/tests/mir.test.mjs) duplicate IDs across files, a change in type depth and an invalid unused function with fresh checksums. Check every [library payload](../tools/wasm/tests/mir-libraries.mjs) in AnTT without cache

## Check the installed libraries

Read `core`, `os`, `access`, `global`, `alloc`, `heap` and `std` in the [same file order](../tools/wasm/driver.mjs) as the generator and interpreter. Use the same application MIR as the call proof. Check the stage inventory first

For every certificate, [read the seven tables](../tools/wasm/proofs/output/src/MirLibraries.antt) in AnTT. Check each header against the application, the record counts and the length of every name and body. Preserve trailing zeroes. Reject duplicate IDs within each table. [Prove](../tools/wasm/proofs/output/src/MirIndex.antt) that an indexed lookup agrees with a linear scan

[Recover the records](../tools/wasm/proofs/output/src/MirExpanded.antt) from the packed inputs in file order. [Check](../tools/wasm/proofs/output/src/MirArchive.antt) the header, payloads and checksum of each file. Require the complete [link](../tools/wasm/proofs/output/src/MirPackage.antt) to succeed. [Prove](../tools/wasm/proofs/output/src/MirColumns.antt) that both readers agree on function bodies by ID, function IDs by name and declaration names and bodies by ID

Require the [allocator name and body](../tools/wasm/proofs/output/src/MirInstalled.antt) to match the startup witness before and after adding the application. For credit and Echo, derive from the tables that no function takes the selected host ID

[Check each call](../tools/wasm/proofs/output/src/InstalledCalls.antt) against the same application and library bytes. Derive the linked program and its initial memory in AnTT. Run the decoded entry, both credit frames, the [Echo caller and adapter](../tools/wasm/proofs/output/src/EchoProof.antt) or every pure export. Record the digest of the [library check](../tools/wasm/proofs/libraries.mjs) in `certificate.json` and repeat it on replay

[Reject](../tools/wasm/tests/mir.test.mjs) a different file order, compiler header, allocator name or body, a host query ID already used by `os` and a missing query check. Reject a [proof for another application](../tools/wasm/tests/entry.test.mjs) even when both return 42

Give an unused library a bad checksum. Empty one function body and one declaration body separately and recompute each checksum. Require AnTT to reject all three changes

## Start a linked program

For entry, credit, Echo, `pure-u32` and `word-u32`, [prove](../tools/wasm/proofs/output/src/MirTogether.antt) that every successful link keeps the selected function and the application’s type depth. Allow libraries before and after the application. Check the installed depth of 128 in the application itself. For credit, check that the host owns the query ID

Run both passes of the [MIR loader](../rattle/logic/semantics/machine/src/Statics.antt) on x86-64. [Load](../tools/wasm/proofs/output/src/MirBoot.antt) all seven libraries and the application. Start separately with the [application and allocator type](../tools/wasm/proofs/output/src/MirStartup.antt). [Prove](../tools/wasm/proofs/output/src/MirBlocks.antt) that the application gets the same blocks in the same order, including their contents and permissions

The installed libraries contribute 1,810 blocks. The sum and the time conversions add one each. Echo adds two blocks and credit adds three. Give two library statics distinct IDs that select the same address. Require the link to succeed and the load to fail. Reject an empty substitute for the loaded memory and evidence that omits the start

For every successful link and placement on the installed target, [start the simulation](../tools/wasm/proofs/output/src/MirInitial.antt) in the world that the loader produced. Preserve the MIR memory at every live prefix. A halted state has no world. Check the guest’s visible bytes separately. Credit requires a synchronous reply for the declared limit query. Echo requires the same bits on return

[Instantiate the guest](../tools/wasm/proofs/output/src/GuestStartup.antt) from the module bytes. Check both globals, 130 initial pages, a maximum of 4,096 pages and no data segments. Prove that the Core store and the sparse store agree on every initial byte

- [Entry](../tools/wasm/proofs/output/src/EntryLaunch.antt) must run from that Core store. Require the projected module to equal the decoded module
- [Echo](../tools/wasm/proofs/output/src/EchoExecution.antt) must reach import slot 3 through the decoded caller and adapter. Reuse the original store after the call
- For [each pure export](../tools/wasm/proofs/output/src/PureLaunch.antt), derive the first frame from the function index, signature, locals and body. Cover the first call and calls with existing memory
- For [credit](../tools/wasm/proofs/output/src/CreditLaunch.antt), read slots 16 and 17 from the same module. Require both frames to match the execution proof

Keep imported functions in their original slots. The host contracts describe what those functions do. Reject a change to either memory limit even if the engine accepts the module

The front end, ID assignment, host transaction and engine remain trusted. The [archive test](../tools/wasm/tests/mir-libraries.mjs) also decodes every library payload in batches, independently of the certificate

## Match the initial memory

Run the [MIR loader and the Core loader](../tools/wasm/proofs/output/src/StaticImage.antt) on the proposed placement. Start with zeroed pages and apply active segments in order. A later write wins at the addresses it covers. Reject a segment past the end of memory

Prove both directions of the [byte check](../tools/wasm/proofs/output/src/InitialMemory.antt). Both loaders must succeed. Every live MIR block must fit in the guest and in the wasm32 address range. Compare every initialized byte in the block with linear memory. Skip holes and uninitialized bytes. Prove the same relation for every valid instantiation of that module

Keep the [library blocks](../tools/wasm/proofs/output/src/InstalledMemory.antt) in the MIR world. Check that the loader exposes none of their addresses. For every certificate, [match the allocator block](../tools/wasm/proofs/output/src/LaunchMemory.antt) at startup and at every live prefix. A pure call must take the same steps for any choice of bytes to observe. For credit, also check both [read-only linker records](../tools/wasm/proofs/output/src/Crossings.antt) against the import and export. For Echo, check the single import record. Change the C symbol, recompute both checksums and require the credit certificate to fail

The [installed tests](../tools/wasm/tests/statics.test.mjs) load a word, two adjacent values, an array and a pointer to another static. Change one byte in each guest. Require the engine to accept the edit, the return value to change and AnTT to reject the proposed placement. Also reject an omitted, moved or overlapping block

## Load and store integers

[Derive disjointness](../tools/wasm/proofs/output/src/MemoryOwned.antt) from a successful MIR load of the program. Require every [memory access](../tools/wasm/proofs/output/src/MemoryAccess.antt) to stay inside the live part of the block named by its pointer. Keep the MIR alignment and write permission checks

Given a successful MIR access and matching memory, [run the guard](../tools/wasm/proofs/output/src/MemoryOps.antt) with the original 64-bit address. Check the temporary locals and add the instruction offset. A [load](../tools/wasm/proofs/output/src/MemoryRead.antt) must return the same integer after sign or zero extension. A [store](../tools/wasm/proofs/output/src/MemoryWrite.antt) must write the same low bytes, preserve all other live blocks and keep the blocks disjoint

For all six [reads of static data](../tools/wasm/proofs/output/src/StaticLoad.antt), check the function index and the complete suffix from the guard to the end of the body. Derive the value from the named MIR block. Reject a shifted instruction, a different result and the wrong block

[Write](../tools/wasm/tests/guarded-store.antt) 65534 at offset one and read it back with `i64.load16_s`. Require −2 and the original byte in the neighboring block. Reject a write to a read-only block, an unaligned MIR access that requires two-byte alignment, a read across a hole and a pointer into the wrong block

### Follow the reads from the entry point

For all four [static programs](../tools/wasm/tests/statics.test.mjs), call the exported `_start` and follow each instruction through `app::main` and back. Check the function signatures, locals and body bytes. [Derive the stack](../tools/wasm/proofs/output/src/StaticRun.antt) at each guard from the preceding instructions. For every valid initial store, prove that all paths return the same byte and preserve the store

[Pair each load](../tools/wasm/proofs/output/src/StaticSimulation.antt) with the corresponding MIR request. Check the block, address, width, value and order. The pair returns 42 even with the two source reads reversed. Require the original proof to fail on the reversed MIR. Change the array index before the guard or replace the result after it. In both cases the guard still passes and the execution proof must fail

[Link the pointer example](../tools/wasm/tests/static-pointer.antt) with the seven installed MIR libraries. [Check both loader passes](../tools/wasm/proofs/output/src/StaticInstalled.antt). The pointer in block 1,811 names block 1,810. Both reads must agree with the WASM bytes at every valid instantiation. Reusing the standalone IDs 1 and 0 still computes 42. Prove that the first lookup in the linked program rules those IDs out

These are execution tests. The store proof still starts at the guard. Reaching arbitrary loads and stores, including accesses to library data, and proving progress for every accepted program remain open

## Check the certificate independently

Use the [same receipt](../tools/wasm/proofs/output/src/Artifact.antt) for entry, credit, Echo and both arithmetic library profiles. Select the theorem from the program, its declarations and the host contract. Derive the generator export list from that theorem

Read the original inputs and the rebuilt files separately. Compare the [argument vectors](../tools/wasm/proofs/output/src/BuildRecipe.antt), including the order of interfaces, the stack limit and all seven MIR inputs. Replace only the installation directory with `stage/` in recorded arguments. Include SHA-256 for the tools, support files, host contract, source, ABI, MIR, module, report and runtime files used by the profile. The driver reads and hashes files. AnTT checks the file list, the 32 bytes of each digest and their agreement

Regenerate and check all three [application modules](../tools/wasm/proofs/project.mjs) without a cache. Refuse an axiom in a mounted project, a hole, a missing theorem or a change to any module. Save their digests in the certificate. Export the checked project only after the certificate matches byte for byte

[Recheck the project](../tools/wasm/README.md#check-the-proof-with-antt) with the installed AnTT alone. [Change](../tools/wasm/tests/word-proof.test.mjs) one interface, the stack limit, the export order, a library path or a digest. Require each change to fail and keep an existing review directory intact. The proof covers the selected theorem under its host assumptions. It leaves the general translation verdict open

## Two u32 arguments

The [packet example](../tools/wasm/README.md#track-a-packet-sequence-across-zero) advances a sequence number by six, from 4294967294 to 4. Require the `word-u32` certificate to cover every pair of unsigned 32-bit values and every export in the same library

[Read the source](../tools/wasm/proofs/output/src/WordSource.antt) through the empty `fn main() {}` and the [whole manifest](../tools/wasm/examples/sequence/ffi.json) in source order. Each public function takes two distinct `u32` parameters and returns `u32`. The first parameter calls `wrapping_add`, `wrapping_sub` or `wrapping_mul` with the second. Reject a second use of the first parameter or a swapped pair even for a commutative operation

[Resolve the public name](../tools/wasm/proofs/output/src/WordLink.antt) once in the application and require the body that lowers from the source. Follow the first [matching export](../tools/wasm/proofs/output/src/CoreLookup.antt). Read the [call index](../tools/wasm/proofs/output/src/IndexBytes.antt) as an unsigned LEB128 value. Check both signatures, local declarations and instruction sequences. Find the method by name, ID and body in the [installed program](../tools/wasm/proofs/output/src/WordLaunch.antt). Require the [same record](../tools/wasm/proofs/output/src/WordMethod.antt) in `core.rtm`

For each store that instantiates the module, [follow the caller and callee](../tools/wasm/proofs/output/src/WordSimulation.antt) from the exported call through both returns. Match every prefix, preserve memory and require progress to the same unsigned result modulo 2³² with no events. Assume engine validation, a fresh frame, enough stack and time. Keep `proof: unchecked` on the build

[Move the methods](../tools/wasm/tests/word-proof.test.mjs) beyond index 127 and require the same result. Reject an old certificate for the new bytes. Reject a change to the arguments, method, contract, ABI, MIR or guest instruction even with a fresh proof

## Pure u32 exports

The [seconds example](../tools/wasm/examples/seconds/) converts 125 seconds to two minutes and five seconds. The `pure-u32` certificate covers each export for every input in the unsigned 32-bit range

Read all of [the source and ABI](../tools/wasm/proofs/output/src/PureSource.antt). Accept one or more public functions with distinct names, a single `u32` parameter and an expression from the [supported set](../tools/wasm/README.md#check-your-own-u32-exports), followed by an empty `fn main() {}`. Bind the operand to the declared parameter. Check integer literals in decimal and require positive divisors. Use the default dialect. Require an empty list of application imports and one `i32` parameter and result for each export in source order

[Resolve](../tools/wasm/proofs/output/src/PureLink.antt) each qualified name once in the application MIR. Require unique IDs, resolve every invocation in the same MIR program and compare the lowered tree with the complete encoded function. Check all three runtime imports and the whole export table. Follow each function index through the type and code sections and require the decoded locals and instructions

For all inputs, [enter the MIR function](../tools/wasm/proofs/output/src/PureCall.antt) and [follow the guest](../tools/wasm/proofs/output/src/PureGuest.antt) from a fresh call frame. Match every prefix, preserve the store and prove progress to the same return or cast failure. Exclude an infinite target execution. For a lossy cast, require the [host](../tools/wasm/proofs/contracts.json) to stop on `rattle.abort(5)` with no further effect

The [consumer](../tools/wasm/proofs/pure.mjs) indexes the theorem by the original source, raw manifest, MIR, WASM, ordered assumptions and export count. The producer uses the separate rebuild. [Reject](../tools/wasm/tests/pure.test.mjs) an unsupported function, a duplicate JSON key, a changed operand, a second name for the wrong slot, a different MIR record, a changed instruction or a weaker contract. Preserve `proof: unchecked` on the build

This proof assumes engine validation and enough stack and time to finish. It covers the exported calls under the stated contract. Runtime helpers outside those calls, the host implementation and the compiler binaries remain outside the theorem

The [installed check](https://github.com/ever-guild/rattle/commit/5feaf59bafee8b964b2715b93688210bdd108454) used the signed alpha.2 compiler, the [exact cast generator](https://github.com/ever-guild/rattle/commit/f30a592eb13a91376a382badc7a399c9788ed728) and Node.js 24.21.0. AnTT checked 1,649 declarations in 55 output modules without a cache. All four library tests and 41 application comparisons passed without skips. The separate `u8-entry` and `credit` certificates still replayed

## Exact numeric casts

The [byte example](../tools/wasm/tests/casts/loss.rt) prints `before` and stops when `256u32` cannot fit in a `u8`. The interpreter reports `LossyCast`. Node.js and both browsers report `lossy-cast` with code 1. The Preview 1 adapter calls `proc_exit(1)`. The [Rust dialect](../tools/wasm/tests/casts.test.mjs) keeps the low byte and returns 0

The [generator](https://github.com/ever-guild/rattle/commit/f30a592eb13a91376a382badc7a399c9788ed728) checks both words of a 128-bit input. Rattle requires every integer up to the input’s magnitude to fit exactly in the float. That includes 2²⁴ for `f32` and 2⁵³ for `f64`. An integer two above either limit still fits, but its neighbor does not, so the cast fails. A float converted to an integer and back must keep its bits. Negative zero, NaN and fractional inputs fail that check

The [proof](https://github.com/ever-guild/rattle/commit/9f0afa5c08dc86689cbdb816d4ad1b49e0e1a14b) checks the [source](../tools/wasm/tests/casts/main.rt), [manifest](../tools/wasm/tests/casts/ffi.json), MIR bodies, imports, export indices, signatures, locals and instructions. For every `u32` input, `byte` returns the input through 255 and `signed` through 2147483647. Larger inputs reach `rattle.abort(5)` and the MIR machine faults

The [simulation](../tools/wasm/proofs/output/src/PureSimulation.antt) follows every prefix of a deterministic call without visible effects. It preserves any observation of the initial store, establishes the same outcome on the MIR machine and excludes infinite guest paths. The two exports need engine validation, a fresh frame and the [abort contract](../tools/wasm/proofs/output/src/MemorySimulation.antt). Separate tests check integer bounds and selected float conversions. Keep `proof: unchecked` on application reports

On the signed alpha.2 compiler, Node.js 24.21.0 and the unpacked Linux archive, 428 boundary cases covered all 100 integer pairs. Chromium and Firefox kept the first line. Node.js and wazero did the same under Preview 1. The 41 application comparisons passed without skips or fallback traps

| Input | SHA-256 |
|---|---|
| Generator | `460a6146f54b6aaf457a97512022e0a467e1de5919bed8c80c1dc99af228986b` |
| Two-export MIR | `bfba3f46410eafb9d0a91f391dc5034f569c1bea7bf88c1190b22d626d5cc3df` |
| Two-export WASM | `0ddb6bba760c077242276a3b1426ec7a69a7805f41b635273de249ed4a054f12` |
| Counter WASM | `b6124b123a3fb1e182b20703958664342f4993c296eb2d21c224051754573d60` |

The guards change the size of the linked Counter code. Read the size from the module, check all 587 body frames and reject a missing byte. The [earlier measurements](#counter-execution) retain the generator and module digests from that review

## Address conversion and integer memory operations

Run [check-memory](../tools/wasm/README.md#check-address-conversions) on the installed Counter before WASI conversion. Reject a changed bundle, a missing trap in a selected sequence or an offset that disagrees with the instruction bytes

Walk each function body in the validated module independently of WABT. Skip local declarations and instruction immediates, including variable-length indices and branch tables. Compare each opcode and byte offset with the listing. Reject missing, duplicate and displaced instructions, even if a constant contains the expected opcode

For every selected guard, [AnTT](../tools/wasm/proofs/output/src/Address.antt) must construct a Core path for any continuation and valid scratch slots. Require the same successor for every allowed step in the fragment. Every maximal execution must reach its boundary. Preserve an address that fits in 32 bits and trap with the original store otherwise

Decode [memory arguments](../tools/wasm/proofs/output/src/MemoryStep.antt) from the bytes and add the offset without truncating the effective address. Check the last byte against the memory size. For an out-of-bounds store, rule out a partial write and any other outcome. Check a signed 16-bit load after a successful store and reject an unsigned result

For every integer access identified by WABT, check the exact opcode, alignment and offset from the instruction bytes. Start with the operands on the stack. For accesses adjacent to a recognized guard, also check the intervening local indices and execution from the original 64-bit address. Construct the resulting stack or memory for an in-bounds access and a trap for an out-of-bounds access. Relate unsigned reads and integer writes to Rattle bytes without provenance

Report static counts separately for guards, loads, stores and other integer accesses. Leave the program unchecked. The proof assumes instruction boundaries and local availability. It does not establish allocation validity, reachability from the entry point or agreement across threads

Run [vector access tests](../tools/wasm/tests/vector-access.mjs) on the installed generator. For gather, scatter and contiguous masked accesses, trap on active addresses above the wasm32 range and skip inactive addresses. Check that the low address keeps its original bytes. For dynamic gets, sets and shuffles, accept the last valid index and reject both the first invalid index and a wide index with valid low bits

## Evidence from the fork imports

Preserve each selected upstream revision as the second parent of its import. Use a merge commit or a fast-forward for [PR #9](https://github.com/ever-guild/rattle/pull/9) and check ancestry on main after the merge

| Author and selected files | Import | Second parent |
|---|---|---|
| mikamika06, [MIR generator and diagnostics](../tools/wasm/vendor/) | [bdd7d02fa](https://github.com/ever-guild/rattle/commit/bdd7d02fa7ee17de8c3611a5136d5cec2940840e) | [eddf48289](https://github.com/ever-guild/rattle/tree/eddf482896cb6552ec5566c951a60f856d181f8c) |
| Gordon Smith, [integer machine](../tools/wasm/proofs/model/) | [3405f6d78](https://github.com/ever-guild/rattle/commit/3405f6d78f0adf810e40801e660559f1fffe89d4) | [b91791ecc](https://github.com/ever-guild/rattle/tree/b91791ecce2331259048e992ff10a74d8941a5b3/wasm-model) |
| David Sancho, [Core semantics](../tools/wasm/proofs/core/) and [constant export](../tools/wasm/proofs/output/) | [a6b0d34a4](https://github.com/ever-guild/rattle/commit/a6b0d34a49fef88187acba46f2ab31d98ccadb8a) | [3a544d0cd](https://github.com/ever-guild/rattle/tree/3a544d0cdfa5ec717de353bfa255fca41a83d4da/rattle/logic/wasm-output) |
| Jerry Xiao, [Preview 1 signatures](../tools/wasm/wasi.mjs) | [bc2d6e66f](https://github.com/ever-guild/rattle/commit/bc2d6e66f9a77a1e33d34d571a1853a9f50c78a3) | [a36819b40](https://github.com/ever-guild/rattle/blob/a36819b40ee1fd2b7144deb1eeb7bb449dc793e8/rattle/compiler/backend/codegen/wasm64/src/wasi.rt) |

Use these trees to inspect the original files and authors. The historical generator archive digest below applies only to the original archive

The [worker pool](../tools/wasm/host.mjs) runs on Node.js and in both browsers, the [WASI example](../tools/wasm/tests/wasi/) checks permitted and denied file access, arguments, environment counts, clock resolution, time, random bytes, file metadata, seek and position

The [two AnTT models](../tools/wasm/README.md#check-the-proofs) share one constant export fixture assembled with WABT

The refinement uses the donor's 32-bit `wasm_js` target with no threads or system calls

The application generator carries 64-bit addresses and checks them before narrowing, its full output contains imports and memory outside the integer decoder's profile

The [entry proof](../tools/wasm/proofs/output/src/Entry.antt) checks both function bodies from the installed generator for a `u8` literal or a sum of two literals that fits in `u8`

The [machine proof](../tools/wasm/proofs/output/src/Trace.antt) starts the reconstructed MIR program with empty memory, reserves a frame and returns through the caller. It constructs a `MayEnd` with that byte and no platform events. The matching Core execution preserves its initial store

The [layout proof](../tools/wasm/proofs/output/src/Layout.antt) checks the fixed header, section lengths, function bodies and export indices against the entire byte string. It leaves the ten helpers and the name payload opaque. It constructs the export and callee witnesses for a Core projection with arbitrary code in the other slots

The [section reader](../tools/wasm/proofs/output/src/Sections.antt) reads the emitted module from its first byte, checks section lengths and resolves each exported function through the type, import, function and code tables. For a small entry it decodes both local declarations and ties the resulting instructions, export table and memory limits to the Core invocation. For credit it checks the export, wrapper, foreign import and their signatures against the instruction model

Change the index of `_start`, the maximum memory size or the name of the limit import. The engine accepts each edited module and AnTT must reject it. This covers the section order emitted by these two profiles. The engine still validates the full module. The reader checks the initial callback table and both mutable cursors. It leaves unused instruction bodies and custom section data opaque

Keep the application verdict at `unchecked` until the proof covers the complete translation and the host contracts

## Pilot on the released compiler

Replayed the [alpha.1](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.1) experiment without network access using the [alpha.2 archive](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.2), its [matching source](https://github.com/ever-guild/rattle/tree/b49407d26f132d3c2dc5433d9f2c59a73d01c19c/rattle), [pinned generator and host](https://github.com/ever-guild/rattle/tree/eddf482896cb6552ec5566c951a60f856d181f8c) and Node.js 24.21.0

The [planning base](https://github.com/ever-guild/rattle/commit/4fd21583478b38c0fb285a95fdeb75108c7c412f) has the same `rattle/` tree as both releases

| Replay input | SHA-256 |
|---|---|
| [Compiler archive](https://github.com/ever-guild/rattle/releases/download/1.0.0-alpha.2/rattle-linux-x86_64.tar.gz) | `e84624f1c7c96c7ae5a88005d7ac1bafe347cfb222509585bbe29c629bef814c` |
| Original `mikamika06/rattle-wasm` archive at [eddf48289](https://github.com/ever-guild/rattle/tree/eddf482896cb6552ec5566c951a60f856d181f8c) | `49585f8a9eee185d7fae0bd037323bae352ea5f245de1de8ee2097079ae0d920` |

| Observation | Result | Limit |
|---|---|---|
| [26 reference cases](../rattle/tests/first_programs) | PASS – stdout matches each `expected.txt`, 20 returns of zero and six user aborts agree with the BUILD files | Check the actual reason for each abort, the [comparison script](https://github.com/ever-guild/rattle/blob/eddf482896cb6552ec5566c951a60f856d181f8c/scripts/differential.sh) maps several failures to exit code 132 |
| [13 diagnostic cases](https://github.com/ever-guild/rattle/tree/eddf482896cb6552ec5566c951a60f856d181f8c/tests/rattle) | INCONCLUSIVE – all agree with the interpreter under that mapping | No independent stdout expectations, `generics` emits 1,925 fallback traps |
| Missing MIR | FAIL – a type error produced no MIR and the comparison returned zero | Require an explicit result for every input |
| Counter | PASS – the independent trace detects the first incorrect write | All three executions agree on the wrong answer after the mutation |

The [39 measured rows](wasm/pilot.tsv) record interpreter outcomes, stdout and module SHA-256 values and generated trap counts

All 39 module hashes matched the earlier run

Repeat the comparison when pins change and keep independent expectations separate from these observations

## Counter

Start at `last = 0` and `count = 0`, accept a request only when its number exceeds `last`, then store the number and add the increment

| Request and increment | Expected decision, last, count | With `last = q + 1` |
|---|---|---|
| 1, 7 | accept, 1, 7 | accept, 2, 7 |
| 1, 7 | reject, 1, 7 | reject, 2, 7 |
| 2, 1 | accept, 2, 8 | reject, 2, 7 |

Compare the interpreter, native ELF and Node.js separately with the expected column and with each other

Both versions exit with zero

For the source mutation all three runners agree on the wrong first write. Keep `firstDifference.request` equal to 1

For a [runner error](../tools/wasm/tests/counter/test.mjs) keep all three observations and fail the case. Report the first differing write in order, the runner and both lines. The second write repeats request 1

With the signed alpha.2 compiler and Node.js 24.21.0, changing only `count=7` to `count=8` on line 2 identified each runner in turn. Restoring the line reproduced all 41 reference records without skips

The [method check](../tools/wasm/proofs/output/src/Counter.antt) reads `Counter::add` and all three requests. The [main check](../tools/wasm/proofs/output/src/CounterMain.antt) lowers the requests, iterator, match arms and formatting calls. Both trees must agree with `run_function` for every context and argument list

AnTT matches the complete encoded bodies of `app::main` and `app::impl-Counter::add` by unique ID. It checks the Counter declaration and all five format strings. Changing the second delta from 7 to 8 leaves stdout unchanged because the duplicate request fails. Pairing either source with the other MIR must fail

The [local checks](../tools/wasm/proofs/output/src/CounterExecution.antt) still catch a redirected call, a changed field offset or global index, swapped imports and a changed format string. A local step assumes the guest reaches it with the stated operands

### Counter execution

The [execution check](../tools/wasm/tests/counter/image.mjs) starts at the exported `_start` in the installed module. It rebuilds the claim from the source, application MIR, seven library units and module bytes. The consumer checks it in a fresh AnTT project with the cache disabled

The [link check](../tools/wasm/proofs/output/src/CounterLinks.antt) rejects duplicate function IDs or names and checks 576 slots against 531 distinct MIR functions. It keeps the name, ID, MIR body, parameter and result types and framed code of each specialization. The [call check](../tools/wasm/proofs/output/src/CounterCalls.antt) follows the entry and compares the direct calls in `main` and `add` with the MIR, including the overflow branch. Swapping the names of `enter_main` and `leave_main` preserves stdout and fails this check

The [decoder](../tools/wasm/proofs/output/src/CounterImage.antt) reads the signatures, frames all 587 bodies, initializes both globals and copies seven active data segments into 131 zeroed pages. The [integer machine](../tools/wasm/proofs/output/src/CounterMachine.antt) executes the reachable instructions. It tracks calls, branches, locals, the operand stack and memory. A lossy address conversion, unsupported step, trap or exhausted step budget fails the original claim

The [execution proof](../tools/wasm/proofs/output/src/CounterTrace.antt) follows both legal replies to every `memory.grow`, including retries. All 77 paths finish before 150,000 steps. On 68 paths the guest writes three times and returns zero if the host accepts every write. On nine paths it aborts with kind 2 before writing

| Write | Descriptor | Pointer | Bytes and reply | Cumulative bytes |
|---|---|---|---|---|
| 1 | 1 | 8454208 | 39 | 39 |
| 2 | 1 | 8454208 | 40 | 79 |
| 3 | 1 | 8454208 | 39 | 118 |

The [host proof](../tools/wasm/proofs/output/src/CounterHost.antt) checks each payload against the lines derived from the source. The single worker posts a complete write or stops before it exceeds the budget. A timeout can leave zero, one, two or three complete lines visible

A separate [engine test](../tools/wasm/tests/address.test.mjs) replaces only the growth instruction in a test copy to exercise both replies. AnTT checks the unmodified module

The [default app build](../tools/wasm/tests/address.test.mjs) uses `--library-crates core,os,access,heap,global,alloc,std`, the [standalone compiler flags](../tools/wasm/driver.mjs) and the [Counter source](../tools/wasm/tests/counter/main.rt)

The [proof revision](https://github.com/ever-guild/rattle/commit/4713c71e46c79bef9b31f9c93b84000b10ddfa87) checks the signed alpha.2 reference and the binaries from the [untagged build](https://github.com/ever-guild/rattle/actions/runs/51529849966) of `e52c48c01`. The stage inventories differ. The compiler, generator, seven MIR libraries, application MIR and WASM bytes match

| Review input | SHA-256 |
|---|---|
| Compiler executable | `f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0` |
| Generator executable | `62958dd9cc5c958c309096cdf347fe645beb0903d0fe03a5b338ebd093a4aa3b` |
| Reference stage inventory | `4de3dfe620710f35bd640ede192b2a99513eefad94b2d67fff8e0577ffb292cb` |
| Untagged stage inventory | `c83cba67c5c62b1eddd64e969a16e3909d280387d78409570e0473ad82eeb356` |
| Source | `955134784a3259614166eb4ddbc2de1083e5655e825ecb7f038c3d7bf65e77f6` |
| Application MIR | `fbf1cd8cc623cc25922e89ddb3a2a790818a0788974c17eb533eeaced0e86153` |
| Module | `88f6d25496d6e1f23d38314316e6058c0844259024988628b23e25da25caffc1` |

The [control test](../tools/wasm/tests/address.test.mjs) locates both instructions by decoding their bodies and checks the original bytes. Both edits pass engine validation. The producer checks the new behavior with a fresh digest. The independent consumer keeps the original source, MIR and 118-byte stdout claim

| Edit in this build | Engine result | AnTT result |
|---|---|---|
| At `0x213a` change `20 00` to `41 02` | All three writes go to descriptor 2. Stdout is empty and exit is zero | Reject at `verify-execution` |
| At `0x21de` in `as_ptr` change `20` to `00` | Trap before the first write | Reject at `verify-execution` |

Keep the independent `q + 1` source test. All three runners can agree on a source error

### Open Counter proof obligations

The proof assumes engine validation, successful instantiation, enough engine stack and the single-worker [host contract](../tools/wasm/host.mjs). It uses the decoded integer instructions reached by this module. The compiler supplies symbol IDs and specialization names

The [general theorem](https://github.com/ever-guild/rattle/issues/62) must still relate the linked library semantics and the full MIR execution to the target, including effects and progress. Keep `proof: unchecked` and reject Counter in `prove` and `verify` until the certificate covers that claim

## Host boundary

All 26 reference modules imported the same five functions in the replay, checked with `wasm-objdump -x` from WABT 1.0.34

| Import | Parameters | Result |
|---|---|---|
| `rattle.abort` | `i32` | none |
| `rattle.trap` | `i32, i32` | none |
| `rattle.remainder` | `f64, f64` | `f64` |
| `sys.write` | `i64, i64, i64` | `i64` |
| `sys.report` | `i64, i64` | `i64` |

Inspect the actual module and reject any unsupported import kind, name or signature before instantiation

Allow `rattle.trap` at function index 1. Read direct call targets from the module and reject any reference to the fallback in a function body, even on an unexecuted path. Keep imported functions out of exports and callback slots. Reserve slot zero for the null pointer

The [generator](https://github.com/ever-guild/rattle/blob/eddf482896cb6552ec5566c951a60f856d181f8c/docs/DESIGN.md) wraps 64-bit pointers to 32-bit memory addresses

Establish bounds for addresses, stack, memory, output and runtime before admitting a program

Narrow the profile if silent truncation cannot be excluded

## Delivery order

| Change | Required evidence | Reject |
|---|---|---|
| [Reference cases](https://github.com/ever-guild/rattle/issues/5) | Repeatable run from pinned inputs with [license](https://github.com/ever-guild/rattle/blob/eddf482896cb6552ec5566c951a60f856d181f8c/LICENSE) and [notices](https://github.com/ever-guild/rattle/blob/eddf482896cb6552ec5566c951a60f856d181f8c/NOTICE), all 26 expectations, 13 individual diagnostics and both Counter traces | Missing or duplicate case, altered result in one runner, wrong first write |
| [Build](https://github.com/ever-guild/rattle/issues/6) | One generator and host revision, compiler and source matched by SHA, interfaces and MIR for `core`, `os`, `access`, `global`, `alloc`, `heap` and `std` | Mixed revisions or an undeclared build input |
| [Execution](https://github.com/ever-guild/rattle/issues/7) | Report each return, user abort, overflow, lossy cast, trap, timeout and host error distinctly, require the exact expected reason for every negative test | Missing MIR, outcome, expected output or report, unsupported socket, fallback trap, changed signature or exceeded limit |
| [Installation](https://github.com/ever-guild/rattle/issues/8) | Install the untagged CI candidate into a clean prefix, run an external project offline, verify provenance and roll back to alpha.2 | Missing, mixed or modified files, native regression or a skipped [Tolk check](../.github/scripts/tolk-package.sh) |

After merge run [Release](../.github/workflows/release.yml) in `build` mode on main. Repeat all five checks and compare the same module across runtimes within each scenario

Use a clean prefix and an external project offline. Run the native regressions and all 20 Tolk checks without skips. Verify attestations for three archives, three checksum files and both reports from that revision

Roll back to signed alpha.2 and check the compiler, Tolk driver and removal of the WASM launcher before any publication decision

Keep WASM in CI until the installed candidate passes, retain the previous release for rollback and never replace files under an existing tag
