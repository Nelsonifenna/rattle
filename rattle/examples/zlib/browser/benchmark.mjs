const now = () => performance.now();
const KiB = 1024;
const batchSize = 4;
const host = globalThis.process?.version ?? navigator.userAgent;

function resolution() {
    let last = now(), tick = Infinity;
    for (let i = 0; i < 100000; i++) {
        const time = now();
        if (time > last) tick = Math.min(tick, time - last);
        last = time;
    }
    return Number.isFinite(tick) ? tick : null;
}

async function hash(bytes) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function read(url) {
    if (url.protocol === "file:") return (await import("node:fs")).readFileSync(url);
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`Cannot load ${url}: ${response.status}`);
    return response.arrayBuffer();
}

async function load(directory) {
    const base = new URL(directory, import.meta.url);
    const adapter = new URL("codec.mjs", base);
    const { codec, verify } = await import(adapter);
    const bytes = await read(new URL("zip.wasm", base));
    const module = await WebAssembly.compile(bytes);
    if (!WebAssembly.Module.exports(module).some(e => e.name === "alloc")) await verify(bytes);
    return { adapter, bytes, module, zip: codec(module) };
}

async function transform(bytes, stream) {
    const result = new Blob([bytes]).stream().pipeThrough(stream);
    return new Uint8Array(await new Response(result).arrayBuffer());
}

async function check(plain, output, decode) {
    if (!(output instanceof Uint8Array)) throw new Error("Incorrect benchmark output: expected a Uint8Array");
    const decoded = decode ? output : await transform(output, new DecompressionStream("deflate"));
    if (plain.length !== decoded.length || plain.some((byte, i) => byte !== decoded[i]))
        throw new Error("Incorrect benchmark output");
}

export async function first(directory, input, direction, level = 6) {
    if (!(input instanceof Uint8Array) || input.length !== 4 * KiB || !["encode", "decode"].includes(direction))
        throw new Error("Expected a 4 KiB input and encode or decode");
    const decode = direction === "decode";
    const stream = decode && await transform(input, new CompressionStream("deflate"));
    const start = now();
    const { zip, bytes, adapter } = await load(directory);
    const output = decode ? zip.decompress(stream, input.length) : zip.compress(input, level);
    const ms = now() - start;
    const packed = decode ? stream : output;
    await check(input, output, decode);
    return { host, direction, level: decode ? null : level, ms, clockMs: resolution(), moduleBytes: bytes.byteLength,
        packedBytes: packed.length, adapterHash: await hash(await read(adapter)),
        moduleHash: await hash(bytes), inputHash: await hash(input), streamHash: await hash(packed) };
}

export async function startup(baseline, candidate, input, level = 6) {
    const { spawnSync } = await import("node:child_process");
    const script = `
        import { readFileSync } from "node:fs";
        import { first } from ${JSON.stringify(import.meta.url)};
        const [, directory, direction, level] = process.argv;
        console.log(JSON.stringify(await first(directory, readFileSync(0), direction, Number(level))));
    `;
    const samples = [], rows = [];
    for (const direction of ["encode", "decode"]) {
        const pairs = [];
        for (let round = 0; round < 30; round++) {
            const pair = [];
            for (const i of round % 2 ? [1, 0] : [0, 1]) {
                const directory = [baseline, candidate][i];
                const child = spawnSync(process.execPath, ["--input-type=module", "-e", script,
                    directory, direction, String(level)], { input, encoding: "utf8" });
                if (child.error) throw child.error;
                if (child.status !== 0) throw new Error(child.stderr || `Startup failed: ${child.signal}`);
                pair[i] = JSON.parse(child.stdout);
            }
            if (direction === "decode" && pair[0].streamHash !== pair[1].streamHash)
                throw new Error("Different startup streams");
            samples.push({ round, direction, pair });
            pairs.push(pair.map(result => result.ms));
        }
        for (const percentile of [50, 95])
            rows.push({ direction, path: "first", length: input.length, level: direction === "encode" ? level : null,
                ...compare(pairs, "ms", percentile) });
    }
    return { host, rows, samples };
}

