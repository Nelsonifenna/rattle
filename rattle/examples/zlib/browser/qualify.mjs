import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { constants, deflateSync, inflateSync } from "node:zlib";

function inputs() {
    let seed = 81;
    return [
        new Uint8Array(),
        Uint8Array.of(255),
        new TextEncoder().encode("the quick brown fox jumped over the lazy dog.\n".repeat(2000)),
        Uint8Array.from({ length: 70001 }, () => (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24),
        Uint8Array.from({ length: 262145 }, (_, i) => i % 213),
    ];
}

async function exercise(zip, fixtures) {
    const plain = inputs();
    const streams = [];
    let errors = 0;
    function equal(actual, expected) {
        if (actual.length !== expected.length || actual.some((byte, i) => byte !== expected[i]))
            throw new Error("Decoded bytes differ");
    }
    function fails(call, message) {
        try {
            call();
        } catch (error) {
            if (!message.test(error.message)) throw error;
            errors++;
            return;
        }
        throw new Error(`Missing error: ${message}`);
    }
    const text = plain[2];
    const retained = zip.compress(text, 0);
    for (const input of plain) {
        for (let level = 0; level <= 10; level++) {
            fails(() => zip.compress(input, level, input.length), /too small/);
            const stream = zip.compress(input, level);
            if (input.length) fails(() => zip.decompress(stream, input.length - 1), /too small/);
            equal(zip.decompress(stream, input.length), input);
            let binary = "";
            for (let i = 0; i < stream.length; i += 8192)
                binary += String.fromCharCode(...stream.subarray(i, i + 8192));
            streams.push(btoa(binary));
        }
    }
    const external = fixtures.map(s => Uint8Array.from(atob(s), c => c.charCodeAt(0)));
    for (const stream of external) {
        const corrupt = stream.slice();
        corrupt[corrupt.length - 1] ^= 1;
        const extra = new Uint8Array(stream.length + 1);
        extra.set(stream);
        for (const bad of [stream.subarray(0, 0), stream.subarray(0, 1), stream.subarray(0, -1), corrupt, extra])
            fails(() => zip.decompress(bad, text.length), /Invalid zlib stream|too small/);
        fails(() => zip.decompress(stream, text.length - 1), /too small/);
        equal(zip.decompress(stream, text.length), text);
    }
    equal(zip.decompress(retained, text.length), text);
    const hashes = await Promise.all([...plain, ...external].map(async bytes => {
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
    }));
    return { hashes, errors, streams };
}

function checkAbi(bytes, manifest) {
    const arities = { compress: 4, compress_bound: 1, compress_level: 5, decompress: 4 };
    const names = Object.keys(arities);
    const signatures = Object.fromEntries(names.map(name =>
        [name, `(${Array(arities[name]).fill("i32").join(",")})->i32`]));
    assert.equal(manifest.target, "wasm-js");
    assert.equal(manifest.abi, 1);
    assert.deepEqual(manifest.signatures, signatures);
    const MiB = 1024 ** 2;
    assert.deepEqual(manifest.limits, { plain: 16 * MiB, compressed: 32 * MiB, output: 32 * MiB,
        stack: 16 * MiB, heapStart: 80 * MiB, memory: 512 * MiB });
    const module = new WebAssembly.Module(bytes);
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    const { exports } = new WebAssembly.Instance(module);
    assert.deepEqual(Object.keys(exports).sort(), [...names, "memory"].sort());
    assert.equal(exports.memory.buffer.byteLength, manifest.limits.stack + 65536);

    const vector = items => [items.length, ...items.flat()];
    const section = (id, entries) => [id, ...vector(vector(entries))];
    const types = Object.values(arities).map(n => [0x60, n, ...Array(n).fill(0x7f), 1, 0x7f]);
    const functions = names.map((name, i) => [0, name.length, ...Buffer.from(name), 0, i]);
    function link(maxPages) {
        const memory = [0, 6, ...Buffer.from("memory"), 2, 1, 0, 128 | (maxPages & 127), maxPages >> 7];
        const consumer = new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0,
            ...section(1, types), ...section(2, [...functions, memory])));
        return new WebAssembly.Instance(consumer, { "": exports });
    }
    const pages = manifest.limits.memory / 65536;
    link(pages);
    assert.throws(() => link(pages - 1), WebAssembly.LinkError, "Unexpected memory maximum");
    return exports;
}

