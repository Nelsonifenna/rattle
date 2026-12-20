#!/usr/bin/env node
// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, deflateSync, inflateSync } from "node:zlib";

const [, , replay, path] = process.argv;
assert.ok(path, "usage: bazel run //tools/wasm/tests:compare -- /absolute/path/to/zip.wasm");
const bytes = readFileSync(path);
const hash = createHash("sha256").update(bytes).digest("hex");
const i32 = n => Array(n).fill("i32");
const profiles = {
    "123e4a036236a1a30a5d4bba5303558b9838bb21c2d46769625d71a63022867d": {
        functions: 844, trap: [0, 0x665], matrix: () => stage0(),
        signatures: { compress_bound: [["i64"], "i64"], alloc: [i32(2), "i32"], encode: [i32(3), "i32"],
            decode: [i32(2), "i32"], reset: [[], null] },
    },
    "d66656d15f273fe8440bd970b4861f1d20af6ac9f4130c77230f0770a235a57b": {
        functions: 97, trap: [96, 0x80cf], matrix: () => regular(),
        signatures: { compress_bound: [i32(1), "i32"], compress: [i32(4), "i32"],
            compress_level: [i32(5), "i32"], decompress: [i32(4), "i32"] },
    },
};
const profile = profiles[hash];
assert.ok(profile, `unknown module ${hash}`);
assert.equal(process.version, "v22.22.3");
const version = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
assert.equal(version.status, 0, version.error?.message ?? version.stderr);
assert.match(version.stdout, /^wasmtime 51\.0\.2 /);
const dir = mkdtempSync(join(tmpdir(), "rattle-zip-"));
const source = join(dir, "zip.wasm");
writeFileSync(source, bytes);
console.log(`Trace directory: ${dir}`);

const module = new WebAssembly.Module(bytes);
assert.deepEqual(WebAssembly.Module.imports(module), []);
const instances = [];
let wasm, calls;
const pages = () => wasm.memory.buffer.byteLength / 65536;

function start() {
    wasm = new WebAssembly.Instance(module).exports;
    assert.equal(pages(), 257);
    calls = [];
    instances.push(calls);
}

function call(name, args, writes = [], grow = 0) {
    if (grow > 0) wasm.memory.grow(grow);
    for (const [address, data] of writes)
        new Uint8Array(wasm.memory.buffer, address, data.length).set(data);
    const result = wasm[name](...args);
    calls.push({ name, args: args.map(Number), writes, grow, result: result === undefined ? null : Number(result), pages: pages() });
    return result;
}

function trap(name, args, writes = []) {
    assert.throws(() => wasm[name](...args), { name: "RuntimeError", message: /unreachable/ });
    calls.push({ name, args, writes, grow: 0, result: "unreachable" });
}

function bound(size) {
    const n = call("compress_bound", [BigInt(size)]);
    assert.equal(n, BigInt(6 + size + 5 * (Math.floor(size / 65535) + 1)));
    return Number(n);
}

function codec(input, capacity, level = null, stop = false) {
    if (level !== null) {
        const required = bound(input.length);
        if (capacity !== null && capacity < required) {
            call("reset", []);
            return -1;
        }
        capacity = required;
    }
    const args = call("alloc", [32, 8]);
    const source = call("alloc", [input.length, 1]);
    const output = call("alloc", [capacity, 1]);
    assert.ok(args > 0 && args % 8 === 0 && source >= args + 32 && output >= source + input.length);
    assert.ok(output <= wasm.memory.buffer.byteLength - capacity);
    const descriptors = Buffer.alloc(32);
    [source, input.length, output, capacity].forEach((n, i) => descriptors.writeBigUInt64LE(BigInt(n), 8 * i));
    const writes = [[args, descriptors], [source, input]];
    if (stop) {
        calls.push({ name: "decode", args: [args, args + 16], writes, grow: 0, result: "budget" });
        return;
    }
    const size = level === null ? call("decode", [args, args + 16], writes)
        : call("encode", [args, level, args + 16], writes);
    assert.ok(Number.isInteger(size) && size >= (level === null ? -2 : -1) && size <= capacity);
    const result = size < 0 ? size : Buffer.from(new Uint8Array(wasm.memory.buffer, output, size));
    if (size >= 0) calls.at(-1).output = [output, result];
    call("reset", []);
    return result;
}

