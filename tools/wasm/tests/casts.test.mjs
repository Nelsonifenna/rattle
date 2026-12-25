import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync as read, rmSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { list } from '../proofs/deposit.mjs'
import { expectedExit } from './results.mjs'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const load = (file) => import(pathToFileURL(join(home, file)))
const { build, compile, sha } = await load('driver.mjs')
const { execute } = await load('host.mjs')
const { verifyTerm } = await load('proofs/entry.mjs')

function project(t) {
    const dir = mkdtempSync(join(tmpdir(), 'rattle cast '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

const loss = new Error('LossyCast')
function library(t, probes) {
    const dir = project(t)
    const out = join(dir, 'out')
    mkdirSync(out)
    const exports = probes.map(({ name, params = [], results = ['i32'] }) => ({ name, params, results }))
    write(join(dir, 'ffi.json'), JSON.stringify({ imports: [], exports }))
    const source = probes.map(({ code }) => code).join('\n') + '\nfn main() {}\n'
    const report = build(Buffer.from(source), out, 'library')
    assert.equal(report.traps, 0)
    const module = new WebAssembly.Module(read(join(out, 'program.wasm')))
    const abort = (kind) => {
        assert.equal(kind, 5)
        throw loss
    }
    const fail = () => assert.fail('Unexpected import')
    return new WebAssembly.Instance(module, { rattle: { abort, trap: fail, remainder: fail } }).exports
}

test('Preserve the output before an exact cast stops and keep Rust truncation separate', async (t) => {
    const dir = project(t)
    for (const [dialect, target, input, result] of [
        ['', 'i32', 2147483647, 2147483647],
        ['', 'i32', 2147483648, null],
        ['', 'u8', 256, null],
        ['#![dialect(Rust)]', 'i32', 2147483648, -2147483648],
        ['#![dialect(Rust)]', 'u8', 256, 0]
    ]) {
        const source = `${dialect}
fn convert(x: u32) -> ${target} { x as ${target} }
fn main() {
    println!("before");
    println!("{}", convert(${input}));
}`
        const app = compile(Buffer.from(source), 'app', dir)
        const mir = app.interpret()
        const wasm = await execute(app.bytes, { timeoutMs: 10000, outputBytes: 1024 })
        assert.equal(app.traps, 0)
        assert.equal(mir.outcome, result === null ? 'faulted: LossyCast' : 'returned 0')
        assert.equal(wasm.reason, result === null ? 'lossy-cast' : 'return')
        assert.equal(wasm.code, result === null ? 1 : 0)
        assert.deepEqual(expectedExit(mir.outcome), { reason: wasm.reason, code: wasm.code })
        assert.equal(mir.stdout.toString(), result === null ? 'before\n' : `before\n${result}\n`)
        assert.deepEqual(wasm.stdout, mir.stdout)
    }
})

test('Check both casts for every u32 and reject changed source, MIR, host and guest code', (t) => {
    const dir = project(t)
    const source = read(new URL('./casts/main.rt', import.meta.url))
    const abi = read(new URL('./casts/ffi.json', import.meta.url))
    const out = join(dir, '.rattle-wasm')
    mkdirSync(out)
    write(join(dir, 'ffi.json'), abi)
    const report = build(source, out, 'library')
    const mir = read(join(out, 'program.rtm'))
    const bytes = read(join(out, 'program.wasm'))
    assert.equal(report.mir, sha(mir))
    assert.equal(report.module, sha(bytes))

    const imports = `from RattleWasmOutput.CastExports use Checked, check
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl`
    const claim = (src, mir, wasm, manifest = abi) => [src, manifest, mir, wasm].map(list).join(' ')
    const original = claim(source, mir, bytes)
    function verify(src, unit, wasm, manifest) {
        assert.ok(WebAssembly.validate(wasm))
        const args = claim(src, unit, wasm, manifest)
        verifyTerm(
            `${imports}
pub witness : Checked ${args}
witness = check ${args} refl refl refl refl refl refl refl
`,
            `pub mod Proof
from Application.Proof use witness
${imports}
pub checked : Checked ${original}
checked = witness
`
        )
    }
    function change(input, before, position, replacement) {
        const needle = Buffer.from(before)
        const i = input.indexOf(needle)
        assert.ok(i >= 0)
        assert.equal(input.lastIndexOf(needle), i)
        const copy = Buffer.from(input)
        copy[i + position] = replacement
        assert.notEqual(sha(input), sha(copy))
        return copy
    }
    verify(source, mir, bytes)
    const wide = Buffer.from(abi.toString().replace('"i32"', '"i64"'))
    assert.throws(() => verify(source, mir, bytes, wide), /TypeMismatch.*witness/)
    const edited = Buffer.from(source.toString().replace('x as u8', '0'))
    assert.throws(() => verify(edited, mir, bytes), /TypeMismatch.*witness/)
    const rust = compile(Buffer.from('#![dialect(Rust)]\n' + source), 'app', dir)
    const truncating = read(join(dir, 'app.rtm'))
    assert.notEqual(rust.mir, report.mir)
    assert.throws(() => verify(source, truncating, bytes), /TypeMismatch.*witness/)
    for (const altered of [
        change(bytes, [5, ...Buffer.from('abort'), 0, 0], 1, 65),
        change(bytes, [65, 255, 1, 75, 4, 64], 1, 254),
        change(bytes, [65, 5, 16, 0, 0, 11, 33, 3], 1, 4)
    ])
        assert.throws(() => verify(source, mir, altered), /TypeMismatch.*witness/)
})

test('Check both ends of each integer range, including the high word of a 128-bit input', (t) => {
    const integers = [8, 16, 32, 64, 128].flatMap((bits) => {
        const half = 1n << BigInt(bits - 1)
        return [
            [`i${bits}`, -half, half - 1n],
            [`u${bits}`, 0n, 2n * half - 1n]
        ]
    })
    const probes = []
    for (const [from, low, high] of integers) {
        for (const [to, min, max] of integers) {
            for (const x of new Set([low, high, min - 1n, min, max, max + 1n, -1n, 0n, 1n << 64n])) {
                if (x < low || x > high) continue
                const name = `probe_${probes.length}`
                const ok = x >= min && x <= max
                const code = `pub fn ${name}() -> u32 {
    let x: ${from} = ${x};
    let y: ${to} = x as ${to};
    if y == ${ok ? x : 0} { 1 } else { 0 }
}`
                probes.push({ name, code, ok, label: `${x}${from} as ${to}` })
            }
        }
    }
    const guest = library(t, probes)
    for (const { name, ok, label } of probes) {
        if (ok) assert.equal(guest[name](), 1, label)
        else assert.throws(guest[name], (error) => error === loss, label)
    }
})

test('Keep the high word when checking a 128-bit integer against the float precision limit', (t) => {
    const probes = []
    for (const [type, bits] of [
        ['f32', 24n],
        ['f64', 53n]
    ]) {
        const limit = 1n << bits
        const high = 1n << 64n
        for (const from of ['i128', 'u128']) {
            const values = [0n, limit, limit + 1n, limit + 2n, high, high + 1n]
            if (from === 'i128') values.push(-limit, -limit - 1n, -high, 1n - high)
            for (const x of values) {
                const name = `wide_${probes.length}`
                const code = `pub fn ${name}() -> ${type} { let x: ${from} = ${x}; x as ${type} }`
                probes.push({ name, code, results: [type], x, limit, label: `${x}${from} as ${type}` })
            }
        }
    }
    const guest = library(t, probes)
    for (const { name, x, limit, label } of probes) {
        if (x >= -limit && x <= limit) assert.equal(guest[name](), Number(x), label)
        else assert.throws(guest[name], (error) => error === loss, label)
    }
})

test('Check exact floats before rounding, saturation or the loss of negative zero', (t) => {
    const casts = [
        [
            'f32',
            'i64',
            [[-0], [1.5], [NaN], [Infinity], [-(2 ** 24), -(1n << 24n)], [2 ** 24, 1n << 24n], [2 ** 24 + 2]]
        ],
        ['f64', 'i64', [[0, 0n], [-0], [NaN], [1.5], [2 ** 53, 1n << 53n], [2 ** 53 + 2]]],
        ['f64', 'u8', [[-1], [0, 0], [255, 255], [256]]],
        ['f64', 'i8', [[-129], [-128, -128], [127, 127], [128]]],
        [
            'i32',
            'f32',
            [
                [-(2 ** 31)],
                [-(2 ** 24) - 2],
                [-(2 ** 24) - 1],
                [-(2 ** 24), -(2 ** 24)],
                [2 ** 24, 2 ** 24],
                [2 ** 24 + 1],
                [2 ** 24 + 2],
                [2 ** 31 - 1]
            ]
        ],
        ['u32', 'f32', [[0, 0], [2 ** 24, 2 ** 24], [2 ** 24 + 1], [2 ** 24 + 2], [2 ** 32 - 1]]],
        ['i64', 'f32', [[1n << 24n, 2 ** 24], [-(1n << 24n) - 1n], [(1n << 24n) + 2n]]],
        ['u64', 'f64', [[1n << 53n, 2 ** 53], [(1n << 53n) + 1n], [(1n << 64n) - 1n]]],
        ['f64', 'f32', [[1.5, 1.5], [-0, -0], [Infinity, Infinity], [1.1], [NaN]]],
        ['f32', 'f64', [[1.5, 1.5], [-0, -0], [NaN]]]
    ]
    const abi = (type) => (type.startsWith('f') ? type : type.endsWith('64') ? 'i64' : 'i32')
    const probes = casts.map(([from, to, cases]) => {
        const name = `from_${from}_to_${to}`
        const code = `pub fn ${name}(v: ${from}) -> ${to} { v as ${to} }`
        return { name, code, params: [abi(from)], results: [abi(to)], cases }
    })
    const guest = library(t, probes)
    for (const { name, cases } of probes) {
        for (const [x, expected] of cases) {
            const label = `${name}(${x})`
            if (expected === undefined)
                assert.throws(
                    () => guest[name](x),
                    (error) => error === loss,
                    label
                )
            else assert.equal(guest[name](x), expected, label)
        }
    }
})
