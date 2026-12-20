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
assert.equal(hash, "123e4a036236a1a30a5d4bba5303558b9838bb21c2d46769625d71a63022867d");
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

function call(name, args, writes = []) {
    for (const [address, data] of writes)
        new Uint8Array(wasm.memory.buffer, address, data.length).set(data);
    const result = wasm[name](...args);
    calls.push({ name, args: args.map(Number), writes, result: result === undefined ? null : Number(result), pages: pages() });
    return result;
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
        calls.push({ name: "decode", args: [args, args + 16], writes, result: "budget" });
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

function matrix() {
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
    const oversized = [536870912, 1];
    assert.throws(() => wasm.alloc(...oversized), { name: "RuntimeError", message: /unreachable/ });
    calls.push({ name: "alloc", args: oversized, writes: [], result: "unreachable" });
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

const names = ["compress_bound", "alloc", "encode", "decode", "reset"];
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
    word(instances.length);
    for (const calls of instances) {
        word(calls.length);
        for (const { writes, name, args, result, pages, output } of calls) {
            word(writes.length);
            writes.forEach(chunk);
            word(names.indexOf(name));
            args.forEach(word);
            word(budget(result));
            if (typeof result === "string") {
                word(result === "budget" ? 4 : 3);
                continue;
            }
            if (result === null) word(0);
            else {
                word(name === "compress_bound" ? 2 : 1);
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
    for (const [i, { writes, name, args, result, pages, output }] of calls.entries()) {
        if (typeof result === "string") {
            assert.equal(i, calls.length - 1);
            if (result === "unreachable") checks.push(`call $oversize i32.const ${i + 1} return`);
            break;
        }
        for (const [address, bytes] of writes) {
            code.push(`i32.const ${address} i32.const 0 i32.const ${bytes.length} memory.init 0 ${data.length}`);
            data.push(`(data ${literal(bytes)})`);
        }
        const type = name === "compress_bound" ? "i64" : "i32";
        const mismatch = `if i32.const ${i + 1} return end`;
        for (const arg of args) code.push(`${type}.const ${arg}`);
        code.push(`call $${name}`);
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
        (import "zip" "compress_bound" (func $compress_bound (param i64) (result i64)))
        (import "zip" "alloc" (func $alloc (param i32 i32) (result i32)))
        (import "zip" "encode" (func $encode (param i32 i32 i32) (result i32)))
        (import "zip" "decode" (func $decode (param i32 i32) (result i32)))
        (import "zip" "reset" (func $reset))
        (memory ${Math.ceil(saved / 65536)})
        ${data.join("\n")}
        (func $oversize i32.const 536870912 i32.const 1 call $alloc drop)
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
                assert.match(run.stderr, /oversize[\s\S]*unreachable/, message);
            } else {
                assert.equal(run.status, 0, message);
                assert.equal(run.stdout.trim(), "0", message);
            }
        }
    } finally {
        unlinkSync(compiled);
    }
}

matrix();
const trace = join(dir, "calls.bin");
writeFileSync(trace, rattleTrace());
const records = instances.flatMap((calls, i) => calls.map(({ name, args, result, pages, output, writes }, j) => ({
    hash, instance: i + 1, call: j + 1, name, args, budget: budget(result),
    type: name === "reset" ? "void" : name === "compress_bound" ? "i64" : "i32",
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