function stage0() {
    const text = Buffer.from("Rattle 🐍 → Wasm\0\n".repeat(12));
    const valid = deflateSync(text);
    const retry = () => assert.deepEqual(codec(valid, text.length), text);
    start();
    assert.equal(bound(0), 11);
    assert.equal(bound(65535), 65551);
    assert.equal(codec(valid, text.length - 1), -1);
    retry();
    assert.equal(codec(Buffer.alloc(0), 0), -2);
    const retained = codec(valid, text.length);
    assert.deepEqual(retained, text);
    const before = pages();
    call("alloc", [1024 * 1024, 1]);
    assert.ok(pages() > before);
    call("reset", []);
    retry();
    assert.deepEqual(retained, text);
    trap("alloc", [536870912, 1]);
    start();
    retry();
    codec(valid, text.length, null, true);
    start();
    retry();
    const bad = Buffer.from(valid);
    bad[bad.length - 1] ^= 1;
    for (const stream of [valid.subarray(0, 1), valid.subarray(0, -1), bad, Buffer.concat([valid, Buffer.of(0)])]) {
        assert.ok([-1, -2].includes(codec(stream, text.length)));
        retry();
    }
    assert.equal(codec(text, text.length + 10, 6), -1);
    retry();
    const repeated = Buffer.from("The quick brown fox jumps over the lazy dog.\n".repeat(1500));
    for (const [type, settings] of [{ level: 0 }, { strategy: constants.Z_FIXED }, { level: 6 }].entries()) {
        const stream = deflateSync(repeated, settings);
        assert.equal((stream[2] >> 1) & 3, type);
        assert.equal(codec(stream, repeated.length - 1), -1);
        assert.deepEqual(codec(stream, repeated.length), repeated);
    }
    let seed = 1;
    const random = Buffer.alloc(513).map(() => (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24);
    for (const input of [Buffer.alloc(0), Buffer.of(255), text, random, repeated]) {
        for (let level = 0; level <= 10; level++) {
            const stream = codec(input, null, level);
            const { buffer, engine } = inflateSync(stream, { info: true });
            assert.equal(engine.bytesWritten, stream.length);
            assert.deepEqual(buffer, input);
            assert.deepEqual(codec(stream, input.length), input);
        }
    }
    const stable = pages();
    for (let i = 0; i < 10; i++) {
        retry();
        assert.equal(pages(), stable);
    }
}

const MiB = 1024 * 1024;

function regularBound(size) {
    const n = call("compress_bound", [size]);
    assert.equal(n, 6 + size + 5 * (Math.floor(size / 65535) + 1));
    return n;
}

function regularCodec(input, capacity, level = null, stop = false) {
    if (level !== null) capacity = regularBound(input.length);
    const source = 16 * MiB;
    const output = source + input.length;
    const extra = output + capacity - wasm.memory.buffer.byteLength;
    const grow = extra > 0 ? Math.ceil(extra / 65536) : 0;
    const writes = [[source, input]];
    const name = level === null ? "decompress" : "compress_level";
    const args = [source, input.length, output, capacity, ...(level === null ? [] : [level])];
    if (stop) {
        calls.push({ name, args, writes, grow, result: "budget" });
        return;
    }
    const size = call(name, args, writes, grow);
    assert.ok(Number.isInteger(size) && size >= (level === null ? -2 : -1) && size <= capacity);
    if (size < 0) return size;
    const result = Buffer.from(new Uint8Array(wasm.memory.buffer, output, size));
    calls.at(-1).output = [output, result];
    return result;
}

function regular() {
    let seed = 1;
    const random = Buffer.alloc(30000).map(() => (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24);
    const words = Buffer.from("The quick brown fox jumps over the lazy dog.\n".repeat(1000));
    const large = Buffer.concat([words, random, words]).subarray(0, 67500);
    assert.equal(large.length, 67500);
    const text = Buffer.from("Rattle 🐍 → Wasm\0\n".repeat(12));
    const valid = deflateSync(text);
    const retry = () => assert.deepEqual(regularCodec(valid, text.length), text);
    start();
    assert.equal(regularBound(0), 11);
    assert.equal(regularBound(65535), 65551);
    assert.equal(regularCodec(valid, text.length - 1), -1);
    retry();
    const bad = Buffer.from(valid);
    bad[bad.length - 1] ^= 1;
    for (const stream of [Buffer.alloc(0), valid.subarray(0, 1), valid.subarray(0, -1), bad])
        assert.ok([-1, -2].includes(regularCodec(stream, text.length)));
    retry();
    for (const input of [Buffer.alloc(0), Buffer.of(255), large]) {
        for (const level of [0, 1, 6, 10]) {
            const stream = regularCodec(input, null, level);
            const { buffer, engine } = inflateSync(stream, { info: true });
            assert.equal(engine.bytesWritten, stream.length);
            assert.deepEqual(buffer, input);
            assert.deepEqual(regularCodec(stream, input.length), input);
        }
        for (const level of [0, 1, 6, 9])
            assert.deepEqual(regularCodec(deflateSync(input, { level }), input.length), input);
    }
    const stable = pages();
    for (let i = 0; i < 10; i++) {
        retry();
        assert.equal(pages(), stable);
    }
    trap("decompress", [0xffff0000, 16, 0, 16]);
    start();
    retry();
    regularCodec(valid, text.length, null, true);
    start();
    assert.deepEqual(regularCodec(deflateSync(large), large.length), large);
    assert.ok(calls.at(-1).grow > 0);
    retry();
}

const budget = result => result === "budget" ? 128 : 2_000_000_000;

function rattleTrace() {
    const chunks = [];
    function word(number) {
        const bytes = Buffer.alloc(4);
        bytes.writeUInt32LE(number >>> 0);
        chunks.push(bytes);
    }
    function chunk([address, data]) {
        word(address);
        word(data.length);
        chunks.push(data);
    }
    word(profile.functions);
    word(instances.length);
    for (const calls of instances) {
        word(257);
        word(calls.length);
        for (const { writes, grow, name, args, result, pages, output } of calls) {
            const [params, type] = profile.signatures[name];
            word(grow);
            word(writes.length);
            writes.forEach(chunk);
            chunk([0, Buffer.from(name)]);
            word(args.length);
            args.forEach((arg, i) => {
                word(params[i] === "i64" ? 1 : 0);
                word(arg);
            });
            word(budget(result));
            if (typeof result === "string") {
                if (result === "budget") word(4);
                else {
                    word(3);
                    profile.trap.forEach(n => word(n));
                }
                continue;
            }
            if (result === null) word(0);
            else {
                word(type === "i64" ? 2 : 1);
                word(result);
            }
            word(pages);
            word(output ? 1 : 0);
            if (output) chunk(output);
        }
    }
    return Buffer.concat(chunks);
}

function host(calls) {
    const data = [], code = [], checks = [];
    const literal = bytes => `"${bytes.toString("hex").replace(/../g, "\\$&")}"`;
    let saved = 0;
    for (const [i, { writes, grow, name, args, result, pages, output }] of calls.entries()) {
        const [params, type] = profile.signatures[name];
        const steps = typeof result === "string" ? checks : code;
        if (typeof result === "string") {
            assert.equal(i, calls.length - 1);
            if (result === "budget") break;
        }
        if (grow > 0) steps.push(`i32.const ${grow} memory.grow 0 drop`);
        for (const [address, bytes] of writes) {
            steps.push(`i32.const ${address} i32.const 0 i32.const ${bytes.length} memory.init 0 ${data.length}`);
            data.push(`(data ${literal(bytes)})`);
        }
        args.forEach((arg, j) => steps.push(`${params[j]}.const ${arg}`));
        steps.push(`call $${name}`);
        if (typeof result === "string") {
            steps.push(`${type ? "drop " : ""}i32.const ${i + 1} return`);
            break;
        }
        const mismatch = `if i32.const ${i + 1} return end`;
        if (result !== null) code.push(`${type}.const ${result} ${type}.ne ${mismatch}`);
        code.push(`memory.size i32.const ${pages} i32.ne ${mismatch}`);
        if (output) {
            data.push(`(data (memory 1) (i32.const ${saved}) ${literal(output[1])})`);
            code.push(`i32.const ${saved + result} i32.const ${output[0]} i32.const ${result} memory.copy 1 0`);
            checks.push(`i32.const ${saved} i32.const ${result} call $diff ${mismatch}`);
            saved += 2 * result;
        }
    }
    return `(module
        (import "zip" "memory" (memory 257 8192))
        ${Object.entries(profile.signatures).map(([name, [params, type]]) =>
            `(import "zip" "${name}" (func $${name} (param ${params.join(" ")})${type ? ` (result ${type})` : ""}))`)
            .join("\n")}
        (memory ${Math.ceil(saved / 65536)})
        ${data.join("\n")}
        (func $diff (param $start i32) (param $n i32) (result i32)
            (local $actual i32)
            local.get $start local.get $n i32.add local.set $actual
            (loop $next
                local.get $n i32.eqz if i32.const 0 return end
                local.get $n i32.const 1 i32.sub local.tee $n
                local.get $start i32.add i32.load8_u 1
                local.get $actual local.get $n i32.add i32.load8_u 1 i32.ne if i32.const 1 return end
                br $next)
            unreachable)
        (func (export "check") (result i32)
            ${code.join("\n")}
            ${checks.join("\n")}
            i32.const 0))`;
}

function wasmtime() {
    const compiled = join(dir, "zip.cwasm");
    const config = ["-C", "parallel-compilation=n"];
    const build = spawnSync("wasmtime", ["compile", ...config, "-o", compiled, source], { encoding: "utf8" });
    assert.equal(build.status, 0, build.stderr);
    try {
        for (const [i, calls] of instances.entries()) {
            const script = join(dir, `host-${i + 1}.wat`);
            writeFileSync(script, host(calls));
            const run = spawnSync("wasmtime", ["run", ...config, "--allow-precompiled",
                "--preload", `zip=${compiled}`, "--invoke", "check", script], { encoding: "utf8" });
            writeFileSync(join(dir, `wasmtime-${i + 1}.log`), `${run.stdout}\n${run.stderr}`);
            const message = `Wasmtime instance ${i + 1}, failed call ${run.stdout.trim()}: ${run.error ?? run.stderr}`;
            if (calls.at(-1).result === "unreachable") {
                assert.notEqual(run.status, 0, message);
                assert.match(run.stderr, /unreachable/, message);
            } else {
                assert.equal(run.status, 0, message);
                assert.equal(run.stdout.trim(), "0", message);
            }
        }
    } finally {
        unlinkSync(compiled);
    }
}

profile.matrix();
const trace = join(dir, "calls.bin");
writeFileSync(trace, rattleTrace());
const records = instances.flatMap((calls, i) => calls.map(({ name, args, result, pages, output, writes }, j) => ({
    hash, instance: i + 1, call: j + 1, name, args, budget: budget(result),
    type: profile.signatures[name][1] ?? "void", grow: calls[j].grow,
    writes: writes.map(([at, bytes]) => [at, bytes.toString("base64")]), expected: result,
    output: output && [output[0], output[1].toString("base64")], pages,
    actual: result === "budget" ? {} : { node: result },
})));
function save() {
    writeFileSync(join(dir, "calls.jsonl"), records.map(r => JSON.stringify(r) + "\n").join(""));
}
save();
wasmtime();
for (const r of records) if (r.expected !== "budget") r.actual.wasmtime = r.expected;
save();
console.log(`Node and Wasmtime agreed on ${records.length - 1} calls. Replaying in Rattle.`);
const run = spawnSync(replay, [source, trace], { encoding: "utf8", env: { PATH: "/nonexistent" } });
writeFileSync(join(dir, "rattle.log"), `${run.stdout}\n${run.stderr}`);
assert.equal(run.status, 0, run.error?.message ?? run.signal ?? run.stderr);
for (const r of records) r.actual.rattle = r.expected;
save();
console.log(`Rattle matched all ${records.length} calls on ${instances.length} instances, including the budget stop.`);
