const MiB = 1024 * 1024;
const limits = Object.freeze({ plain: 16 * MiB, compressed: 32 * MiB, output: 32 * MiB, stack: 16 * MiB,
    heapStart: 80 * MiB, memory: 512 * MiB });
const arities = { compress_bound: 1, compress: 4, compress_level: 5, decompress: 4 };

async function hash(bytes) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export async function manifest(adapter, bytes) {
    const signatures = Object.fromEntries(Object.entries(arities).map(([name, n]) =>
        [name, `(${Array(n).fill("i32").join(",")})->i32`]));
    return {
        target: "wasm-js", abi: 1, status: "experimental-unproved", limits, signatures,
        features: ["multi-value", "bulk-memory"],
        sha256: { "codec.mjs": await hash(adapter), "zip.wasm": await hash(bytes) },
    };
}

async function read(url) {
    if (url.protocol === "file:") return (await import("node:fs/promises")).readFile(url);
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`Cannot load ${url}: ${response.status}`);
    return response.arrayBuffer();
}

export async function verify(bytes) {
    const [adapter, metadata] = await Promise.all(["codec.mjs", "manifest.json"]
        .map(name => read(new URL(name, import.meta.url))));
    const expected = await manifest(adapter, bytes);
    if (JSON.stringify(JSON.parse(new TextDecoder().decode(metadata))) !== JSON.stringify(expected))
        throw new Error("Incompatible zlib package: check ABI, limits and file hashes");
}

export async function load() {
    const bytes = await read(new URL("zip.wasm", import.meta.url));
    await verify(bytes);
    const module = await WebAssembly.compile(bytes);
    if (!WebAssembly.Module.exports(module).some(e => e.name === "compress_level"))
        throw new TypeError("Expected the wasm-js codec");
    return codec(module);
}

export function codec(module) {
    if (WebAssembly.Module.imports(module).length)
        throw new TypeError("Incompatible zip.wasm: unexpected imports");
    const stage0 = WebAssembly.Module.exports(module).some(e => e.name === "alloc");
    if (stage0 && (typeof BigInt !== "function" || typeof DataView.prototype.setBigUint64 !== "function"))
        throw new TypeError("The stage-0 codec requires BigInt and DataView.setBigUint64");

    function instantiate() {
        const wasm = new WebAssembly.Instance(module).exports;
        const functions = stage0 ? { alloc: 2, reset: 0, compress_bound: 1, encode: 3, decode: 2 } : arities;
        if (!(wasm.memory instanceof WebAssembly.Memory) || !(wasm.memory.buffer instanceof ArrayBuffer)
            || Object.entries(functions).some(([name, arity]) =>
                typeof wasm[name] !== "function" || wasm[name].length !== arity)
            || wasm.compress_bound(stage0 ? 0n : 0) !== (stage0 ? 11n : 11)
            || wasm.compress_bound(stage0 ? 65535n : 65535) !== (stage0 ? 65551n : 65551))
            throw new TypeError("Incompatible zip.wasm exports");
        return wasm;
    }
    const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
    let instance = instantiate(), busy = false;

    function legacy(wasm, input, size, level, capacity) {
        const args = wasm.alloc(32, 8);
        const source = wasm.alloc(size, 1);
        const output = wasm.alloc(capacity, 1);
        const buffer = wasm.memory.buffer;
        if (![args, source, output].every(Number.isSafeInteger) || args <= 0 || args % 8 !== 0
            || source < args + 32 || output < source + size || output > buffer.byteLength - capacity)
            throw new Error("Invalid allocation in zip.wasm");
        const view = new DataView(buffer, args, 32);
        [source, size, output, capacity].forEach((n, i) => view.setBigUint64(i * 8, BigInt(n), true));
        new Uint8Array(buffer, source, size).set(input);
        const length = level === null ? wasm.decode(args, args + 16) : wasm.encode(args, level, args + 16);
        return copy(wasm, output, capacity, level, length);
    }

    function copy(wasm, output, capacity, level, length) {
        if (!Number.isInteger(length) || length < (level === null ? -2 : -1) || length > capacity)
            throw new Error("Invalid output length");
        return length < 0 ? length : new Uint8Array(wasm.memory.buffer, output, length).slice();
    }

    function invoke(wasm, input, size, level, capacity) {
        if (level !== null) {
            const bound = wasm.compress_bound(stage0 ? BigInt(size) : size);
            const expected = 6 + size + 5 * (Math.floor(size / 65535) + 1);
            if (bound !== (stage0 ? BigInt(expected) : expected)) throw new Error("Invalid compression bound");
            if (capacity != null && capacity < expected) return -1;
            capacity = expected;
        }
        if (stage0) return legacy(wasm, input, size, level, capacity);
        const source = limits.stack;
        const output = source + size;
        if (capacity > limits.heapStart - output) throw new RangeError("Buffers exceed host memory");
        const extra = output + capacity - wasm.memory.buffer.byteLength;
        if (extra > 0) wasm.memory.grow(Math.ceil(extra / 65536));
        new Uint8Array(wasm.memory.buffer, source, size).set(input);
        const length = level === null ? wasm.decompress(source, size, output, capacity)
            : wasm.compress_level(source, size, output, capacity, level);
        return copy(wasm, output, capacity, level, length);
    }

    function run(input, level, capacity) {
        if (busy) throw new Error("Codec already in use");
        if (Reflect.get(typedArray, Symbol.toStringTag, input) !== "Uint8Array"
            || !(Reflect.get(typedArray, "buffer", input) instanceof ArrayBuffer))
            throw new TypeError("Expected an unshared Uint8Array");
        const size = Reflect.get(typedArray, "length", input);
        const max = level === null ? limits.compressed : limits.plain;
        if (size > max) throw new RangeError(`Input exceeds ${max / MiB} MiB`);
        if (capacity != null && (!Number.isInteger(capacity) || capacity < 0 || capacity > limits.output))
            throw new RangeError("Output capacity must be between 0 and 32 MiB");

        let result;
        busy = true;
        try {
            const wasm = instance ??= instantiate();
            result = invoke(wasm, input, size, level, capacity);
            if (stage0) wasm.reset();
        } catch (error) {
            instance = undefined;
            throw error;
        } finally {
            busy = false;
        }
        if (result === -1) throw new RangeError("Output buffer too small");
        if (result === -2) throw new Error("Invalid zlib stream");
        return result;
    }

    return {
        compress(input, level = 6, capacity) {
            if (!Number.isInteger(level) || level < 0 || level > 10) throw new RangeError("Expected a level from 0 to 10");
            return run(input, level, capacity);
        },
        decompress(input, capacity) {
            if (capacity == null) throw new TypeError("Specify a decompression limit");
            return run(input, null, capacity);
        },
    };
}
