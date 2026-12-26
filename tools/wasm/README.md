# Run a Rattle program as WebAssembly

Build a trusted, standalone `main.rt` on Linux x86-64 with AVX2 and run it offline with Node.js 24 and WABT (`wasm-objdump`)

Use the [prebuilt adapter](../../docs/index.md#install-the-release) and the examples from the same tag

The [WASM skill](../../skills/rattle-wasm/SKILL.md) helps choose a host and interpret the evidence

## Run the installed example

After installation use an empty directory for [Counter](tests/counter/main.rt)

Set `tag` to the project pin or use the current installation

```bash
release=$(realpath -e "${RATTLE_PREFIX:-$HOME/.local}/share/rattle/${tag:-current}")
export PATH="$release/bin:$PATH"
unset RATTLE_WASM_STAGE
cp "$release/wasm/examples/counter/main.rt" .
rattle-wasm build
rattle-wasm run
```

The program accepts request 1, rejects its duplicate and accepts request 2

```text
request=1 accepted=true last=1 count=7
request=1 accepted=false last=1 count=7
request=2 accepted=true last=2 count=8
```

To try a source error, change `self.last = q;` to `self.last = q + 1;` and repeat both commands

The interpreter, native executable and Node.js all exit successfully with the wrong first write, the [independent trace](tests/counter/expected.txt) expects `last=1` where each runner reports `last=2`

The [Counter check](tests/address.test.mjs) starts at `_start` in the installed module. AnTT derives three writes to stdout of 39, 40 and 39 bytes and a zero return. A 78-byte budget keeps only the first line. At 79 bytes the second line fits

Changing the descriptor to 2 still returns zero and leaves stdout empty. A trap in `as_ptr` stops the guest before it writes anything. [AnTT](proofs/output/src/CounterTrace.antt) rejects the original output claim after either edit, even with fresh module digests

## Check every Counter path

Use the original example in a fresh directory. The full check can take hours. To run the program once, use [build and run](#run-the-installed-example)

```bash
cp "$release/wasm/examples/counter/main.rt" .
rattle-wasm build
rattle-wasm prove
rattle-wasm verify --emit-antt review
```

Expect `scope: counter`, `paths: 77` and `traces: 69`. The [host](proofs/output/src/CounterHost.antt) can accept or refuse a growth request. On 68 paths the guest writes all three lines if the budget permits. On nine it runs out of heap before the first write

Some paths have the same refusals and outcome. AnTT checks all 69 distinct traces against the [linked MIR](proofs/output/src/CounterSource.antt). For each write it compares the [bytes read by both programs](proofs/output/src/GuestMemory.antt), even when their addresses differ

To check the exported proof again, use the installed AnTT from the [same release](#run-the-installed-example)

```bash
(cd review && "$release/wasm/support/antt/target/debug/antt" check --no-cache -j 2 --process-memory 12GiB --step-limit 1200000000 src)
```

Expect 73 modules and zero rejections. [Counter](../../spec/wasm.spec.md#counter-execution) covers this source and the single-worker Node.js host. The general verdict stays `proof: unchecked`

## Check a fare from MIR

The [ticket office](examples/tickets/main.rt) sells seven rides across four zones. The price per zone arrives on the second poll. At 1.5 per zone, each ride costs 6

Use a fresh directory with the [installed tools](#run-the-installed-example)

```bash
cp "$release/wasm/examples/tickets/main.rt" .
rattle-wasm build
rattle-wasm run
```

Expect `Fare 42` on stdout and exit code 0. Check the translation from the compiler’s intermediate representation (MIR) to the installed guest

```bash
rattle-wasm prove --from-mir
rattle-wasm verify --from-mir --emit-antt review
(cd review && "$release/wasm/support/antt/target/debug/antt" check --no-cache -j 1 --step-limit 1200000000 src)
```

Expect `scope: finite-mir`, `reason: return`, `code: 0` and `outputBytes: 8` including the newline. Allow several minutes for each check. AnTT follows the suspended call, the float conversion, the sum of four ride counts and the method selected through `&dyn Fare`. It checks the bytes read at each write and the return value against a run of the linked MIR

Change `Poll::Ready(1.5)` to `Poll::Ready(1.25)`. The old certificate fails. Build and run again to see `Fare 35`. Prove the new build and choose a new directory when exporting it

You can use your own single-file program with the same commands. One Node.js worker must reach a return or a [user abort](#check-a-declined-order) within the [checked limits](../../spec/wasm.spec.md#finite-programs-from-mir). It can write to stdout and stderr and [initialize the heap](#check-an-order-when-memory-runs-out). Other host calls, different growth patterns and unsupported instructions leave the program without a certificate

A [table of names](tests/finite-proof.test.mjs#L546) stores references to `Milk` and `Tea`. Reading the length of the second name returns 3. AnTT [loads the table](proofs/output/src/MirApplication.antt) with the string and slice types from `core` and checks the result in both programs

Use `--from-mir` only when the compiler’s MIR is the agreed starting point. The source digest identifies the input. This check assumes the compiler translated it correctly. Keep `proof: unchecked` on the build

## Check an order when memory runs out

An order has two fares. The program prints the order number before it puts the fares in a vector. It can only print the total once the vector has storage

In a fresh directory, use the same installation as for the fare example

```bash
cp "$release/wasm/examples/order/main.rt" .
rattle-wasm build
rattle-wasm run
rattle-wasm prove --from-mir
rattle-wasm verify --from-mir
```

Expect `Order 17` and `Total 42` on separate lines. The [proof](proofs/output/src/HeapReport.antt) checks all 77 ways the allocator can retry or finish. Nine end in heap overflow. Those paths print only `Order 17`. The other 68 print both lines. The certificate reports 69 distinct MIR traces

[Two runs](tests/worker-output.antt#L86) can share a trace. One asks for memory four times and the other five. Both get two refusals of 2,097,136 bytes and the same result. AnTT checks [each call](proofs/output/src/HeapCalls.antt), including the number of pages the host granted

On two logical CPUs of a Ryzen 7 3700X with Node.js 24.21.0, `prove --from-mir` took 9 min 41 s. Running `verify --from-mir --emit-antt review` took 10 min 14 s. Each run started with an empty cache. If AnTT reaches a time or memory limit, the result stays unproved

This check covers one heap initialization and up to 64 writes across both streams. Each line in this example takes nine bytes. With an output limit of 17 bytes the worker stops after `Order 17`. It never prints part of the total

## Check a declined order

In the [order example](examples/order/main.rt) change `let balance = 50u32;` to `let balance = 35u32;`. The two fares still cost 42

```bash
rattle-wasm build
rattle-wasm run
```

Expect two lines on stdout

```text
Order 17
Short 7
```

The runner reports `user-abort` and exits with code 1. Now check why the guest stopped

```bash
rattle-wasm prove --from-mir
rattle-wasm verify --from-mir --emit-antt review
```

Expect `reason: user-abort`, `code: 1` and `outputBytes: 17`. On the 68 paths that obtain memory, AnTT checks both lines, the diagnostic on stderr and the call to `rattle.abort(0)`. The diagnostic can move to another address after a retry. AnTT checks the bytes at the address the guest passes on each path. The other nine paths still run out of memory after the first line

[Another order](tests/finite-proof.test.mjs#L952) prints `Order 17` and subtracts the price of 42 from a payment of 35. The signed balance is `-7`. The program returns 1 for a negative balance. Its certificate says `reason: return`, even when the output and exit code match a program that calls `panic!`

The [worker proof](proofs/output/src/WorkerObservation.antt) counts both streams against one budget. At a timeout the reader sees a prefix of whole writes to stdout. If the run used to produce the certificate stops at a limit, `prove` leaves the claim unproved

## Check address conversions

Run `rattle-wasm check-memory` after building the original Counter. Put WABT’s `wasm-objdump` on PATH

The command rebuilds the bundle and compares every instruction offset and opcode with WABT. AnTT checks the [address instructions](proofs/output/src/Address.antt) on the Core machine. An address above `4294967295` must trap before the conversion can discard its high bits

The proof covers every path through each checked fragment. For example, a 16-bit store of `65534` writes `fe ff` and a signed 16-bit load reads `-2`. If only one byte fits, the store traps and leaves memory unchanged

Counter has 811 matching guards. The check follows 487 through a load and 163 through a store. For each of the other 161 it stops at the conversion

AnTT checks all 2,618 integer loads and stores from their stack operands. For the 1,968 under `otherIntegerMemoryOperations`, the check starts there and assumes the address is already on the stack. These counts describe the code, including functions the example never calls

The command leaves `proof: unchecked` and writes no program certificate

## Track a packet sequence across zero

Two batches of three packets advance a 32-bit sequence number from `4294967294` to `4`. The [sequence library](examples/sequence/main.rt) gives the distance between those numbers as `6`

Start in a fresh directory with the [prebuilt adapter](../../docs/index.md#install-the-release) and the matching `release` selected above

```bash
cp -R "$release"/wasm/examples/sequence/. .
rattle-wasm build --library
rattle-wasm prove
rattle-wasm verify
node main.mjs
```

Expect `4294967294 to 4, 6 packets`. In JavaScript, use `>>> 0` to read the unsigned result

The `word-u32` certificate covers every pair of `u32` inputs. Use it when your rule calls for arithmetic modulo 2³². A distance alone cannot tell you how many full turns the sequence made

| Export | Expression | Result |
|---|---|---|
| `advance` | `sequence.wrapping_add(count)` | Next sequence number |
| `distance` | `next.wrapping_sub(first)` | Distance from the first number |
| `stride` | `batches.wrapping_mul(size)` | Number of packets in equal batches |

Choose your own names. Each function must use the first argument as the receiver and the second as the operand. Return the result directly and end the file with `fn main() {}`

Keep the [manifest](examples/sequence/ffi.json) in source order. Declare two `i32` parameters, one `i32` result and no application imports. Use the same signature for every export. AnTT checks both the exported function and the method it calls in the installed `core` library. The [assumptions](proofs/contracts.json) cover engine validation, a fresh frame, stack space and execution time

## Check your own u32 exports

The [seconds example](examples/seconds/) splits 125 seconds into two minutes and five seconds

With the [prebuilt adapter](../../docs/index.md#install-the-release) and the matching `release` selected above, start in a directory where `seconds` does not exist

```bash
mkdir seconds && cd seconds
cp -R "$release"/wasm/examples/seconds/. .
rattle-wasm build --library
rattle-wasm prove
rattle-wasm verify
node main.mjs
```

The host prints `125s = 2m 5s`. The `pure-u32` certificate covers both [functions](examples/seconds/main.rt) for every input from 0 through 4294967295. The general translation verdict stays `proof: unchecked`

Choose your own function and parameter names. Give each function one `u32` parameter and one expression. Write the constant `k` in decimal within the `u32` range

| Expression for an input `x` | Return type | Result |
|---|---|---|
| `x` or `k` | `u32` | The input or the constant |
| `x & k`, `x \| k`, `x ^ k` | `u32` | Bitwise AND, OR or XOR |
| `x + k`, `x - k` | `u32` | The sum or difference if it fits. The host must stop on `rattle.abort(6)` otherwise |
| `x / k`, `x % k` | `u32` | Unsigned quotient or remainder for `k > 0` |
| `x as u8`, `x as i32` | `u8`, `i32` | The input if it fits. The host must stop on `rattle.abort(5)` otherwise |

Keep the default dialect and end the file with `fn main() {}`. Use the [manifest](examples/seconds/ffi.json) with an empty import list, one `i32` parameter and one `i32` result per export. Keep the keys and functions in the order shown. Use plain identifiers and omit comments, attributes and helper functions

The [checker](proofs/output/src/PureLink.antt) reads the names, types and expressions, finds each function once in MIR and follows its export to the instructions in the final module. One unsupported function prevents a certificate for the whole library. A build alone can still succeed

The proof assumes a validating engine and enough stack and time to run each call in a fresh frame. It checks the result or fault and the unchanged store. Test the host separately

For example, `pub fn next(id: u32) -> u32 { id + 1 }` returns 4294967295 for 4294967294. With 4294967295 the host must stop the call. [AnTT](../../spec/wasm.spec.md#strict-integer-arithmetic) checks both outcomes for every input

## Share a rule across applications

Build the [credit example](examples/credit/) once and call the same `credit` export from Go, Rust, Swift, C++ or JavaScript

With the release selected above, [copy the example](../../docs/index.md#run-a-wasm-library) into a fresh directory

```bash
mkdir credit && cd credit
cp -R "$release"/wasm/examples/credit/. .
rattle-wasm build --library
rattle-wasm prove
rattle-wasm verify
module="$PWD/.rattle-wasm/program.wasm"
node main.mjs "$module"
(cd go && go run . "$module")
```

The host supplies the account limit and stores the balance between calls

Rattle checks whether the deposit fits and returns the new balance or the previous balance on refusal

| Account | Limit | Deposit | Balance |
|---|---:|---:|---:|
| 7 | 100 | 60 | 60 |
| 7 | 100 | 50 | 60 |
| 7 | 100 | 40 | 100 |
| 8 | 0 | 1 | 0 |

The certificate records the module, MIR, compiler, generator, library inputs, proof sources, AnTT checker and [host assumptions](proofs/contracts.json)

`verify` rebuilds the program and checks a fresh obligation without reading proof code from the certificate. A separate AnTT module checks the final theorem against the exact source, MIR and WASM files and the ordered host assumptions. For credit it also checks the names and signatures in `ffi.json`. Removing the requirement to commit the balance invalidates the proof even if the module stays the same. Even an extra space in the source requires fresh evidence. A build removes the previous certificate

The [credit theorem](proofs/src/Deposit.antt) covers one limit query and the returned balance for every unsigned input in its instruction model. The [history proof](proofs/output/src/History.antt) carries each result into the next call for any finite list of deposits. It assumes the host commits each returned balance once and keeps the limits fixed. The general translation verdict stays `unchecked`

The [source check](proofs/output/src/Source.antt) reads the operands in `main.rt`. If a balance of 60 and a deposit of 50 meet a limit of 100, the result stays 60. The [progress proof](proofs/output/src/Progress.antt) shows that the instruction model reaches this return after exactly one query for the requested account, assuming the host answers synchronously

AnTT follows the call from `credit` through `app::limit` to the host and back in the [MIR machine](proofs/output/src/Deposit.antt) for every unsigned 64-bit input. In the model, storing the result for account 7 leaves account 8 unchanged. The verifier runs seven calls in the engine, including a deposit that reaches the largest `u64` and one that would overflow it

## Check the proof with AnTT

For entry, credit, Echo and the arithmetic libraries, save the project after `rattle-wasm prove`. Pick a new directory and use the same [installed release](#run-the-installed-example). Use the higher step limit for [Counter](#check-every-counter-path) and [programs checked from MIR](#check-a-fare-from-mir)

```bash
rattle-wasm verify --emit-antt review
(cd review && "$release/wasm/support/antt/target/debug/antt" check --no-cache -j 1 --step-limit 500000000 src)
```

The second command checks the three generated modules without calling the compiler, generator or JavaScript driver. Expect zero rejections

| File in `review/src` | What to check |
|---|---|
| `Kit.antt` | The seven linked libraries and the commands and file digests from the rebuild |
| `Proof.antt` | The translation claim for the rebuilt program |
| `Lib.antt` | The claim for the original inputs, the linked execution and the [build receipt](proofs/output/src/Artifact.antt) |

Compare the file hashes with `modules` in `.rattle-wasm/certificate.json`. The [driver](proofs/artifact.mjs) reads files and computes SHA-256. AnTT checks the program bytes, the order of the compiler arguments, the exported names and agreement between the two sets of digests

Keep this directory private. It contains project inputs and points to the installed proof libraries. To check a change, build and prove again. The verifier never reads a saved AnTT project or replaces one

## Run the same program in a browser

Serve the generated `.rattle-wasm` directory on localhost or HTTPS and open `index.html`

The page checks the module digest, runs the program in a worker and shows stdout and the exit reason

For a program that spawns threads, use `rattle-wasm build --threads` and `rattle-wasm run --threads` or serve the bundle with both response headers

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The main worker and up to 16 child workers share one memory, a single output budget and a deadline

After `build --threads`, run `rattle-wasm check-memory`. The four entries in `allocatorLocks` locate the page and region helpers. AnTT checks their instruction bytes and proves [mutual exclusion](proofs/output/src/Mutex.antt) in a model of the lock. A worker that wakes up must win the next compare-exchange before it can enter. The proof assumes atomic operations and no other writes to the lock

The `initializer` field shows the requested page count and the destination and length of each copy. With fresh memory and successful growth, [initialization](proofs/output/src/Initialize.antt) sets the heap cursor to the end of memory and leaves the lock free and the [region stack](proofs/output/src/Regions.antt) empty. Each completed operation keeps up to 32 entries and returns the last saved region first. The allocator proof leaves starvation and the page allocator calls open

The [pool](proofs/output/src/ConcurrencySimulation.antt) counts a new worker as soon as the host reserves its slot. If two calls race for the last slot, the first reservation wins even if the worker has yet to start. The other call stops with `worker-limit`. With two slots left, the second sender can start its worker first. The supervisor ignores jobs that arrive after shutdown

The [host test](tests/threads.test.mjs) holds sender A at slot 14. Slot 15 runs B and then C before A sends. [AnTT](tests/worker-run.antt) checks the same worker bytes and derives `BC` on stdout and 67 at address 16. Collecting both slots preserves the result

The [join proof](proofs/output/src/WorkerJoin.antt) assumes the child publishes its result, the parent gets another turn and notifications arrive. The parent reloads the flag after waking. A child fault stops the run. The [general translation proof](../../spec/wasm.spec.md#worker-execution-and-progress) remains open

Workers take a ticket for each nonempty stdout write. They publish complete writes in ticket order. If a worker stops halfway through a copy, the reader still sees the previous [complete prefix](proofs/output/src/Output.antt)

Each idle worker can run the next job, including jobs started by another worker

The engine has its own call stack limit, Chromium exhausted it at 6,000 nested calls in the [thread diagnostic](vendor/diagnostic/threads/main.rs)

The browser test runs 600 nested calls and checks the corresponding output, Node.js runs all 6,000

## Run without the JS host

With WABT and wazero on PATH, run the same Counter as a WASI Preview 1 command

```bash
rattle-wasm build --wasi
wazero run .rattle-wasm/program.wasi.wasm
```

Counter imports only `fd_write` and `proc_exit`, the runtime controls output and time limits

To request more calls, copy [main.rt](tests/wasi/main.rt) and [wasi.json](tests/wasi/wasi.json) into a new directory

```bash
rattle-wasm build --wasi
wazero run .rattle-wasm/program.wasi.wasm foo bar
mkdir input
printf hello > input/note.txt
wazero run -mount="$PWD/input:/input:ro" -env=TEST=yes .rattle-wasm/program.wasi.wasm foo bar
```

The first run reports three arguments, no environment variables and no preopened directory

The second sees one variable and reads five bytes from `note.txt`

Declare a call such as `wasi_fd_read` in the source and list `fd_read` in `wasi.json`

The [adapter](wasi.mjs) checks the imported name and signature against the 46 Preview 1 entries and records the manifest digest and resulting imports in `build.json`

The manifest selects imports. The runtime supplies permissions

The [Preview 1 checks](tests/preview.test.mjs) read the final module after adaptation. The stream guest submits three bytes per stream. If the host accepts two each time, it writes `ER` to stderr and `ou` to stdout and exits 23. The [proof](tests/wasi-streams.antt) covers every allowed count and error for this guest

Keep pointer conversions checked and pass 32-bit addresses to Preview 1

Use trusted programs even with a read-only mount

The adapter rejects live floating point remainder calls and uses the first 12 bytes of the generator's reserved page for the write request

## Choose the WASI version

[WASI 0.3](https://wasi.dev/releases) is the current release. Choose a format the host can load

| Host expects | What to give it |
|---|---|
| WASI 0.1, Preview 1 | The Core module from `rattle-wasm build --wasi` |
| WASI 0.2 | The command component from `rattle-wasm build --wasi --component ADAPTER` |
| WASI 0.3 | The [argument pair example](examples/pairs/) below. Other commands need their own wrapper |

For both component examples, use the installed Rattle tools and the matching `release` directory from [the first example](#run-the-installed-example). On Linux x86-64 this command downloads [Wasmtime 52.0.1](https://github.com/bytecodealliance/wasmtime/releases/tag/v52.0.1), [wasm-tools 1.264.0](https://github.com/bytecodealliance/wasm-tools/releases/tag/v1.264.0), the command adapter and [WASI 0.3 interfaces](https://github.com/WebAssembly/WASI/releases/tag/v0.3.0). It checks each SHA-256 digest

```bash
tools=$(mktemp -d)/wasi
bash "$release/source/tools/wasm/tests/component-tools.sh" "$tools"
export PATH="$tools:$PATH"
```

### Wrap a Preview 1 command

In the [Counter project](#run-without-the-js-host) run

```bash
rattle-wasm build --wasi --component "$tools/wasi_snapshot_preview1.command.wasm"
cat .rattle-wasm/program.component.wit
wasmtime run .rattle-wasm/program.component.wasm
```

Counter prints the same three lines. The component exports `wasi:cli/run@0.2.12`. Review the imports before granting access to a directory. The adapter adds imports for clocks and files

Use `--component` so the [adapter and guest share one page allocator](wasi.mjs). [AnTT checks three one-page requests](../../spec/wasm.spec.md#check-the-command-allocator), including a guest allocation between the adapter's two calls. The command keeps the original `program.wasi.wasm` and records both outputs, the adapter digest and the WIT digest in `build.json`

If the exit code carries a value, run the Preview 1 module in a runtime that accepts that code. For example, `fn main() -> u8 { 20 + 22 }` returns 42 in Wasmtime. Its [0.2 adapter](https://github.com/bytecodealliance/wasmtime/blob/v52.0.1/crates/wasi-preview1-component-adapter/src/lib.rs#L2403-L2414) converts every nonzero code to failure. The shell sees 1

[The coroutine example](vendor/diagnostic/coroutines/main.rs) returns 197 in wazero. Wasmtime 52 rejects that code in Preview 1. Use a [library export](#check-your-own-u32-exports) to return a number to another program

### Check argument pairs with WASI 0.3

The [Rattle function](examples/pairs/main.rt) returns 1 for an odd number of arguments. The command accepts `port 8080` and rejects `port 8080 host` because `host` has no value

```bash
mkdir pairs && cd pairs
cp -R "$release/source/tools/wasm/examples/pairs/." .
bash build.sh
wasm-tools component targets "$tools/cli" --world command .rattle-wasm/command.wasm
wasmtime run .rattle-wasm/command.wasm port 8080
wasmtime run .rattle-wasm/command.wasm port 8080 host || echo "exit $?"
```

The first run succeeds silently. The second prints `exit 1` from the shell

The rule counts arguments. It accepts an empty value and leaves key names and types to the application

The [wrapper](examples/pairs/command.wat) imports only `get-arguments`, skips the command name and passes the count to Rattle. It reserves 1 MiB for the argument list, including strings and their descriptors. The command finishes without suspending

The [build](examples/pairs/build.sh) checks `unpaired` for every `u32` input and compares the embedded module with the verified bytes. The certificate covers the function. [Tests](tests/components.sh) check the wrapper, argument handling and exit codes

## Call a host function

### Check a call to JavaScript

The [Echo guest](tests/echo/) sends `1.0` to `app::echo`. JavaScript returns the same 64 bits. The guest exits with code 0 and prints nothing

Use the [installed adapter](../../docs/index.md#install-the-release) and the matching `release` selected above

```bash
mkdir echo && cd echo
cp -R "$release"/wasm/examples/echo/. .
rattle-wasm build --ffi
rattle-wasm run --ffi
rattle-wasm prove
rattle-wasm verify
```

Both checks report `scope: echo` and the same module digest. [AnTT](proofs/output/src/EchoProof.antt) follows the guest and the linked MIR from the entry through the call and back. Every execution makes one call and leaves memory unchanged

This [certificate](tests/echo-proof.test.mjs) covers the exact source, manifest and binding. It assumes a synchronous reply with the same bits and no other effects. It leaves the JavaScript implementation and other FFI programs outside the proof. The translation verdict stays `proof: unchecked`

### Pass a callback to JavaScript

Copy the three files from [the FFI example](tests/ffi/) to an empty directory

```bash
rattle-wasm build --ffi
rattle-wasm run --ffi
```

Rattle passes 21 and a callback to JS, the callback doubles the value and a second JS function swaps the fields of a pair

The program prints `42 7`

To follow a callback inside another callback, run the same commands with the three files from [the nested example](tests/ffi-nested/)

The host calls `outer`, then `inner`, and changes a word in guest memory from 41 to 42. The program returns 42 with empty stdout. The [trace check](tests/foreign.test.mjs) catches a change in callback order even if the return value stays 42

Declare each symbol and its WASM parameter and result types in `ffi.json`

The generator derives the import from the MIR forwarder, the driver checks it against the declarations and records both file digests

The default export of `ffi.mjs` receives an object with the guest memory and callback table available at call time

A callback in this example points to a little endian 64-bit table index in guest memory

Use only reviewed bindings, this module executes with Node.js privileges and can access resources outside the guest

The interface uses the generator's WASM calling convention and requires explicit JS bindings for native libraries

## Read the evidence

Review the [trust boundaries](SECURITY.md) before running a project or granting host access

`build` writes ordinary MIR, `program.wasm`, the matched `host.mjs` and `build.json` in `.rattle-wasm`

`run` checks the source, stage, module, host and limits, uses the installed host and writes raw `stdout` and `run.json`

Read `reason` alongside `code`. A program can return 1 or stop with code 1 after a fault

| Expression | Result in the default dialect |
|---|---|
| [`4294967295u32 + 1`](tests/arithmetic/overflow.rt) | `overflow` |
| [`4294967295u32 / 0`](tests/arithmetic/division-by-zero.rt) | `division-by-zero` |
| [`4294967295u32 << 32`](tests/arithmetic/shift-out-of-range.rt) | `shift-out-of-range` |
| `4294967295u32.wrapping_add(1)` | 0 |
| `4294967295u32.saturating_add(1)` | 4294967295 |

The first three programs print `before` and stop with code 1. In the Rust dialect the operator checks report `user-abort`. [WASI Preview 1](#run-without-the-js-host) keeps earlier output and exits with code 1

For example, the [byte conversion](tests/casts/loss.rt) prints `before` and tries to fit `256u32` in a `u8`. Node.js, Chromium and Firefox stop with `lossy-cast` and code 1. WASI exits with code 1. In the Rust dialect the same cast returns 0

Build the [two exported casts](tests/casts/) as a [pure library](#check-your-own-u32-exports). Run `rattle-wasm prove` and `rattle-wasm verify`. Both list `byte` and `signed` under `pure-u32`. [AnTT](../../spec/wasm.spec.md#exact-numeric-casts) checks every `u32` input, including the first values that fail, 256 and 2147483648

A program can run and still get no `finite-mir` certificate. For example, `35 - 42` returns −7 in `i16`. The signed result falls outside the `i32` check

When the [MIR loader](proofs/output/src/MirStartup.antt) needs a type from `core` to size a static, it reserves one 4 KiB block. Two `[&str; 200]` tables fit. With two `[&str; 300]` tables the proof stops at the overlap

A build or bundle error exits with 2 before running the guest

By default the guest has one thread, an 8 MiB linear stack, at most 256 MiB of linear memory, a combined 1 MiB output budget and 10 seconds of execution

The default [host](host.mjs) counts diagnostic writes against that budget and returns only stdout, with no guest access to files, environment variables, sockets or WASI

The driver accepts one source file and rejects unsupported imports and generated fallback traps even on paths the example never takes

The [source check](tests/source.test.mjs) skips nested comments and quoted literals. A program may print `"thread"` or contain `// env`. Both `mod x;` and `mod/**/x;` ask for another file and fail before compilation

Use trusted code and a trusted local installation, the local hashes detect drift and cannot authenticate a replacement of both a file and its report

The [Linux compiler](../../rattle/docs/THREAT_MODEL.md) stays unchanged, linking the generator and the native control uses `--unproved` and the general translation proof remains open

Every report retains `proof: unchecked`

The [AnTT proof](proofs/src/Lib.antt) shows that the model of the address guard preserves every in-range address and traps on the same out-of-range inputs

The [constant export check](proofs/check.mjs) passes the same 44 bytes to two AnTT models

One decodes the module and runs export `x` to completion, the other proves agreement with the corresponding MIR function under its target assumptions and rejects a change from 42 to 43

WABT assembles [this fixture](proofs/constant.wat) separately from the installed generator

The [entry check](proofs/entry.mjs) reads the actual `_start` and `main` bodies from a Node.js bundle, rebuilds the module and compares the MIR, bytes and execution results

For a `u8` literal or a sum up to 255, [AnTT](proofs/output/src/Entry.antt) checks the MIR result against the Core execution. The [progress proof](proofs/output/src/Must.antt) covers every reachable state. The only possible return is the same byte. No execution can trap or run forever in the model

Changing `20 + 22` to `21 + 21` preserves 42 but breaks the proof for the original MIR. AnTT checks both operands from the source bytes

For `20 + 22`, the [MIR machine](proofs/output/src/Trace.antt) starts with empty memory and returns 42 without a system call. The [test](tests/entry.test.mjs) asks AnTT to use the same execution as evidence for 43 and checks that it refuses

The [layout check](proofs/output/src/Layout.antt) matches the full byte string against the fixed section layout. It counts three imports and ten helpers before `_start` and checks both calls against type 11. The Core proof works for arbitrary code in the unused slots

[AnTT](proofs/output/src/Packed.antt) reads the function and declaration tables in `program.rtm` and finds `app::main` by ID. For credit it checks both the deposit rule and the limit wrapper. Changing 20 to 21 in MIR breaks the entry proof even if the WASM module still returns 42

The [section reader](proofs/output/src/Sections.antt) checks the callback table and the initial stack and heap addresses, follows `_start` from its export to its signature and body, and builds the Core projection

[EntrySimulation](proofs/output/src/EntrySimulation.antt) and [CreditSimulation](proofs/output/src/CreditSimulation.antt) concretely discharge the [Simulation](proofs/output/src/Simulation.antt) obligations (`Match`, `Rules.advance`, `Rules.finish`, `Rules.active`, instruction lifting, prefix and ending refinement, non-divergence, and foreign-visible memory) and bind them into `EntryEvidence` and `CreditEvidence` in [Source](proofs/output/src/Source.antt)

For each certificate, AnTT [reads the entire application MIR](proofs/output/src/MirLink.antt), including unused functions, type definitions, witnesses and static data. It checks all three file checksums and resolves the lowered functions by ID. Changing an unused body to an invalid instruction now stops verification even with a fresh checksum

The [call proof](proofs/output/src/MirSource.antt) covers every decoded body, including a switch with any number of arms, calls through a table and a resumed coroutine. A structured tree that lowers to that body gives the same result and effects as entering the function with the same arguments. Checking the source parser still requires a separate proof

On both `prove` and `verify`, AnTT checks [entry, credit and pure calls](proofs/output/src/InstalledCalls.antt) and [Echo](proofs/output/src/EchoProof.antt) against the application and the seven libraries in the order the generator reads them. Replacing `20 + 22` with `42` requires a new certificate. Changing the allocator declaration or defining either host function in a library breaks the proof

AnTT [links the files](proofs/output/src/MirPackage.antt) and [loads the program](proofs/output/src/MirBoot.antt) on x86-64. The seven libraries contribute 1,810 blocks. `seconds` adds one block, `echo` adds two and `credit` adds three. If two library variables share an address, the check fails even when the program never reads them

AnTT also reads the [initial WASM memory](proofs/output/src/GuestStartup.antt) and both globals from the module. Change the minimum from 130 pages to 129 and the engine still accepts `seconds`. The [certificate check](tests/pure.test.mjs) rejects it before the first call

The [simulation](proofs/output/src/MirInitial.antt) starts with the memory the loader created. It also covers other successful placements on the same target. Adding a library on either side keeps the selected function. Each live state keeps all the loaded blocks

All certificates [match the allocator block](proofs/output/src/LaunchMemory.antt) with guest memory. AnTT also reads the [Echo import](proofs/output/src/EchoMemory.antt) and both credit linker records. Changing the C name of `limit` breaks the proof even if both checksums are correct

For [`loop {}`](tests/divergence.test.mjs), AnTT proves the guest can always take another step. The MIR run keeps taking turns, too. The host stops the guest at the deadline and reports `timeout`. Change one byte to leave the loop and the guest traps instead

A timeout alone cannot tell addition from subtraction. In the [second loop](tests/divergence.test.mjs), AnTT resolves `wrapping_add` in the installed `core` library. [After any number of turns](proofs/output/src/WrappingCount.antt), the same counter value appears in MIR and WASM, including the wrap from 4294967295 to 0

For a word, a pair, an array and a pointer, [AnTT follows the call](proofs/output/src/StaticRun.antt) from `_start` through each load and back. Change the array index from 2 to 1 and the result changes from 51 to 34. Reverse the two reads in the pair and the result stays 42. [Both edits](tests/statics.test.mjs) break the original proof

In the [pointer test](tests/static-pointer.antt) the seven libraries occupy the first 1,810 MIR blocks. The entry reads a pointer from block 1,811 and gets 42 from block 1,810. Using blocks 1 and 0 gives the same answer in isolation. AnTT rejects those IDs after linking

The [store test](tests/guarded-store.antt) writes 65534 at offset one. The signed 16-bit read returns −2. The next block keeps its original byte. This proof starts with the address on the stack. The path from the entry point to the store remains open

[StructuredSource](proofs/output/src/StructuredSource.antt) checks that the parsed entry and credit operations lower to the functions in those records. The [host examples](../../spec/wasm.spec.md#host-calls-in-the-final-module) keep `proof: unchecked`. The [memory](proofs/output/src/MemorySimulation.antt), [worker](proofs/output/src/ConcurrencySimulation.antt), [WASI](proofs/output/src/WasiSimulation.antt) and [FFI](proofs/output/src/FfiSimulation.antt) models still need proofs that each generated step preserves the source behavior and that execution makes progress

For `credit`, AnTT reads the local declarations and instructions of both functions from the module and starts the [progress proof](proofs/output/src/Progress.antt) from those frames, so redirecting the limit call to `rattle_map` breaks the proof even though the engine accepts both signatures

The entry, credit and Echo certificates rely on the compiler front end, symbol IDs and engine validation. AnTT checks that the IDs of `app::limit` and `app::echo` stay free in their respective programs. The host supplies the credit limit or echoes the argument. The [pure export proof](proofs/output/src/PureCall.antt) reads each symbol ID from the application MIR. Its functions never call a linked library. The [Counter certificate](proofs/counter.mjs) checks the names, signatures and linked bodies before matching each guest path with MIR

See the [candidate evidence](../../spec/wasm.spec.md#candidate-evidence-and-next-decisions) for the boundary between the runtime checks and the [five release requirements](../../spec/wasm.spec.md#required-for-alpha3)

## Reproduce the comparison

This optional source build reproduces the PR experiment for contributors. Use the installed adapter for application development

From the repository root with the [alpha.2 installation](../../docs/install) at its default prefix, Node.js 24, Go 1.24, Cargo, GNU tools and WABT including `wat2wasm`

```bash
set -euo pipefail
root=$PWD
work=$(mktemp -d)
(cd antt && cargo build --locked -p antt)
bash tools/wasm/prepare.sh "$HOME/.local/share/rattle/1.0.0-alpha.2/source" "$work/stage"
bash tools/wasm/package.sh "$work/stage" "$work/assets"
mkdir "$work/installed" "$work/project"
tar -xzf "$work/assets/rattle-wasm-linux-x86_64.tar.gz" -C "$work/installed"
cp tools/wasm/tests/counter/main.rt "$work/project/"
cd "$work/project"
"$work/installed/bin/rattle-wasm" build
"$work/installed/bin/rattle-wasm" run
RATTLE_WASM_CLI="$work/installed/bin/rattle-wasm" node --test "$root/tools/wasm/tests/source.test.mjs"
export RATTLE_WASM_STAGE="$work/installed/stage"
node --test --test-name-pattern='Derive Counter|Tie a rejected Counter|Stop before a Counter|Explore both answers' "$root/tools/wasm/tests/address.test.mjs"
node --test "$root"/tools/wasm/tests/{counter/test,profile.test,threads.test,ffi.test,wasi.test,fma.test,library.test}.mjs
RATTLE_HOST_HOME="$work/installed" node --test "$root/tools/wasm/tests/exports.test.mjs"
node "$root/tools/wasm/tests/acceptance.mjs"
node --test "$root/tools/wasm/tests/results.test.mjs"
```

The [suite](tests/acceptance.mjs) checks the 26 reference outputs and declared stops, 13 diagnostics against [pilot observations](../../spec/wasm/pilot.tsv) and both Counter traces

The [library test](tests/exports.test.mjs) calls seven exports 549 times. For example, `maximum()` returns the bits of `4294967295u32`. JavaScript sees `-1` until the caller reads the result as unsigned with `>>> 0`. The test compares each answer with the MIR interpreter and native Linux code

If a Counter runner prints a different line, read `firstDifference` in `wasm-summary.json`. A change from `count=7` to `count=8` on the second line in Node.js gives `runner: "node"` and `write: 2`. Both lines still start with `request=1`

The default profile runs `floats` with a single rounding step and `generics` with no fallback traps

The generator specializes direct generic calls with a known final `u8` argument and stops at a known return branch for an immutable counter

The default profile rejects `threads`, the [worker test](tests/threads.test.mjs) runs it with `--threads`

## Check the proofs

From the repository root with Cargo, Node.js and WABT on PATH

```bash
set -euo pipefail
root=$PWD
(cd antt && cargo build --locked -p antt)
for project in . shared model core output; do
    (cd "tools/wasm/proofs/$project" && "$root/antt/target/debug/antt" check --no-cache src)
done
node tools/wasm/proofs/check.mjs
```

With the installed candidate from the comparison above, check a program that returns 42

```bash
mkdir "$work/entry"
printf 'fn main() -> u8 { 20 + 22 }\n' > "$work/entry/main.rt"
(cd "$work/entry" && "$work/installed/bin/rattle-wasm" build)
export RATTLE_WASM_STAGE="$work/installed/stage"
node "$root/tools/wasm/proofs/check-entry.mjs" "$work/entry"
node --test "$root/tools/wasm/tests/entry.test.mjs"
```

The check reports `scope: u8-entry` and `result: 42` while the full translation remains `unchecked`

The [negative test](tests/entry.test.mjs) changes a literal from 42 to 43 and runs the changed module, then asks AnTT to check the original claim against those bytes

## Upstream and local changes

| Source | Selected change |
|---|---|
| [Brendan Irvine-Broque](https://github.com/irvinebroque/rattle/commit/90a02dd1b1bdf1622ec9a140dea9759b6d3794d3) | Compare the [math functions and arguments](tests/exports/) with the installed library build |
| [mikamika06](https://github.com/ever-guild/rattle/blob/eddf482896cb6552ec5566c951a60f856d181f8c/host/threads.mjs) | Reuse worker slots with atomics in [Node.js and browsers](host.mjs), retain the local worker limit |
| [Jerry Xiao](https://github.com/i098/rattle.wasm/blob/a36819b40ee1fd2b7144deb1eeb7bb449dc793e8/rattle/compiler/backend/codegen/wasm64/src/wasi.rt) | Adapt the [Preview 1 signatures](wasi.mjs) to the wasm32 import checker, leave the separate WASI threads extension out |
| [Gordon Smith](https://github.com/GordonSmith/rattle/tree/b91791ecce2331259048e992ff10a74d8941a5b3/wasm-model) | Use the [integer decoder and machine](proofs/model/) with the [shared byte definitions](proofs/shared/) |
| [David Sancho](https://github.com/davesnx/rattle-wasm/tree/3a544d0cdfa5ec717de353bfa255fca41a83d4da/rattle/logic/wasm-output) | Use the [Core semantics](proofs/core/) and [constant export proof](proofs/output/), keep the target definition local to the proof project |

The [four imports](../../spec/wasm.spec.md#evidence-from-the-fork-imports) retain the original authors and source revisions as merge parents

The models use the repository [Apache license](../../LICENSE) and [notices](../../NOTICE)

[The upstream revision](https://github.com/ever-guild/rattle/tree/eddf482896cb6552ec5566c951a60f856d181f8c) supplies the [MIR generator](vendor/src/), [diagnostic programs](vendor/diagnostic/), [license](vendor/LICENSE) and [notices](vendor/NOTICE)

The [import commit](https://github.com/ever-guild/rattle/commit/bdd7d02fa7ee17de8c3611a5136d5cec2940840e) keeps the upstream history as its second parent, including the original authors and commit IDs

Follow the original paths to review the generator and diagnostic changes before the import

```bash
git log eddf482896cb6552ec5566c951a60f856d181f8c -- src tests/rattle
git diff bdd7d02fa HEAD -- tools/wasm/vendor
```

The [build script](prepare.sh) adapts the upstream crate order and builds the generator with Rattle from the matching source and compiler

Local changes check addresses and worker entry indices before narrowing, bound page ranges and memory, and use an explicit unreachable instruction for a blocked single-thread wait so the trap import is reserved for unsupported lowering

The build uses a relative source path for the generator. Moving the checkout keeps the generator binary identical with the same compiler and library inputs

The module hashes therefore differ from the unmodified pilot

The restricted Node host, binary inspection, comparison against independent expectations, packaging and release checks live in this repository
