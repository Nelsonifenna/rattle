// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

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
pub fn unsupported(n: u32) -> u32 { n / 2 }
pub fn reachable(n: u32) -> u32 { unsupported(n) }
unsafe extern "Rattle" { pub safe fn platform() -> i32; }
pub fn indirect_user() -> i32 { platform() }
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
    build(["unused"], /unsupported parameter/);
    build(["reachable"], /unsupported.*Div/);
    build(["read_counter"], /memory access/);
    build(["indirect_user"], /foreign/);
    build(["add", "add"], /duplicate Wasm export/);
    build(["twice"], /no public root function/);
    build(["missing"], /no public root function/);
    build([], /at least one/);
    assert.equal(build(["add"]).add(20, 22), 42);
});
