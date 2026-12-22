# WebAssembly for 1.0.0-alpha.3

Build a trusted Rattle program on Linux x86-64 with AVX2 and run the same program in Node.js 24, a browser and a WASI runtime

[Release plan](https://github.com/orgs/ever-guild/projects/4/views/1) · [Delivery board](https://github.com/orgs/ever-guild/projects/4/views/2) · [Proposal](https://github.com/ever-guild/rattle/issues/4)

Release status on 22 December 2026 – BLOCKED until the installed candidate meets all five requirements and passes the existing regression suite

## Proposed commands

| Command | Result |
|---|---|
| `rattle-wasm build` | Read a local project and emit a module, its matched JS host and a build report |
| `rattle-wasm build --library` | Export the functions named in `ffi.json` for direct calls from a host application |
| `rattle-wasm run` | Check the bundle and its limits before instantiation, run the program and record stdout and the reason it stopped |

Keep the adapter under `tools/wasm/` outside the [verified Linux compiler](../rattle/docs/THREAT_MODEL.md) dependency graph

Keep the default Node.js profile single threaded with bounded output and no access to host files, inherited environment, network, FFI or WASI

Record source and tool revisions, flags, input and output digests, applied limits and per-case results separately from proof status

The pilot used [unproved linking](https://github.com/mikamika06/rattle-wasm/blob/eddf482896cb6552ec5566c951a60f856d181f8c/scripts/build-with-rattle.sh) and checked no AnTT proofs

Report `proof: unchecked` even when every execution agrees because the WASM translation has no correctness theorem

## Required for alpha.3

Keep candidate builds available and block every tagged release in the release workflow until all five rows have reproducible evidence for the same revision

| Requirement | Acceptance check |
|---|---|
| Browser | Load the installed bundle over HTTP in Chromium and Firefox, compare stdout and termination with the interpreter and interrupt a runaway guest |
| Threads | Run the same shared memory program in Node.js and isolated browser workers, check atomics, joins, thread local storage, nested spawns, failure propagation and resource limits |
| WASI | Run a standalone module in independent Preview 1 runtimes, check stdout, stderr, exit, short writes and denied capabilities without the Rattle JS host |
| Arbitrary FFI | Link user defined foreign functions without changing the generator for each symbol, exercise scalar and aggregate arguments, pointers, callbacks and indirect calls, reject ABI mismatches and undeclared bindings |
| Translation correctness | Check an AnTT theorem from the semantics of accepted Rattle programs through MIR and lowering to the emitted WASM bytes, including memory, traps, concurrency and host calls |

State the assumptions on the engine, scheduler and each host implementation explicitly

For every host satisfying its declared contracts, show that each observable target trace refines an allowed source trace and preserve progress under the stated scheduling assumptions

Include divergence, return values, output, failure reasons and memory visible to foreign code in the statement

Tie the checked result to the actual compiler, generator, inputs, host contracts and module digest, reject changed artifacts, admitted obligations and missing proofs

The [41 baseline cases](../tools/wasm/tests/results.mjs) cover the default profile only

A passing comparison, a proof of one lowering rule or a proof of the guest program alone leaves the release blocked

## One module for five hosts

Build [credit](../tools/wasm/examples/credit/) once, check its digest before each run and call it from JavaScript, Go, Rust, Swift and C++ on Linux x86-64

Keep account limits and balances in the host, apply the deposit rule inside the module and check the balances `60, 60, 100, 0` in every host

Check both directions of the ABI, reject a changed import or export signature and reject undeclared imports

The [AnTT model](../tools/wasm/proofs/src/Credit.antt) relates the unsigned guard to a comparison of the unbounded sum with the limit

Connecting that model to the emitted function, its callback and the host state remains open

## Evidence from the fork imports

The [worker pool](../tools/wasm/host.mjs) runs on Node.js and in both browsers, the [WASI example](../tools/wasm/tests/wasi/) checks permitted and denied file access, arguments, environment counts, clock resolution, time, random bytes, file metadata, seek and position

The [two AnTT models](../tools/wasm/README.md#check-the-proofs) share one constant export fixture assembled with WABT

The refinement uses the donor's 32-bit `wasm_js` target with no threads or system calls

The application generator carries 64-bit addresses and checks them before narrowing, its full output contains imports and memory outside the integer decoder's profile

The [entry proof](../tools/wasm/proofs/output/src/Entry.antt) checks both function bodies from the installed generator for a `u8` literal or a sum of two literals that fits in `u8`

The [driver](../tools/wasm/proofs/entry.mjs) still supplies the MIR description, module sections and function lookup facts

Keep the application verdict at `unchecked` until the proof covers the complete translation and the host contracts

## Pilot on the released compiler

Replayed the [alpha.1](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.1) experiment without network access using the [alpha.2 archive](https://github.com/ever-guild/rattle/releases/tag/1.0.0-alpha.2), its [matching source](https://github.com/ever-guild/rattle/tree/b49407d26f132d3c2dc5433d9f2c59a73d01c19c/rattle), [pinned generator and host](https://github.com/mikamika06/rattle-wasm/tree/eddf482896cb6552ec5566c951a60f856d181f8c) and Node.js 24.21.0

The [planning base](https://github.com/ever-guild/rattle/commit/4fd21583478b38c0fb285a95fdeb75108c7c412f) has the same `rattle/` tree as both releases

| Replay input | SHA-256 |
|---|---|
| [Compiler archive](https://github.com/ever-guild/rattle/releases/download/1.0.0-alpha.2/rattle-linux-x86_64.tar.gz) | `e84624f1c7c96c7ae5a88005d7ac1bafe347cfb222509585bbe29c629bef814c` |
| [Generator source archive](https://codeload.github.com/mikamika06/rattle-wasm/tar.gz/eddf482896cb6552ec5566c951a60f856d181f8c) | `49585f8a9eee185d7fae0bd037323bae352ea5f245de1de8ee2097079ae0d920` |

| Observation | Result | Limit |
|---|---|---|
| [26 reference cases](../rattle/tests/first_programs) | PASS – stdout matches each `expected.txt`, 20 returns of zero and six user aborts agree with the BUILD files | Check the actual reason for each abort, the [comparison script](https://github.com/mikamika06/rattle-wasm/blob/eddf482896cb6552ec5566c951a60f856d181f8c/scripts/differential.sh) maps several failures to exit code 132 |
| [13 diagnostic cases](https://github.com/mikamika06/rattle-wasm/tree/eddf482896cb6552ec5566c951a60f856d181f8c/tests/rattle) | INCONCLUSIVE – all agree with the interpreter under that mapping | No independent stdout expectations, `generics` emits 1,925 fallback traps |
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

Report the first difference at request 1 before comparing the final state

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

Allow the declared `rattle.trap` import and reject any generator fallback trap even on an unexecuted path

The [generator](https://github.com/mikamika06/rattle-wasm/blob/eddf482896cb6552ec5566c951a60f856d181f8c/docs/DESIGN.md) wraps 64-bit pointers to 32-bit memory addresses

Establish bounds for addresses, stack, memory, output and runtime before admitting a program

Narrow the profile if silent truncation cannot be excluded

## Delivery order

| Change | Required evidence | Reject |
|---|---|---|
| [Reference cases](https://github.com/ever-guild/rattle/issues/5) | Repeatable run from pinned inputs with [license](https://github.com/mikamika06/rattle-wasm/blob/eddf482896cb6552ec5566c951a60f856d181f8c/LICENSE) and [notices](https://github.com/mikamika06/rattle-wasm/blob/eddf482896cb6552ec5566c951a60f856d181f8c/NOTICE), all 26 expectations, 13 individual diagnostics and both Counter traces | Missing or duplicate case, altered result in one runner, wrong first write |
| [Build](https://github.com/ever-guild/rattle/issues/6) | One generator and host revision, compiler and source matched by SHA, interfaces and MIR for `core`, `os`, `access`, `global`, `alloc`, `heap` and `std` | Mixed revisions or an undeclared build input |
| [Execution](https://github.com/ever-guild/rattle/issues/7) | Report each return, user abort, overflow, trap, timeout and host error distinctly, require the exact expected reason for every negative test | Missing MIR, outcome, expected output or report, unsupported socket, fallback trap, changed signature or exceeded limit |
| [Installation](https://github.com/ever-guild/rattle/issues/8) | Install the untagged CI candidate into a clean prefix, run an external project offline, verify provenance and roll back to alpha.2 | Missing, mixed or modified files, native regression or a skipped [Tolk check](../.github/scripts/tolk-package.sh) |

Extend the [release workflow](../.github/workflows/release.yml) and [installer](../docs/install) together so both verify the same complete set of files before publication

Keep WASM in CI until the installed candidate passes, retain the previous release for rollback and never replace files under an existing tag
