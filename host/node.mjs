#!/usr/bin/env node
import { readFileSync, readSync, writeFileSync, writeSync } from 'node:fs';
import { createHash, randomFillSync } from 'node:crypto';
import { createHost, run } from './host.mjs';

const words = process.argv.slice(2);
let noWait = false;
let listing = null;
const folders = [];
const given = {};
while (words.length > 0 && words[0].startsWith('--')) {
  const option = words.shift();
  if (option === '--nowait') noWait = true;
  else if (option === '--dir') folders.push(words.shift());
  else if (option === '--file') {
    const [name, from] = words.shift().split('=');
    given[name] = readFileSync(from);
  }
  else if (option === '--files') listing = words.shift();
  else words.length = 0;
}
const path = words[0];
if (!path) {
  process.stderr.write('usage: node host/node.mjs [--nowait] [--dir FOLDER]... [--file NAME=PATH]... [--files LIST] program.wasm [argument...]\n');
  process.exit(2);
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));
let ahead = [];

function fill(limit, blocking) {
  const buffer = Buffer.alloc(limit);
  try {
    const count = readSync(0, buffer, 0, limit, null);
    return buffer.subarray(0, count);
  } catch (error) {
    if (error.code === 'EAGAIN') {
      if (!blocking) return null;
      Atomics.wait(sleeper, 0, 0, 5);
      return fill(limit, blocking);
    }
    if (error.code === 'EOF') return buffer.subarray(0, 0);
    throw error;
  }
}

function writeAll(fd, chunk) {
  let done = 0;
  while (done < chunk.length) {
    try {
      done += writeSync(fd, chunk, done);
    } catch (error) {
      if (error.code !== 'EAGAIN') throw error;
      Atomics.wait(sleeper, 0, 0, 1);
    }
  }
}

const io = {
  stdout: (chunk) => writeAll(1, chunk),
  stderr: (chunk) => writeAll(2, chunk),
  read(limit, blocking) {
    if (ahead.length > 0) {
      const taken = ahead.slice(0, limit);
      ahead = ahead.slice(limit);
      return Uint8Array.from(taken);
    }
    return fill(limit, blocking);
  },
  pending() {
    return ahead.length;
  },
  waitInput(timeout) {
    if (ahead.length > 0) return true;
    if (!process.stdin.isTTY) return true;
    const end = timeout < 0 ? Infinity : Date.now() + timeout;
    for (;;) {
      const got = fill(4096, false);
      if (got !== null) {
        ahead = Array.from(got);
        return true;
      }
      if (Date.now() >= end) return false;
      Atomics.wait(sleeper, 0, 0, Math.min(5, Math.max(1, end - Date.now())));
    }
  },
  realtime: () => BigInt(Date.now()) * 1000000n,
  monotonic: () => process.hrtime.bigint(),
  sleep(nanos) {
    if (nanos > 0n) Atomics.wait(sleeper, 0, 0, Number(nanos) / 1e6);
  },
  random: (target) => randomFillSync(target),
  size() {
    if (!process.stdout.isTTY) return null;
    return { rows: process.stdout.rows, columns: process.stdout.columns };
  },
};

const module = new WebAssembly.Module(readFileSync(path));
const host = createHost(io, { args: words, env: process.env, stdin: noWait ? 'nowait' : 'block', folders, files: given });
const instance = new WebAssembly.Instance(module, host.imports(module));
const outcome = run(instance, host);
if (outcome.reason !== 'returned' && outcome.reason !== 'exit') {
  process.stderr.write(`rattle-wasm: ${outcome.reason}\n`);
  if (outcome.error && process.env.RATTLE_WASM_STACK) process.stderr.write(`${outcome.error.stack}\n`);
}
if (listing) {
  const lines = [...host.files.files.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, bytes]) => `${name}\t${bytes.length}\t${createHash('sha256').update(bytes).digest('hex')}\n`);
  writeFileSync(listing, lines.join(''));
}
process.exitCode = outcome.status;