const [path, ...reports] = process.argv.slice(2);
if (!path) throw new Error("Pass the package directory followed by any saved browser reports");
const directory = resolve(path);
const name = basename(directory);
assert.match(name, /^v1-[0-9a-f]{64}$/);
const files = ["zip.wasm", "codec.mjs", "worker.mjs", "index.html", "benchmark.mjs",
    "src/lib.rt", "src/decode.rt", "manifest.json"].map(file => readFileSync(join(directory, file)));
const digest = await crypto.subtle.digest("SHA-256", Buffer.concat(files));
assert.equal(name, `v1-${Buffer.from(digest).toString("hex")}`, "Package contents differ from the version name");
const manifest = JSON.parse(files.at(-1));
const { memory, compress, decompress } = checkAbi(files[0], manifest);
const plain = inputs();
const fixtures = [{ level: 0 }, { strategy: constants.Z_FIXED }, { level: 6 }].map((options, kind) => {
    const stream = deflateSync(plain[2], options);
    assert.equal((stream[2] >> 1) & 3, kind);
    return stream.toString("base64");
});
const { load } = await import(pathToFileURL(join(directory, "codec.mjs")));
const node = { host: process.version, manifest, ...await exercise(await load(), fixtures) };

const src = 16 * 1024 * 1024;
const stored = Buffer.from("7801010100feffff01000100", "hex");
new Uint8Array(memory.buffer)[src] = 255;
assert.equal(compress(src, 1, src + 1, stored.length - 1), -1, "Unexpected raw compress result");
assert.equal(compress(src, 1, src + 1, stored.length), stored.length, "Unexpected raw compress result");
assert.deepEqual(Buffer.from(memory.buffer, src + 1, stored.length), stored);
new Uint8Array(memory.buffer)[src] = 0;
assert.equal(decompress(src + 1, stored.length, src, 1), 1, "Unexpected raw decompress result");
assert.equal(new Uint8Array(memory.buffer)[src], 255);

function check(report) {
    assert.deepEqual(report.manifest, manifest);
    assert.deepEqual(report.hashes, node.hashes);
    assert.equal(report.errors, node.errors);
    assert.equal(report.streams.length, plain.length * 11);
    for (const [i, encoded] of report.streams.entries()) {
        const input = plain[Math.floor(i / 11)];
        const stream = Buffer.from(encoded, "base64");
        const { buffer, engine } = inflateSync(stream, { info: true, maxOutputLength: input.length || 1 });
        assert.equal(engine.bytesWritten, stream.length);
        assert.deepEqual(new Uint8Array(buffer), input);
    }
    console.log(`${report.host}: ${report.streams.length} streams verified, ${report.errors} expected errors`);
}

check(node);
for (const file of reports) check(JSON.parse(readFileSync(file)));
if (!reports.length) {
    const prefix = join(dirname(directory), `qualify-${name}`);
    writeFileSync(`${prefix}-node.json`, JSON.stringify(node));
    writeFileSync(`${prefix}.html`, `<!doctype html>
<meta charset="utf-8">
<title>Rattle zlib qualification</title>
<p>Testing levels 0–10…</p>
<a hidden download="zlib-report.json">Save streams for independent verification</a>
<script type="module">
${inputs}
${exercise}
const status = document.querySelector("p");
try {
    const { load } = await import("./${name}/codec.mjs");
    const manifest = await (await fetch("./${name}/manifest.json", {cache: "no-store"})).json();
    const result = await exercise(await load(), ${JSON.stringify(fixtures)});
    const report = JSON.stringify({host: navigator.userAgent, manifest, ...result});
    const link = document.querySelector("a");
    link.href = URL.createObjectURL(new Blob([report], {type: "application/json"}));
    link.hidden = false;
    status.textContent = result.streams.length + " round trips passed. Verify the saved streams in Node.";
} catch (error) {
    status.textContent = "Failed: " + error.message;
    throw error;
}
</script>`);
    console.log(`Open /qualify-${name}.html from a server rooted at ${dirname(directory)}`);
}
