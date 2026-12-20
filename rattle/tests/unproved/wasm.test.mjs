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
