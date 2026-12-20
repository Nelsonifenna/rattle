# A Verified zlib in Rattle

This example performs the [lean-zip experiment](https://leodemoura.github.io/static/etaps2026/#/1) in Rattle, implementing a compressor and decompressor for the `zlib` format (RFC 1950 and 1951) in Rattle and proven correct down to the x86 executable. The goal is not to release a better `zlib`, but to show that Rattle can enable verification of an implementation against a small specification, as well as that the implementation can be aggressively optimized to achieve high performance. We provide three implementations of the compressor and decompressor that all prove the same theorem: a translation of lean-zip's algorithm, a faster algorithm, and the faster algorithm with hand-written, inline AVX-512 assembly.

```sh
bazel build //examples/zlib:programs --define=variant=faster  # or lean-zip, or assembly
echo hello | bazel-bin/examples/zlib/compress/compress | bazel-bin/examples/zlib/decompress/decompress
```

## Compute the compression bound with `wasm-js`

From `rattle/`, use the [built compiler](../../README.md#building-from-source) and Node.js 22 to compute the output space needed for 65,535 input bytes:

```sh
build/rattle build --unproved --target wasm-js --crate-name zip \
    --wasm-export compress_bound --output build/bound.wasm zip=examples/zlib/zip/src/wasm.rt
node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const { instance } = await WebAssembly.instantiate(readFileSync("build/bound.wasm"));
    console.log(instance.exports.compress_bound(65535) >>> 0);
'
```

This prints `65551`, the buffer capacity to reserve. The compressed stream can be shorter. Before calling Wasm, check that the input length is an integer from `0` through `2147483647`. Use `>>> 0` to read the result as an unsigned 32-bit byte count.

This experimental, unproved module exports only `compress_bound`. It shares the [size calculation](zip/src/bound.rt) with the native codec.

## Compute Adler-32 with `wasm-js`

From `rattle/`, build the [portable checksum](../../third_party/adler2/checksum/src/lib.rt) with the example's [minimal `core`](wasm/core.rt). This unproved build uses the Rattle body of `block` and skips its x86 assembly.

```sh
build/rattle build --unproved --target wasm-js --library-crates core \
    --crate-name checksum --wasm-export adler32 --output build/adler32.wasm \
    core=examples/zlib/wasm/core.rt checksum=third_party/adler2/checksum/src/wasm.rt,core
node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const { instance } = await WebAssembly.instantiate(readFileSync("build/adler32.wasm"));
    const { memory, adler32 } = instance.exports;
    const input = new TextEncoder().encode("Wikipedia");
    const offset = 16 * 1024 * 1024;
    new Uint8Array(memory.buffer, offset, input.length).set(input);
    console.log((adler32(offset, input.length) >>> 0).toString(16));
'
```

This prints `11e60398`. The first 16 MiB belong to the stack. The next 64 KiB are available for input. For larger buffers, call `memory.grow(pages)` before creating the byte view. Each additional page holds 64 KiB.

## Compress and decompress with `wasm-js`

From `rattle/`, use Node.js 22 and the [built compiler](../../README.md#building-from-source) to package the [encoder](wasm/encode.rt), [decoder](wasm/decode.rt) and JavaScript adapter. The Wasm build is **experimental and unproved**. The x86 theorem below does not cover it.

```sh
ZLIB_PACKAGE=$(node examples/zlib/browser/build.mjs) || exit 1
export ZLIB_PACKAGE
node --test examples/zlib/browser/codec.test.mjs
node --input-type=module -e '
    import assert from "node:assert/strict";
    import { inflateSync } from "node:zlib";
    const { load } = await import(`${process.env.ZLIB_PACKAGE}/codec.mjs`);
    const zip = await load();
    const input = new TextEncoder().encode("hello from Rattle\n".repeat(4096));
    const stream = zip.compress(input, 6);
    assert.deepEqual(zip.decompress(stream, input.length), input);
    assert.deepEqual(new Uint8Array(inflateSync(stream)), input);
    console.log(input.length, stream.length);
'
```

This prints the input and compressed sizes in bytes, currently `73728 598`. The [build command](browser/build.mjs) prints the path of a versioned directory under `build/zlib/`. Deploy that directory as a unit. Keep the previous directory to roll back. `load()` checks `manifest.json` for ABI version, signatures, features, limits and matching SHA-256 hashes of `codec.mjs` and `zip.wasm`. Use a trusted source for the package: these checks detect mismatched files and do not authenticate a publisher.

The adapter passes separate byte ranges between 16 MiB and 80 MiB of memory. It refreshes views after memory growth and copies out only the written prefix. The private `compress_level(src, length, dst, capacity, level)` and `decompress(src, length, dst, capacity)` exports return the number of bytes written, `-1` for insufficient space or `-2` for an invalid level or stream. The decoder accepts stored, fixed and dynamic DEFLATE blocks and checks the header, final byte count and Adler-32 trailer. It accepts one complete stream without a preset dictionary.

`compress(src, length, dst, capacity)` selects level 0, which [stores the input verbatim](../../third_party/lean-zip/lean_blocks/src/stored.rt). Levels 1–8 use lean-zip’s [direct, greedy and lazy searches](../../third_party/lean-zip/lean_matches/src/wasm.rt). Levels 9 and 10 also compare a [backward parse](../../third_party/lean-zip/lean_optimal/src/wasm.rt) with the lazy search. The Wasm encoder uses fixed Huffman codes and falls back to stored blocks when the compressed data would fill the bound. Native lean-zip can also use dynamic Huffman codes and choose search settings based on the input, so the streams can differ.

## Run lean-zip in a browser

After building the [package](#compress-and-decompress-with-wasm-js), serve it on localhost:

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$ZLIB_PACKAGE"
```

Open [localhost:8000](http://127.0.0.1:8000/). Edit the text or choose a file up to 1 MiB. **Compress & verify** runs both directions in a worker and compares every byte. When the browser supports compression streams, it also decodes Rattle's output and supplies a second stream for Rattle to decode.

### Compare with the stage-0 prototype

For the original [reference compiler](../../reference/stage0/README.md#experimental-webassembly-output), run these commands from `rattle/` with `antt` on `PATH`. This separate build uses 64-bit slice fields and needs about 17 GB to resolve `std`. Its [crate list](browser/crates) selects lean-zip and the [portable Rattle checksum](format/src/adler32.rt).

```sh
reference/stage0/stage0.sh --unproved --wasm examples/zlib/browser/crates \
    examples/zlib/browser/zip.wasm zip::compress_bound browser::encode browser::decode
env -u ZLIB_PACKAGE node --test examples/zlib/browser/codec.test.mjs
python3 -m http.server 8000 --bind 127.0.0.1 --directory examples/zlib/browser
```

### Call the codec from JavaScript

Use `await load()` from the packaged `codec.mjs`. For stage 0, pass the compiled `zip.wasm` module to `codec(module)` from [codec.mjs](browser/codec.mjs). Keep the returned object for repeated calls. Both methods accept an unshared `Uint8Array` and return an independent `Uint8Array` that you can keep across calls.

- `compress(input, level = 6, capacity)` accepts up to 16 MiB at levels 0–10. Omit `capacity` to use the encoder's bound. A smaller limit fails before the encoder allocates output.
- `decompress(stream, capacity)` accepts up to 32 MiB of compressed data. Set `capacity` to the maximum output size in bytes. Both methods cap capacity at 32 MiB.

A short destination throws `RangeError`. A malformed stream can report an invalid stream or a short destination. Neither error returns partial data. You can retry on the same object. After a Wasm trap, the adapter creates a fresh instance for the next call.

### Check a package across browsers

Use the directory name from a trusted build. Before importing the adapter, Node checks the package contents against the digest in that name. This checks which build you are testing. It gives no proof that the compiler preserved the source program's behavior.

From `rattle/`, run the [host tests](browser/qualify.mjs) in Node and generate a test page beside the package:

```sh
node examples/zlib/browser/qualify.mjs "$ZLIB_PACKAGE"
python3 -m http.server 8000 --bind 127.0.0.1 --directory build/zlib
```

Open the printed path on `http://127.0.0.1:8000` in each browser. Save each report under a separate name. Record the browser and OS versions alongside it: a user agent alone cannot distinguish Safari from other WebKit builds. On a different machine, serve the same page and versioned directory together.

Pass the saved reports back to Node for an independent check:

```sh
node examples/zlib/browser/qualify.mjs "$ZLIB_PACKAGE" chromium.json firefox.json safari.json
```

Each host tests 55 round trips across levels 0–10, checks error recovery and decodes stored, fixed and dynamic blocks from Node. The verifier links a Wasm module that imports the four expected function signatures and the memory. Linking must succeed with the advertised maximum and fail with one page less. The verifier also calls `compress` and `decompress` directly on a known one-byte example because the adapter uses `compress_level` for all levels.

Node checks the manifest and fixture hashes, then requires its decoder to consume every byte of every saved stream and recover the original input. Keep the reports and the `qualify-…-node.json` file beside the package.

### Compare two builds

From `rattle/`, pass a [corpus file](benchmark/README.md#data) of at least 832 KiB, two directory URLs ending in `/` and a compression level. Keep the files unchanged. Run with the same directory twice first. If any ratio differs from 1 by more than 5%, repeat on an idle machine before comparing builds.

```sh
node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { startup, warm } from "./examples/zlib/browser/benchmark.mjs";
    const [file, base, candidate, level] = process.argv.slice(1);
    const input = readFileSync(file);
    const first = await startup(base, candidate, input.subarray(0, 4096), Number(level));
    const steady = await warm(base, candidate, input, Number(level));
    console.log(JSON.stringify({ first, steady }));
' INPUT file:///path/to/base/ file:///path/to/candidate/ 6 > timings.json
```

Repeat for levels 1, 6 and 10, saving each report separately. Record the OS, CPU, power settings, compiler revision and build flags with the report. Check the host version, file hashes, encoded sizes and raw samples before comparing `rows`.

- `startup` times loading the adapter and module through the first 4 KiB result. It runs 30 pairs of fresh Node processes per direction.
- `warm` uses three warmup batches and ten measured pairs, alternating which build runs first. It checks every output outside the timer. `js` throughput includes copies. `resident` preloads four pieces and times one call to a Wasm module that runs the four requests. `residentBytes` and `batchesWithGrowth` track memory size and batches that grew it, including warmup.
- For 4 KiB and 32 KiB requests, `warm` times 1,000 individual calls per size and direction in each round. If the clock cannot resolve individual calls, `batchMeans` is true and the report omits p95.

In a browser, import [benchmark.mjs](browser/benchmark.mjs) from localhost and call `warm(base, candidate, bytes, level)` with HTTP directory URLs. For startup, run `first(directory, bytes, direction, level)` in a fresh page with caches cleared for each measurement. Supply exactly 4 KiB of plain input. Collect 30 pairs each for `"encode"` and `"decode"`, alternating order.

Ratios above 1 favor the candidate. Each 95% interval resamples whole pairs 2,000 times. Keep the current default unless at least one interval lies above 1.05 and all lower bounds reach 0.95. Rerun uncertain cases.

## The Top-Level Theorem

We define the correctness of the encoder and decoder by implementing a compact and slow reference decoder, which is about 500 lines of ordinary Rattle code that follows the RFCs. Contracts refer to it through `twin`, a copy in AnTT that we discuss at the end. The decoder starts in [`format/src/zlib.rt`](format/src/zlib.rt).

```rattle
pub fn decode(stream: &[u8]) -> Option<Vec<u8>>
    ensures { result ≡ twin.decode stream.now }
{
    let &[cmf, flg, ..] = stream else { return None };
    require(is_header(cmf, flg))?;
    let mut rest = &stream[2..];
    let out = inflate(&mut rest)?;
    require(rest == adler32(&out).to_be_bytes().as_slice())?;
    Some(out)
}
```

The core of the format is the loop in [`format/src/deflate.rt`](format/src/deflate.rt), where each symbol is a byte, the end of a block, or a copy of earlier output.

```rattle
fn symbols(literals: &Code, distances: &Code, mut out: Vec<u8>, input: &mut Bits) -> Option<Vec<u8>>
    ensures { result leaving input.new ≡ twin.symbols literals.now distances.now out input.old }
{
    loop {
        let s = literals.symbol(input)?;
        if s < 256 {
            out.push(s as u8);
        } else if s == 256 {
            return Some(out);
        } else {
            let len = match_length(s, input)?;
            let distance = match_distance(distances.symbol(input)?, input)?;
            require(distance <= out.len())?;
            copy_back(len, distance, &mut out);
        }
    }
}
```

The correctness theorem is then the contracts of `compress` and `decompress` in [`zip/src/lib.rt`](zip/src/lib.rt). As in zlib, both write into a buffer provided by the caller. `compress` writes a stream that the reference decodes to the input. `decompress` writes what the reference returns whenever that fits in the buffer, and returns an error otherwise: `TooSmall` if the buffer filled up before the stream ended, or `Invalid` if the stream is malformed. The contract also allows `TooSmall` for any malformed stream. The crate is marked `#![total]`, so both functions are additionally proven to terminate and to never panic. The only way for them to fail is to run out of heap or stack memory.

```rattle
pub fn compress(data: &[u8], level: u8, out: &mut [u8]) -> usize
    requires { twin.stored_size (length data.now) ≤ length out.old }
    ensures decodes { twin.decode (take result out.new) ≡ Some data.now }
    ensures short { result ≤ twin.stored_size (length data.now) }
    ensures window { take 1 (take result out.new) ≡ [ 0x78 ] }

pub fn decompress(stream: &[u8], out: &mut [u8]) -> Result<usize, Error>
    ensures {
        elim result [
          | Ok n ↦ (n ≤ length out.new) × (twin.decode stream.now ≡ Some (take n out.new))
          | Err Error.Invalid ↦ twin.decode stream.now ≡ None
          | Err Error.TooSmall ↦ (all : List ℕ) → twin.decode stream.now ≡ Some all → length out.new < length all
        ]
    }
```

The round-trip theorem in [`round_trip/src/main.rt`](round_trip/src/main.rt) follows from these two contracts, and needs no hand-written proof.

```rattle
fn round_trip(data: &[u8], level: u8) -> Option<Vec<u8>>
    ensures { result ≡ Some data.now }
{
    let mut stream = Vec::zeroed(compress_bound(data.len()));
    let len = compress(data, level, &mut stream);
    let mut back = Vec::zeroed(data.len());
    let len = decompress(&stream[..len], &mut back).ok()?;
    back.truncate(len);
    Some(back)
}
```

## Three Implementations

Having defined the top-level theorem, we provide three implementations that all satisfy it, ordered below from the most direct to the most optimized. `compress` and `decompress` only handle the header and the checksum, so the implementations differ in `deflate` and `inflate`, whose contracts are defined once in [`common/specs/Claims.antt`](common/specs/Claims.antt).

```antt
-- `stream` is a deflate stream for `content`, whatever follows it.
abbrev pub Deflates : (content stream : List ℕ) → Type 0
Deflates content stream = (rest : List ℕ) → inflate (stream ++ rest) ≡ some (content, rest)

-- Stored blocks for n bytes take no more bytes than this.
abbrev pub deflate_bound : ℕ → ℕ
deflate_bound n = n + 5 * (n / 65535 + 1)

-- The first n bytes of `out` are such a stream, which is no longer than stored blocks.
abbrev pub Deflated : (content out : List ℕ) (n : ℕ) → Type 0
Deflated content out n = Deflates content (take n out) × (n ≤ deflate_bound (length content))

-- An answer for the deflate stream at the start of `input`: the counts of bytes written and read.
abbrev pub Inflates : (input out : List ℕ) → Result (ℕ × ℕ) Error → Type 0
Inflates input out (Ok n) =
    (inflate input ≡ some (take n.0 out, drop n.1 input)) × n.0 ≤ length out × n.1 ≤ length input
Inflates input out (Err Error.Invalid) = inflate input ≡ none
Inflates input out (Err Error.TooSmall) =
    (all : List ℕ × List ℕ) → inflate input ≡ some all → length out < length all.0
```

Each implementation declares these two functions with the same contracts.

**1. lean-zip's algorithm.** [`variants/lean_zip`](variants/lean_zip/src/lib.rt) calls our Rattle version of lean-zip's [encoder](../../third_party/lean-zip/lean_deflate/src/lib.rt) ([proof](../../third_party/lean-zip/lean_deflate/proofs/Lib.antt)) and [decoder](../../third_party/lean-zip/lean_inflate/src/lib.rt) ([proof](../../third_party/lean-zip/lean_inflate/proofs/Blocks.antt)).

```rattle
pub fn deflate(data: &[u8], level: u8, out: &mut [u8]) -> usize
    requires { deflate_bound (length data.now) ≤ length out.old }
    ensures { Deflated data.now out.new result }
{
    lean_deflate::deflate(data, level, out)
}

pub fn inflate(input: &[u8], out: &mut [u8]) -> Result<(usize, usize), Error>
    ensures { Inflates input.now out.new result }
{
    lean_inflate::inflate(input, out)
}
```

**2. A faster algorithm.** [`variants/faster`](variants/faster/src/lib.rt) calls the faster [encoder](deflate/src/lib.rt) ([proof](deflate/proofs/Lib.antt)) and [decoder](inflate/src/lib.rt) ([proof](inflate/proofs/Blocks.antt)) that use a different algorithm than lean-zip, tuned mainly on lean-zip's benchmark set (Silesia and Canterbury).

```rattle
pub fn deflate(data: &[u8], level: u8, out: &mut [u8]) -> usize
    requires { deflate_bound (length data.now) ≤ length out.old }
    ensures { Deflated data.now out.new result }
{
    deflate::deflate(data, level, Kernels::None, out)
}

pub fn inflate(input: &[u8], out: &mut [u8]) -> Result<(usize, usize), Error>
    ensures { Inflates input.now out.new result }
{
    inflate::inflate(input, out)
}
```

**3. Inline assembly.** [`variants/assembly`](variants/assembly/src/lib.rt) calls the same two, but uses inline assembly for certain components of the implementation, which yields moderate speedup in some cases. Importantly, the inline x86 assembly is *still verified against the specification*!

```rattle
pub fn deflate(data: &[u8], level: u8, out: &mut [u8]) -> usize
    requires { deflate_bound (length data.now) ≤ length out.old }
    ensures { Deflated data.now out.new result }
{
    deflate::deflate(data, level, Kernels::Avx512, out)
}

pub fn inflate(input: &[u8], out: &mut [u8]) -> Result<(usize, usize), Error>
    ensures { Inflates input.now out.new result }
{
    inflate::inflate(input, out)
}
```

A caller only sees these contracts, so swapping implementations is a choice in [`BUILD.bazel`](BUILD.bazel), and no proof above them changes.

## The Algorithms

**Compression.** Most of a compressor is heuristics for finding repeated data, and these need no functional specification. The search can only emit output through [`Blocks`](blocks/src/lib.rt), whose contracts require each token to describe the next bytes of the input. A poor heuristic can then produce a larger stream, but never a wrong one.

```rattle
pub fn repeat(&mut self, distance: usize, len: usize)
    requires room { 0 < self.old.room }
    requires next { specs.IsMatch self.old.input self.old.at distance len }
    ensures kept { specs.Keeps self.old self.new }
    ensures moves { (self.new.at ≡ self.old.at + len) × (self.new.room + 1 ≡ self.old.room) }
```

lean-zip follows zlib at its middle levels: it [walks a chain](../../third_party/lean-zip/lean_matches/src/chains.rt) of earlier positions with the same hash, and [takes a match](../../third_party/lean-zip/lean_matches/src/lazy.rt) unless a better one starts just after it. From level 6 on, the faster algorithm instead works on 4 KiB of input at a time. It [links](deflate/src/links.rt) each position to an earlier candidate, and [`plan`](deflate/src/planned.rt) then walks backward, choosing at each position the step that makes the rest cheapest under [estimated prices](deflate/src/prices.rt). `plan` has no `ensures` clause at all. A final pass follows the plan and compares each match against the input, which is what the contract of `repeat` requires.

```rattle
'steps: while at < stop {
    let step = steps[at - from];
    let (len, distance) = ((step & 0x1ff) as usize, (step >> 16 & 0x7fff) as usize + 1);
    if len >= 3 && distance <= at {
        let len = checked(data, at, data.len() - at, distance, len);
        if len >= 3 {
            blocks.repeat(distance, len);
            at += len;
            continue;
        }
    }
    blocks.literal(data[at]);
    at += 1;
}
```

**Decompression.** The reference decoder reads one symbol at a time. The faster decoder builds [tables](inflate/src/tables.rt) in which one entry can hold two literals or an entire match, and [its inner loop](inflate/src/symbols.rt) applies either kind without branching on which it is. Here nothing can be checked after the fact, so the proof is a simulation: [every entry](inflate/specs/Entries.antt) is shown to advance the reference decoder by the same bits and to produce the same bytes.

## Inline Assembly

The `assembly` variant adds six kernels written as [`asm fn`s](../../logic/assembly/README.md). It also restructures the search at levels 1, 2, 6 and 7 to suit them. Each kernel has a contract, machine code and a Rattle body, and both the machine code and the body are proven equal to [a twin](deflate/specs/Passes.antt). Callers only see the contract, so the theorems above cover the executable with the assembly linked in. The shortest kernel (abridged) hashes eight positions of the input per iteration, and its proof is in [`HashPass.antt`](deflate/proofs/HashPass.antt).

```rattle
asm fn hash_pass(data: &[u8], from: usize, key: u64, hashes: &mut [u64; STRETCH])
    requires { from + types.STRETCH + 56 ≤ length data.now }
    ensures { hashes.new ≡ specs.hash_pass data.now from key }
    for "x86-64-v4+vbmi2+vnni+vpopcntdq" {
        machine_code [
            -- … setup …
          label turn,
            vpermb zmm0 zmm2 (indexed rdi rax 1 0),
            vpmullq zmm0 zmm0 zmm3,
            vpaddq zmm0 zmm0 zmm1,
            vmovdqu64 (indexed r8 rax 8 0) zmm0,
            vpaddq zmm1 zmm1 zmm4,
            add rax (imm 8),
            cmp rax (imm 1024),
            jb turn,
            vzeroupper,
            ret
        ]
    }
{
    let mut i = 0;
    'places: while i < STRETCH {
        hashes[i] = hash(data, from + i, key);
        i += 1;
    }
}
```

The kernels are in [`deflate/src/passes.rt`](deflate/src/passes.rt), [`deflate/src/wide_plan.rt`](deflate/src/wide_plan.rt), [`blocks/src/wide.rt`](blocks/src/wide.rt) and [`checksum/src/lib.rt`](../../third_party/adler2/checksum/src/lib.rt).

## Performance (preliminary)

Our evaluation follows lean-zip's: we run every compression level of each library, and plot compression speed against compressed size. We compare against lean-zip and six unverified libraries: zlib, zlib-ng, zlib-rs, miniz_oxide, libdeflate and Intel's ISA-L. As in lean-zip's benchmark, the graphs time raw deflate, since lean-zip's checksum is not tuned. We show lean-zip both as it ships and rebuilt with profile-guided optimization like the others (`lean-zip-pgo`). Unlike lean-zip's benchmark, no process sees the same file twice. The provided benchmarking scripts in [`benchmark`](benchmark/README.md) fetch the libraries and data and reproduce these results on an AMD EPYC 9R45 (Zen 5) processor. As stated above, these results are meant to demonstrate what is possible in Rattle, not to claim that this is the best zlib implementation. It was tuned on a single processor (AMD Zen 5), and lacks some features for a full zlib implementation (streaming and preset dictionaries).

Since we tuned our faster implementations on lean-zip's benchmark set, we report results on a held-out set of 42 public files that we did not tune on. 

![Compression on the held-out set](plots/compression.svg)

![Decompression on the held-out set](plots/decompression.svg)

## Connecting Rattle to AnTT

As in the [compiler example](../exprc/README.md), contracts cannot yet call Rattle functions directly, so each function of the reference decoder has a *twin* in AnTT, such as this one in [`format/specs/Zlib.antt`](format/specs/Zlib.antt).

```antt
abbrev pub stream : ByteParser (List ℕ)
stream = do
  cmf ← next
  flg ← next
  require (is_header cmf flg)
  out ← inflate
  expect (trailer out)
  pure out

unfoldable pub decode : List ℕ → Option (List ℕ)
decode = all_of stream
```

The twins do not need to be trusted. The contract of `decode` states that it returns `twin.decode`, so a twin that disagreed with the reference on any stream would fail to prove.

## From Functions to Executables

Finally, the command-line programs state their contracts over the system calls they make, and the Rattle compiler carries the contract of `main` down to the executable running on our x86 model. This is [`compress/src/main.rt`](compress/src/main.rt), where [`Compresses`](compress/specs/Lib.antt) is the contract of `compress` above. [`decompress/src/main.rt`](decompress/src/main.rt) is similar. It retries with a larger buffer until the data fits, and exits with status 2 on an invalid stream.

```rattle
fn main() -> u8
    always io { Own (OnCourse specs.Compresses) io.log }
    ensures io { Exits (λ input stream. (result ≡ 0) × specs.Compresses input stream) (all_calls io.log) result }
{
    let Some(input) = cli::read_input() else {
        return cli::CALL_FAILED
    };
    cli::write_output(&encode(&input, level()))
}
```

[`cli/specs/Filter.antt`](cli/specs/Filter.antt) defines both predicates. `OnCourse` holds at every point of an execution, even one that fails or aborts, and `Exits` holds when the program returns. We do not claim that the programs terminate, since a read or write may block forever.

## What is Trusted

To believe the theorem, a reader needs to read [`zip/src/lib.rt`](zip/src/lib.rt) and the reference decoder in [`format/src`](format/src/lib.rt). For the programs, they also need each `main`, [`compress/specs`](compress/specs/Lib.antt), [`Filter.antt`](cli/specs/Filter.antt) and the standard library's [`Io.antt`](../../library/std/specs/System/Io.antt). That the reference matches the format used in practice cannot be proven, so we [test it against zlib](tests/against_zlib.js) (this needs Bun and `libz.so.1`). It follows zlib where zlib differs from the RFCs, except that it refuses preset dictionaries and bytes after the stream.

## Origin

The specification of deflate, the decoder, the block writer, the checksum and many lemmas began from earlier crates of ours, and [`third_party`](../../third_party) keeps their notices. The search follows zlib, libdeflate and zstd in outline, and so does Adler-32's kernel. The checksum's was a port of the crate `adler2`. `third_party/lean-zip` follows the source of lean-zip (Apache 2.0), rewritten in Rattle. The other crates take only the outline of their theorems from it.
