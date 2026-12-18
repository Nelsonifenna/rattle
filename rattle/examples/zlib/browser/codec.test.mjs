import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deflateSync, inflateSync } from "node:zlib";
import { codec } from "./codec.mjs";

const module = new WebAssembly.Module(readFileSync(new URL("zip.wasm", import.meta.url)));
const zip = codec(module);
const text = new TextEncoder().encode("Rattle 🐍 → Wasm\0\n".repeat(72));

test("the codec runs without host imports and computes its own buffer bounds", () => {
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    const { compress_bound } = new WebAssembly.Instance(module).exports;
    assert.equal(compress_bound(0n), 11n);
    assert.equal(compress_bound(65535n), 65551n);
});

function roundTrip(input, level) {
    const stream = zip.compress(input, level);
    assert.deepEqual(zip.decompress(stream, input.length), input);
    assert.deepEqual(new Uint8Array(inflateSync(stream)), input);
    return stream;
}

test("all eleven levels produce zlib streams and repeat on the same instance", () => {
    for (let level = 0; level <= 10; level++) {
        const stream = roundTrip(text, level);
        assert.deepEqual(zip.compress(text, level), stream);
        if (level === 6) assert.ok(stream.length < text.length);
    }
});

test("empty, single-byte and multiblock input survive memory growth and reuse", () => {
    let seed = 1;
    const binary = new Uint8Array(70001).map(() => (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24);
    const repeated = new TextEncoder().encode("The quick brown fox jumps over the lazy dog.\n".repeat(2000));
    for (const input of [new Uint8Array(), Uint8Array.of(255), binary, repeated, text]) {
        for (const level of [0, 6]) {
            roundTrip(input, level);
            assert.deepEqual(zip.decompress(deflateSync(input, { level }), input.length), input);
        }
    }
});

test("invalid streams and short output buffers fail without spoiling the next call", () => {
    const valid = deflateSync(text);
    const corrupt = valid.slice().map((byte, i) => i === valid.length - 1 ? byte ^ 1 : byte);
    for (const bad of [new Uint8Array(), corrupt, valid.subarray(0, -1), Uint8Array.of(...valid, 0)])
        assert.throws(() => zip.decompress(bad, text.length), /Invalid zlib stream|Output buffer too small/);
    assert.throws(() => zip.compress(text, 6, 2), /Output buffer too small/);
    assert.throws(() => zip.decompress(valid, text.length - 1), /Output buffer too small/);
    assert.throws(() => zip.decompress(valid, 2 ** 32), RangeError);
    assert.throws(() => zip.compress(text, 11), RangeError);
    assert.deepEqual(zip.decompress(valid, text.length), text);
});
