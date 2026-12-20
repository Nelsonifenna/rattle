// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

const compiler = resolve(process.env.RATTLE ?? "build/rattle");

test("source-only Wasm exports without main", (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "rattle-wasm-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const output = join(cwd, "library.wasm");
    writeFileSync(join(cwd, "core.rt"), `#![targets("wasm-js")]
#[lang = "prelude"] pub mod prelude {}
pub fn plus_one(n: u32) -> u32 { n + 1 }
`);
    writeFileSync(join(cwd, "app.rt"), `#![targets("wasm-js")]
fn twice(n: u32) -> u32 { n * 2 }
pub fn add(a: i32, b: i32) -> i32 { a + b }
pub fn odd(n: u32) -> u32 { core::plus_one(twice(n)) }
pub fn unused(n: u64) -> u64 { n }
pub fn high() -> usize { 4294967295 }
pub fn low() -> isize { -2147483648 }
const fn width() -> usize { if !0usize == 0xffff_ffff { 4 } else { 8 } }
const BYTES: usize = width();
pub fn word_bytes() -> usize { BYTES }
static COUNTER: u32 = 123;
pub fn read_counter() -> u32 { COUNTER }
pub fn difference(a: u32, b: u32) -> u32 { a - b }
pub fn product(a: i32, b: i32) -> i32 { a * b }
pub fn unsigned_product(a: u32, b: u32) -> u32 { a * b }
pub fn square_next(n: u32) -> u32 {
    let x = n as u64 + 1;
    (x * x) as u32
}
pub fn mask(n: i32) -> i32 { (n & 255) ^ 128 }
pub fn quotient(a: i32, b: i32) -> i32 { a / b }
pub fn unsigned_quotient(a: u32, b: u32) -> u32 { a / b }
pub fn unsupported(n: u32) -> u32 { n % 2 }
pub fn reachable(n: u32) -> u32 { unsupported(n) }
unsafe extern "Rattle" { pub safe fn platform() -> i32; }
pub fn indirect_user() -> i32 { platform() }
fn increment(x: i32) -> i32 { x + 1 }
pub fn choose(x: i32) -> i32 { if x < 0 { increment(x) } else { x } }
pub fn order(x: u32, y: u32) -> u32 {
    if x > y { 2 } else if x == y { 1 } else { 0 }
}
pub fn countdown(mut n: u32) -> u32 {
    let mut count = 0;
    while n > 0 { n -= 1; count += 1; }
    count
}
pub fn route(mut x: u32) -> u32 {
    loop {
        if x <= 2 {
            match x {
                0 => { x = 1; continue; }
                1 => { x = 42; break; }
                _ => return 17,
            }
        }
        return 99;
    }
    x
}
pub fn classify(x: i32) -> i32 {
    match x {
        -1 | 3 => increment(x),
        -2147483648 => 7,
        _ => x,
    }
}
pub fn nested(x: u32, y: u32) -> u32 {
    let n = match x {
        0 => match y { 1 => 40, _ => 20 },
        1 => 10,
        _ => return 0,
    };
    n + 2
}
pub fn is_zero(n: u32) -> bool { n == 0 }
pub fn check(skip: bool, n: u32) {
    if skip { return; }
    let _ = n - 1;
}
pub fn guarded(n: u32) -> u32 {
    check(is_zero(n), n);
    if is_zero(n) || (n - 1 == 0 && n + 1 == 2) { 42 } else { 17 }
}
pub fn joined(n: i32) -> i32 {
    let value;
    'done: {
        if n >= 0 { value = 10; break 'done; }
        value = n;
    }
    value + 32
}
pub const fn labeled(mut n: u32) -> u32 {
    let value = 'outer: loop {
        let mut left = 2u32;
        while left > 0 {
            match n {
                0 => break 'outer 10,
                1 => { n = 0; left = 0; continue 'outer; }
                2 => break,
                _ => { left -= 1; continue; }
            }
        }
        break left;
    };
    value + 32
}
const OUTER: u32 = labeled(1);
pub fn interpreted() -> u32 { OUTER }
pub fn nested_unsupported(x: u32) -> u32 { if x != 0 { unsupported(x) } else { 0 } }
`);

    function build(names, failure, threads = 4) {
        const result = spawnSync(compiler, [
            "build", "--unproved", "--target", "wasm-js", "--threads", String(threads),
            "--crate-name", "app", "--library-crates", "core", "--output", output,
            ...names.flatMap(name => ["--wasm-export", name]),
            "core=core.rt", "app=app.rt,core",
        ], { cwd, encoding: "utf8" });
        assert.ifError(result.error);
        if (failure) {
            assert.notEqual(result.status, 0);
            assert.match(result.stderr, failure);
            assert.equal(existsSync(output), false);
            return;
        }
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stderr, /no theorem covers it/);
        const bytes = readFileSync(output);
        assert(WebAssembly.validate(bytes));
        const module = new WebAssembly.Module(bytes);
        assert.deepEqual(WebAssembly.Module.imports(module), []);
        assert.deepEqual(WebAssembly.Module.exports(module), names.map(name => ({ name, kind: "function" })));
        return new WebAssembly.Instance(module).exports;
    }

    const both = build(["add", "odd"]);
    assert.equal(both.add(-7, 49), 42);
    assert.equal(both.odd(20), 41);
    assert.equal(both.odd(0x7fffffff) >>> 0, 0xffffffff);
    assert.throws(() => both.add(0x7fffffff, 1), WebAssembly.RuntimeError);
    assert.throws(() => both.add(-0x80000000, -1), WebAssembly.RuntimeError);
    assert.throws(() => both.odd(0x80000000), WebAssembly.RuntimeError);
    const parallel = readFileSync(output);
    build(["add", "odd"], undefined, 1);
    assert.deepEqual(readFileSync(output), parallel);
    assert.equal(build(["odd"]).odd(3), 7);
    const limits = build(["high", "low", "word_bytes", "difference", "mask"]);
    assert.equal(limits.high() >>> 0, 0xffffffff);
    assert.equal(limits.low(), -0x80000000);
    assert.equal(limits.word_bytes(), 4);
    assert.equal(limits.difference(100, 58), 42);
    assert.throws(() => limits.difference(0, 1), WebAssembly.RuntimeError);
    assert.equal(limits.mask(0x1aa), 42);
    const { product, unsigned_product } = build(["product", "unsigned_product"]);
    assert.equal(product(-0x40000000, 2), -0x80000000);
    assert.throws(() => product(-0x80000000, -1), WebAssembly.RuntimeError);
    assert.throws(() => product(-0x40000001, 2), WebAssembly.RuntimeError);
    assert.equal(unsigned_product(65535, 65537) >>> 0, 0xffffffff);
    assert.throws(() => unsigned_product(65536, 65536), WebAssembly.RuntimeError);
    const { square_next } = build(["square_next"]);
    assert.equal(square_next(65534) >>> 0, 65535 ** 2);
    assert.throws(() => square_next(65535), WebAssembly.RuntimeError);
    assert.throws(() => square_next(0xffffffff), WebAssembly.RuntimeError);
    const { quotient, unsigned_quotient } = build(["quotient", "unsigned_quotient"]);
    assert.equal(quotient(-7, 2), -3);
    assert.equal(quotient(-0x80000000, 1), -0x80000000);
    assert.equal(unsigned_quotient(0xffffffff, 65535), 65537);
    assert.throws(() => quotient(-0x80000000, -1), WebAssembly.RuntimeError);
    assert.throws(() => quotient(1, 0), WebAssembly.RuntimeError);
    assert.throws(() => unsigned_quotient(1, 0), WebAssembly.RuntimeError);
    const names = [
        "choose", "order", "countdown", "route", "classify", "nested",
        "guarded", "joined", "labeled", "interpreted",
    ];
    const flow = build(names);
    assert.equal(flow.choose(-2), -1);
    assert.equal(flow.choose(0), 0);
    assert.equal(flow.choose(0x7fffffff), 0x7fffffff);
    assert.equal(flow.order(0, 0xffffffff), 0);
    assert.equal(flow.order(0x80000000, 0x80000000), 1);
    assert.equal(flow.order(0xffffffff, 0), 2);
    assert.equal(flow.classify(-1), 0);
    assert.equal(flow.classify(3), 4);
    assert.equal(flow.classify(-0x80000000), 7);
    assert.equal(flow.classify(0x7fffffff), 0x7fffffff);
    assert.equal(flow.nested(0, 1), 42);
    assert.equal(flow.nested(0, 2), 22);
    assert.equal(flow.nested(1, 0), 12);
    assert.equal(flow.nested(2, 1), 0);
    assert.equal(flow.guarded(0), 42);
    assert.equal(flow.guarded(1), 42);
    assert.equal(flow.guarded(2), 17);
    assert.equal(flow.guarded(0xffffffff), 17);
    assert.equal(flow.joined(-1), 31);
    assert.equal(flow.joined(0), 42);
    runInNewContext("check()", {
        check() {
            assert.equal(flow.labeled(0), 42);
            assert.equal(flow.labeled(1), 42);
            assert.equal(flow.labeled(1), flow.interpreted());
            assert.equal(flow.labeled(2), 34);
            assert.equal(flow.labeled(3), 32);
            for (const n of [0, 1, 7, 10000]) assert.equal(flow.countdown(n), n);
            for (let i = 0; i < 100; i++) {
                assert.equal(flow.route(0), 42);
                assert.equal(flow.route(1), 42);
                assert.equal(flow.route(2), 17);
                assert.equal(flow.route(3), 99);
            }
        },
    }, { timeout: 3000 });
    const flowBytes = readFileSync(output);
    build(names, undefined, 1);
    assert.deepEqual(readFileSync(output), flowBytes);
    build(["guarded", "is_zero"], /unsupported result Bool/);
    build(["check"], /unsupported parameter Bool/);
    build(["nested_unsupported"], /unsupported.*Rem/);
    build(["unused"], /unsupported parameter/);
    build(["reachable"], /unsupported.*Rem/);
    build(["read_counter"], /memory access/);
    build(["indirect_user"], /foreign/);
    build(["add", "add"], /duplicate Wasm export/);
    build(["twice"], /no public root function/);
    build(["missing"], /no public root function/);
    build([], /at least one/);
    assert.equal(build(["add"]).add(20, 22), 42);
});

