#!/usr/bin/env node
// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync, deflateSync } from "node:zlib";

const [, , candidate, path, flag, reference, ...rest] = process.argv;
assert.ok(path && flag === "--reference" && reference,
    "usage: bazel run //tools/wasm/tests:benchmark -- /absolute/zip.wasm --reference /absolute/replay [--calls N]");
const calls = rest[0] === "--calls" ? Number(rest[1]) : 1000;
assert.ok(Number.isInteger(calls) && calls > 0);
const { compare } = await import(join(process.env.BUILD_WORKSPACE_DIRECTORY, "examples/zlib/browser/benchmark.mjs"));
const bytes = readFileSync(path);
assert.equal(createHash("sha256").update(bytes).digest("hex"),
    "123e4a036236a1a30a5d4bba5303558b9838bb21c2d46769625d71a63022867d");
const signatures = { compress_bound: [["i64"], "i64"], alloc: [["i32", "i32"], "i32"],
    encode: [["i32", "i32", "i32"], "i32"], decode: [["i32", "i32"], "i32"], reset: [[], null] };
const KiB = 1024, level = 6, warmup = 3, rounds = 10, starts = 30;
const dir = mkdtempSync(join(tmpdir(), "rattle-bench-"));
const source = join(dir, "zip.wasm");
writeFileSync(source, bytes);

let seed = 1;
const random = Buffer.alloc(64 * KiB).map(() => (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24);
const words = Buffer.from("The quick brown fox jumps over the lazy dog.\n".repeat(4000));
const corpus = Buffer.concat([words, random, words, random, words]);

function record(direction, length, count) {
    const wasm = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
    const log = [], timed = [], node = [];
    const call = (name, args, writes = []) => {
        for (const [address, data] of writes) new Uint8Array(wasm.memory.buffer, address, data.length).set(data);
        const before = performance.now();
        const result = wasm[name](...args);
        if (name === direction) node.push((performance.now() - before) * 1000);
        log.push({ name, args: args.map(Number), writes, result: result === undefined ? null : Number(result),
            pages: wasm.memory.buffer.byteLength / 65536 });
        return result;
    };
    for (let i = 0; i < count; i++) {
        const start = Math.floor(i * (corpus.length - length) / Math.max(count - 1, 1));
        const plain = corpus.subarray(start, start + length);
        const input = direction === "decode" ? deflateSync(plain, { level }) : plain;
        const capacity = direction === "decode" ? length : Number(call("compress_bound", [BigInt(length)]));
        const args = call("alloc", [32, 8]), at = call("alloc", [input.length, 1]), out = call("alloc", [capacity, 1]);
        const descriptors = Buffer.alloc(32);
        [at, input.length, out, capacity].forEach((n, j) => descriptors.writeBigUInt64LE(BigInt(n), 8 * j));
        const writes = [[args, descriptors], [at, input]];
        const size = direction === "decode" ? call("decode", [args, args + 16], writes)
            : call("encode", [args, level, args + 16], writes);
        assert.ok(size >= 0);
        const output = Buffer.from(new Uint8Array(wasm.memory.buffer, out, size));
        assert.deepEqual(direction === "decode" ? output : inflateSync(output), plain);
        log.at(-1).output = [out, output];
        timed.push(log.length - 1);
        call("reset", []);
    }
    return { log, timed, node };
}

function trace({ log }) {
    const chunks = [];
    const word = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); chunks.push(b); };
    const chunk = ([address, data]) => { word(address); word(data.length); chunks.push(data); };
    word(844); word(1); word(257); word(log.length);
    for (const { name, args, writes, result, pages, output } of log) {
        const [params, type] = signatures[name];
        word(0); word(writes.length); writes.forEach(chunk);
        chunk([0, Buffer.from(name)]);
        word(args.length);
        args.forEach((arg, i) => { word(params[i] === "i64" ? 1 : 0); word(arg); });
        word(2_000_000_000);
        if (result === null) word(0); else { word(type === "i64" ? 2 : 1); word(result); }
        word(pages); word(output ? 1 : 0);
        if (output) chunk(output);
    }
    return Buffer.concat(chunks);
}

function replay(binary, file) {
    const start = performance.now();
    const run = spawnSync(binary, [source, file],
        { encoding: "utf8", maxBuffer: 1 << 26, env: { PATH: "/nonexistent" } });
    const ms = performance.now() - start;
    assert.equal(run.status, 0, run.error?.message ?? run.signal ?? run.stderr);
    return { ms, ns: run.stdout.trim().split("\n").map(Number) };
}

function rss(binary, file) {
    const run = spawnSync("/usr/bin/time", ["-f", "%M", binary, source, file],
        { encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(run.status, 0, run.stderr);
    return Number(run.stderr.trim().split("\n").at(-1));
}

const binaries = [reference, candidate];
const rows = [], context = [];
for (const direction of ["encode", "decode"]) {
    const first = record(direction, 4 * KiB, 1);
    const file = join(dir, `${direction}-first.bin`);
    writeFileSync(file, trace(first));
    const pairs = [];
    for (let round = 0; round < starts; round++) {
        const pair = [];
        for (const i of round % 2 ? [1, 0] : [0, 1]) pair[i] = replay(binaries[i], file).ms;
        pairs.push(pair);
    }
    rows.push({ direction, path: "first", length: 4 * KiB, ...compare(pairs, "ms") });
    for (const length of [4 * KiB, 32 * KiB]) {
        const work = record(direction, length, calls);
        const file = join(dir, `${direction}-${length}.bin`);
        writeFileSync(file, trace(work));
        const pairs = [];
        for (let round = -warmup; round < rounds; round++) {
            const pair = [];
            for (const i of round % 2 ? [1, 0] : [0, 1]) {
                const { ns } = replay(binaries[i], file);
                pair[i] = work.timed.map(j => ns[j] / 1000);
            }
            if (round >= 0) pairs.push(pair);
        }
        for (const percentile of [50, 95])
            rows.push({ direction, path: "warm", length, calls, ...compare(pairs, "µs", percentile) });
        const sorted = work.node.toSorted((a, b) => a - b);
        context.push({ direction, length, nodeP50: sorted[Math.floor(sorted.length / 2)],
            maxRssKiB: binaries.map(b => rss(b, file)), pages: work.log.at(-1).pages });
    }
}
console.log(JSON.stringify({ node: process.version, calls, level, trace: dir, rows, context }, null, 1));
const gain = rows.some(r => r.decision === "gain");
const safe = rows.every(r => r.low >= 0.95);
console.log(gain && safe ? "Candidate gains above 5% with no metric below 0.95." : "Inconclusive: keep the reference.");