function batch(wasm, decode) {
    const fn = decode ? wasm.decompress ?? wasm.decode : wasm.compress_level ?? wasm.encode;
    const functions = wasm.alloc ? [fn, wasm.reset, wasm.alloc] : [fn];
    const vector = values => [values.length, ...values];
    const words = n => vector(Array(n).fill(0x7f));
    const type = (params, results) => [0x60, ...words(params), ...words(results)];
    const types = functions.map(f => type(f.length, f === wasm.reset ? 0 : 1));
    const imports = functions.map((_, i) => [0, 1, 48 + i, 0, i]);
    const body = [0];
    let param = wasm.alloc ? 1 : 0;
    for (let i = 0; i < batchSize; i++) {
        if (wasm.alloc) body.push(0x10, 1, 0x20, 0, 0x41, 8, 0x10, 2, 0x1a);
        for (let j = 0; j < fn.length; j++) body.push(0x20, param++);
        body.push(0x10, 0);
    }
    body.push(0x0b);
    types.push(type(param, batchSize));
    const section = (id, entries) => [id, ...vector([entries.length, ...entries.flat()])];
    const module = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0,
        ...section(1, types), ...section(2, imports), ...section(3, [imports.length]),
        ...section(7, [[0, 0, imports.length]]), ...section(10, [vector(body)])));
    return new WebAssembly.Instance(module, { "": functions }).exports[""];
}

function resident(wasm, run, inputs, level, capacity) {
    const headers = wasm.alloc ? 32 * batchSize : 0;
    const size = inputs.reduce((sum, input) => sum + input.length + capacity, headers);
    if (wasm.alloc) wasm.reset();
    const base = wasm.alloc ? wasm.alloc(size, 8) : 16 * KiB ** 2;
    const extra = base + size - wasm.memory.buffer.byteLength;
    if (extra > 0) wasm.memory.grow(Math.ceil(extra / 65536));
    const args = wasm.alloc ? [size] : [], outputs = [];
    let source = base + headers;
    for (const [i, input] of inputs.entries()) {
        new Uint8Array(wasm.memory.buffer, source, input.length).set(input);
        const output = source + input.length;
        const ranges = [source, input.length, output, capacity];
        if (wasm.alloc) {
            const header = base + 32 * i;
            const view = new DataView(wasm.memory.buffer, header, 32);
            ranges.forEach((n, j) => view.setBigUint64(j * 8, BigInt(n), true));
            args.push(header);
            if (level !== null) args.push(level);
            args.push(header + 16);
        } else {
            args.push(...ranges);
            if (level !== null) args.push(level);
        }
        outputs.push(output);
        source = output + capacity;
    }
    const start = now();
    const lengths = run(...args);
    const ms = now() - start;
    const results = lengths.map((length, i) => {
        if (length < 0 || length > capacity) throw new Error(`Unexpected codec result: ${length}`);
        return new Uint8Array(wasm.memory.buffer, outputs[i], length).slice();
    });
    return { ms, results };
}

function statistic(sorted, weights, percentile) {
    const end = percentile === 95 ? Math.ceil(sorted.length * 0.95) : Math.floor(sorted.length / 2) + 1;
    const start = percentile === 50 && sorted.length % 2 === 0 ? end - 1 : end;
    let count = 0, lower;
    for (const sample of sorted) {
        count += weights[sample.round];
        if (count >= start) lower ??= sample.value;
        if (count >= end) return (lower + sample.value) / 2;
    }
    throw new Error("Incomplete benchmark sample");
}

export function compare(pairs, unit, percentile = 50) {
    if (!["MiB/s", "ms", "µs"].includes(unit) || ![50, 95].includes(percentile))
        throw new Error("Expected MiB/s, ms or µs and percentile 50 or 95");
    const rounds = pairs.map(pair => pair.map(side => Array.isArray(side) ? side : [side]));
    const calls = rounds[0]?.[0]?.length;
    if (!calls || rounds.some(pair => pair.length !== 2 || pair.some(side =>
        side.length !== calls || side.some(n => !Number.isFinite(n) || n <= 0))))
        throw new Error("Expected positive paired measurements. Check clock resolution.");
    const sorted = [0, 1].map(i => rounds.flatMap((pair, round) =>
        pair[i].map(value => ({ round, value }))).sort((a, b) => a.value - b.value));
    const weights = Array(pairs.length).fill(1);
    const values = () => sorted.map(side => statistic(side, weights, percentile));
    const ratio = ([base, candidate]) => unit === "MiB/s" ? candidate / base : base / candidate;
    const [base, candidate] = values();
    let seed = 1;
    const intervals = Array.from({ length: 2000 }, () => {
        weights.fill(0);
        for (let i = 0; i < pairs.length; i++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            weights[Math.floor(seed / 2 ** 32 * pairs.length)]++;
        }
        return ratio(values());
    }).sort((a, b) => a - b);
    const low = intervals[49], high = intervals[1949];
    const decision = low > 1.05 ? "gain" : high < 0.95 ? "loss" : low < 0.95 ? "rerun" : "within tolerance";
    return { unit, percentile, base, candidate, ratio: ratio([base, candidate]), low, high, decision };
}

