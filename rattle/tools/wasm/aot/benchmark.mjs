#!/usr/bin/env node
// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [, , reference, driver, wasm, ...traces] = process.argv;
assert.ok(wasm && traces.length > 0,
    "usage: bazel run //tools/wasm/aot:benchmark -- /absolute/zip.wasm /absolute/TRACE.bin...");
const rounds = 11;
const folder = mkdtempSync(join(tmpdir(), "rattle-aot-"));
const replay = join(folder, "replay");

function parse(file) {
    const bytes = readFileSync(file);
    let at = 0;
    const word = () => { const value = bytes.readUInt32LE(at); at += 4; return value; };
    const chunk = () => {
        const address = word(), length = word();
        const data = bytes.subarray(at, at + length);
        at += length;
        return [address, data];
    };
    word();
    assert.equal(word(), 1, "one instance");
    word();
    const calls = [];
    for (let count = word(); count > 0; count--) {
        word();
        const writes = [];
        for (let n = word(); n > 0; n--) writes.push(chunk());
        const name = chunk()[1].toString();
        const args = [];
        for (let n = word(); n > 0; n--) args.push([word(), word()]);
        word();
        if (word() !== 0) word();
        word();
        if (word() === 1) chunk();
        calls.push({ name, writes, args });
    }
    return calls;
}

const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

function run(binary, args) {
    const start = performance.now();
    const result = spawnSync(binary, args, { maxBuffer: 1 << 28, env: { PATH: "/nonexistent" } });
    const ms = performance.now() - start;
    assert.equal(result.status, 0, `${binary}: ${result.signal ?? result.status} ${result.stderr}`);
    return { ms, stdout: result.stdout };
}

function node(calls, module) {
    const exports = new WebAssembly.Instance(module).exports;
    return calls.map(({ name, writes, args }) => {
        for (const [address, data] of writes) new Uint8Array(exports.memory.buffer, address, data.length).set(data);
        const values = args.map(([wide, value]) => wide === 1 ? BigInt(value) : value);
        const before = performance.now();
        exports[name](...values);
        return (performance.now() - before) * 1e6;
    });
}

const module = new WebAssembly.Module(readFileSync(wasm));
for (const trace of traces.map(t => resolve(t))) {
    const calls = parse(trace);
    const direction = trace.includes("decode") ? "decode" : "encode";
    const timed = calls.flatMap((call, i) => call.name === direction ? [i] : []);
    const built = run(driver, [folder, wasm, trace]);
    assert.equal(built.stdout.toString().trim(), "replay: true");
    chmodSync(replay, 0o755);
    const interpreted = [], compiled = [], native = [];
    for (let round = 0; round < rounds; round++) {
        const lines = run(reference, [wasm, trace]).stdout.toString().trim().split("\n").map(Number);
        interpreted.push(median(timed.map(i => lines[i])));
        const times = run(replay, []).stdout;
        compiled.push(median(timed.map(i => Number(times.readBigUInt64LE(8 * i)))));
        const nanoseconds = node(calls, module);
        native.push(median(timed.map(i => nanoseconds[i])));
    }
    const [i, c, n] = [interpreted, compiled, native].map(values => median(values) / 1000);
    console.log(JSON.stringify({
        trace: trace.split("/").at(-1), calls: timed.length,
        interpreterUs: +i.toFixed(1), compiledUs: +c.toFixed(1), nodeUs: +n.toFixed(1),
        speedup: +(i / c).toFixed(1), compiledOverNode: +(c / n).toFixed(2),
        buildMs: Math.round(built.ms), bytes: statSync(replay).size,
    }));
}