test("zlib compress_bound at stored block boundaries", (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "rattle-zlib-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const source = resolve(import.meta.dirname, "../../examples/zlib/zip/src/wasm.rt");
    const output = join(cwd, "bound.wasm");
    const result = spawnSync(compiler, [
        "build", "--unproved", "--target", "wasm-js", "--crate-name", "zip",
        "--wasm-export", "compress_bound", "--output", output, `zip=${source}`,
    ], { cwd, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const module = new WebAssembly.Module(readFileSync(output));
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    assert.deepEqual(WebAssembly.Module.exports(module), [{ name: "compress_bound", kind: "function" }]);
    const { compress_bound } = new WebAssembly.Instance(module).exports;
    assert.equal(compress_bound(0), 11);
    assert.equal(compress_bound(65534), 65545);
    assert.equal(compress_bound(65535), 65551);
    assert.equal(compress_bound(65536), 65552);
    assert.equal(compress_bound(131070), 131091);
    assert.equal(compress_bound(0x7fffffff) >>> 0, 2147647498);
});

const stackTop = 16 * 1024 * 1024;

function buildWithMemory(cwd, source, names) {
    const output = join(cwd, "module.wasm");
    const core = resolve(import.meta.dirname, "../../examples/zlib/wasm/core.rt");
    const result = spawnSync(compiler, [
        "build", "--unproved", "--target", "wasm-js", "--library-crates", "core",
        "--crate-name", "app", "--output", output,
        ...names.flatMap(name => ["--wasm-export", name]),
        `core=${core}`, `app=${source},core`,
    ], { cwd, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const module = new WebAssembly.Module(readFileSync(output));
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    assert.deepEqual(WebAssembly.Module.exports(module), [
        ...names.map(name => ({ name, kind: "function" })),
        { name: "memory", kind: "memory" },
    ]);
    return () => new WebAssembly.Instance(module).exports;
}

test("byte slices, fixed arrays and stack cleanup", (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "rattle-memory-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    writeFileSync(join(cwd, "app.rt"), `#![targets("wasm-js")]
pub fn read(bytes: &[u8], i: usize) -> u32 { bytes[i] as u32 }
pub fn write(dst: &mut [u8], i: usize, src: &[u8]) -> u32 {
    dst[i] = src[0];
    dst[i] as u32
}
pub fn sum(a: &[u8], b: &[u8]) -> u32 { read(a, 0) + read(b, 0) }
pub fn local(i: usize) -> u32 {
    let mut bytes = [1u8, 2, 3, 4];
    let copy = bytes;
    bytes[1] = 40;
    bytes[i] as u32 + read(&copy, i)
}
fn bump(n: &mut u32) { *n += 1; }
pub fn stack(mut n: u32) -> u32 {
    let mut value = 0;
    bump(&mut value);
    loop {
        let mut x = value;
        bump(&mut x);
        match n {
            0 => break,
            1 => return x,
            _ => { n -= 2; value = x; continue; }
        }
    }
    value
}
pub fn full(i: usize) -> u32 {
    let mut bytes = [0u8; ${stackTop - 64}];
    bytes[0] = 42;
    read(&bytes, i)
}
pub fn overflow() -> u32 {
    let mut n = 0;
    bump(&mut n);
    n + full(0)
}
`);
    const fresh = buildWithMemory(cwd, "app.rt", ["read", "write", "sum", "local", "stack", "full", "overflow"]);
    const wasm = fresh();
    const p = stackTop;
    const bytes = new Uint8Array(wasm.memory.buffer, p);
    bytes.set([1, 2, 255, 4]);
    assert.equal(wasm.write(p, 2, 1, p + 2, 2), 255);
    assert.deepEqual([...bytes.slice(0, 4)], [1, 255, 255, 4]);
    assert.equal(wasm.sum(p + 1, 2, p + 1, 1), 510);
    assert.equal(wasm.local(1), 42);
    assert.equal(wasm.stack(1000), 501);
    assert.equal(wasm.stack(999), 501);
    assert.equal(wasm.full(0), 42);
    assert.equal(wasm.full(stackTop - 65), 0);
    assert.equal(bytes[1], 255);
    assert.throws(() => fresh().overflow(), WebAssembly.RuntimeError);
    assert.throws(() => fresh().local(4), WebAssembly.RuntimeError);
    assert.throws(() => fresh().read(p, 1, 1), WebAssembly.RuntimeError);
    assert.throws(() => fresh().write(p, 2, 2, p + 2, 1), WebAssembly.RuntimeError);
    assert.throws(() => fresh().write(p, 2, 0, p + 1, 2), WebAssembly.RuntimeError);
    assert.throws(() => fresh().write(p + 1, 2, 0, p, 2), WebAssembly.RuntimeError);
});

test("Adler-32 on host buffers across block and memory boundaries", (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "rattle-adler-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const source = resolve(import.meta.dirname, "../../third_party/adler2/checksum/src/wasm.rt");
    const fresh = buildWithMemory(cwd, source, ["adler32"]);
    const { adler32, memory } = fresh();
    const end = memory.buffer.byteLength;
    assert.equal(adler32(end, 0), 1);
    for (const length of [1, 7, 8, 9, 4095, 4096, 4097, 8193, 65536, 65537]) {
        if (length > memory.buffer.byteLength - stackTop) memory.grow(1);
        const start = memory.buffer.byteLength - length;
        const bytes = new Uint8Array(memory.buffer, start, length);
        let a = 1, b = 0;
        for (let i = 0; i < length; i++) {
            bytes[i] = (i * 199 + 13) & 255;
            a = (a + bytes[i]) % 65521;
            b = (b + a) % 65521;
        }
        assert.equal(adler32(start, length) >>> 0, b * 65536 + a, `length ${length}`);
    }
    for (const [start, length] of [[stackTop - 1, 1], [end + 1, 0], [end - 1, 2], [stackTop, -1], [-1, 2]]) {
        assert.throws(() => fresh().adler32(start, length), WebAssembly.RuntimeError);
    }
});