export async function warm(baseline, candidate, input, level = 6) {
    const rounds = 10, warmup = 3;
    if (!(input instanceof Uint8Array) || input.length < (rounds + warmup) * 64 * KiB)
        throw new Error("Supply at least 832 KiB of input as a Uint8Array");
    const span = Math.floor(input.length / (rounds + warmup));
    const clockMs = resolution();
    const builds = [], instances = [], rows = [], samples = [];
    for (const directory of [baseline, candidate]) {
        const { bytes, module, zip, adapter } = await load(directory);
        const wasm = new WebAssembly.Instance(module).exports;
        instances.push({ zip, wasm, encode: batch(wasm, false), decode: batch(wasm, true) });
        builds.push({ adapter: adapter.href, adapterHash: await hash(await read(adapter)),
            moduleBytes: bytes.byteLength, moduleHash: await hash(bytes),
            residentBytes: wasm.memory.buffer.byteLength, batchesWithGrowth: 0 });
    }
    for (const [length, calls] of [[Math.min(64 * KiB, Math.floor(span / batchSize)), batchSize],
        [4 * KiB, 1000], [32 * KiB, 1000]]) {
        const throughput = calls === batchSize;
        const unit = throughput ? "MiB/s" : "µs";
        const measurements = new Map();
        for (let round = -warmup; round < rounds; round++) {
            const plain = Array.from({ length: calls }, (_, i) => {
                const start = (round + warmup) * span + Math.floor(i * (span - length) / (calls - 1));
                return input.subarray(start, start + length);
            });
            const streams = [];
            for (const bytes of plain) streams.push(await transform(bytes, new CompressionStream("deflate")));
            for (const direction of ["encode", "decode"]) {
                const decode = direction === "decode";
                const inputs = decode ? streams : plain;
                for (const path of throughput ? ["js", "resident"] : ["js"]) {
                    const pair = [], packedBytes = [], times = [];
                    for (const index of round % 2 ? [1, 0] : [0, 1]) {
                        const { zip, wasm } = instances[index];
                        let results, ms;
                        if (path === "resident") {
                            const capacity = decode ? length : Number(wasm.compress_bound(wasm.alloc ? BigInt(length) : length));
                            ({ results, ms } = resident(wasm, instances[index][direction], inputs, decode ? null : level, capacity));
                            const build = builds[index];
                            if (wasm.memory.buffer.byteLength > build.residentBytes) {
                                build.residentBytes = wasm.memory.buffer.byteLength;
                                build.batchesWithGrowth++;
                            }
                        } else {
                            results = new Array(calls);
                            if (!throughput) times[index] = new Array(calls);
                            const start = now();
                            for (let i = 0; i < calls; i++) {
                                const before = throughput ? 0 : now();
                                results[i] = decode ? zip.decompress(inputs[i], length) : zip.compress(inputs[i], level);
                                if (!throughput) times[index][i] = (now() - before) * 1000;
                            }
                            ms = now() - start;
                        }
                        for (let i = 0; i < calls; i++) await check(plain[i], results[i], decode);
                        pair[index] = ms;
                        packedBytes[index] = (decode ? streams : results).map(bytes => bytes.length);
                    }
                    if (round < 0) continue;
                    const sample = { round, direction, path, length, calls, ms: pair, us: times, packedBytes };
                    samples.push(sample);
                    const key = `${direction}:${path}`;
                    if (!measurements.has(key)) measurements.set(key, []);
                    measurements.get(key).push(sample);
                }
            }
        }
        for (const [key, observations] of measurements) {
            const [direction, path] = key.split(":");
            const coarse = !throughput && (!clockMs || observations.some(s => s.us.some(side => side.includes(0))));
            const pairs = observations.map(s => throughput ? s.ms.map(ms => length * calls * 1000 / (ms * KiB ** 2))
                : coarse ? s.ms.map(ms => ms * 1000 / calls) : s.us);
            for (const percentile of throughput || coarse ? [50] : [50, 95])
                rows.push({ direction, path, length, calls, batchMeans: coarse, level: direction === "encode" ? level : null,
                    ...compare(pairs, unit, percentile) });
        }
    }
    return { host, builds, level, clockMs, inputHash: await hash(input), rows, samples };
}
