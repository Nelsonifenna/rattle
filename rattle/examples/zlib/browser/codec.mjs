export function codec(module) {
    let instance;

    function run(input, level, capacity) {
        if (!(input instanceof Uint8Array)) throw new TypeError("Expected a Uint8Array");
        const maxInputMiB = level === null ? 32 : 16;
        if (input.length > maxInputMiB * 1024 * 1024) throw new RangeError(`Input exceeds ${maxInputMiB} MiB`);
        instance ??= new WebAssembly.Instance(module);
        const wasm = instance.exports;
        capacity ??= Number(wasm.compress_bound(BigInt(input.length)));
        if (!Number.isInteger(capacity) || capacity < 0 || capacity > 32 * 1024 * 1024)
            throw new RangeError("Output capacity must be between 0 and 32 MiB");

        let length, output;
        try {
            wasm.reset();
            const args = wasm.alloc(32, 8);
            const source = wasm.alloc(input.length, 1);
            output = wasm.alloc(capacity, 1);
            const view = new DataView(wasm.memory.buffer, args, 32);
            [source, input.length, output, capacity].forEach((n, i) => view.setBigUint64(i * 8, BigInt(n), true));
            new Uint8Array(wasm.memory.buffer, source, input.length).set(input);
            length = level === null ? wasm.decode(args, args + 16) : wasm.encode(args, level, args + 16);
        } catch (error) {
            instance = undefined;
            throw error;
        }
        if (length === -1) throw new RangeError("Output buffer too small");
        if (length === -2) throw new Error("Invalid zlib stream");
        if (length < 0 || length > capacity) throw new Error("Invalid output length");
        return new Uint8Array(wasm.memory.buffer, output, length).slice();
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
