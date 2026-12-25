import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync as read, rmSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { expectedExit } from './results.mjs'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const load = (file) => import(pathToFileURL(join(home, file)))
const { build, compile } = await load('driver.mjs')
const { execute } = await load('host.mjs')

function project(t) {
    const dir = mkdtempSync(join(tmpdir(), 'rattle arithmetic '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

const overflow = ['faulted: Overflow', 'overflow']
const zero = ['faulted: DivisionByZero', 'division-by-zero']
const shift = ['faulted: ShiftOutOfRange', 'shift-out-of-range']
const abort = ['aborted: UserAbort', 'user-abort']
const rust = '#![dialect(Rust)]\n'

test('Keep the output before an arithmetic fault and distinguish the Rust dialect', async (t) => {
    const dir = project(t)
    for (const [type, arg, expression, expected, dialect = ''] of [
        ['u32', 4294967294, 'x + 1', 4294967295],
        ['u32', 4294967295, 'x + 1', overflow],
        ['u32', 4294967295, 'x + 1', abort, rust],
        ['u32', 4294967295, 'x.wrapping_add(1)', 0],
        ['u32', 4294967295, 'x.saturating_add(1)', 4294967295],
        ['u32', 4294967295, 'x.wrapping_add(1)', 0, rust],
        ['i8', -128, '-x', overflow],
        ['i8', -128, 'x.abs()', abort],
        ['i8', -127, 'x.abs()', 127],
        ['u16', 0, 'x - 1', overflow],
        ['i32', -2147483648, 'x % -1', overflow],
        ['i32', -2147483648, 'x.wrapping_rem(-1)', 0],
        ['u64', 1, 'x / 0', zero],
        ['u64', 1, 'x / 0', abort, rust],
        ['i64', 1, 'x >> -1', shift],
        ['u8', 1, 'x << 8', shift],
        ['u8', 1, 'x << 8', abort, rust],
        ['u8', 255, 'x << 7', 128],
        ['i128', -(1n << 127n), 'x / -1', overflow],
        ['i128', -(1n << 127n), 'x.abs()', abort],
        ['i128', -(1n << 127n), 'x.wrapping_div(-1)', -(1n << 127n)],
        ['i128', -(1n << 127n), 'x.wrapping_rem(-1)', 0],
        ['u128', 1n << 64n, 'x * x', overflow]
    ]) {
        const label = `${dialect}${type} ${arg} in ${expression}`
        const src = `${dialect}fn one(x: ${type}) -> ${type} { ${expression} }
fn main() {
    println!("before");
    println!("{}", one(${arg}));
}`
        const app = compile(Buffer.from(src), 'app', dir)
        const mir = app.interpret()
        const wasm = await execute(app.bytes, { timeoutMs: 10000, outputBytes: 1024 })
        const fault = Array.isArray(expected)
        assert.equal(app.traps, 0, label)
        assert.equal(mir.outcome, fault ? expected[0] : 'returned 0', label)
        assert.equal(wasm.reason, fault ? expected[1] : 'return', label)
        assert.equal(wasm.code, fault ? 1 : 0, label)
        assert.deepEqual(expectedExit(mir.outcome), { reason: wasm.reason, code: wasm.code }, label)
        assert.equal(mir.stdout.toString(), fault ? 'before\n' : `before\n${expected}\n`, label)
        assert.deepEqual(wasm.stdout, mir.stdout, label)
    }
})

function library(t, probes) {
    const dir = project(t)
    const out = join(dir, 'out')
    mkdirSync(out)
    const exports = probes.map(({ name, params = [] }) => ({ name, params, results: ['i32'] }))
    write(join(dir, 'ffi.json'), JSON.stringify({ imports: [], exports }))
    const source = probes.map(({ body }) => body).join('\n') + '\nfn main() {}\n'
    const report = build(Buffer.from(source), out, 'library')
    assert.equal(report.traps, 0)
    const module = new WebAssembly.Module(read(join(out, 'program.wasm')))
    const fail = () => assert.fail('Unexpected import')
    const faults = [6, 7, 8].map((code) => Object.assign(new Error('Guest stopped'), { code }))
    const abort = (code) => {
        throw faults[code - 6] ?? Error('Unexpected abort ' + code)
    }
    return new WebAssembly.Instance(module, { rattle: { abort, trap: fail, remainder: fail } }).exports
}

test('Check the full operand before truncation for all ten integer types', (t) => {
    const probes = []
    for (const width of [8, 16, 32, 64, 128]) {
        for (const signed of [false, true]) {
            const type = (signed ? 'i' : 'u') + width
            const bits = BigInt(width)
            const limit = 1n << (signed ? bits - 1n : bits)
            const min = signed ? -limit : 0n
            const max = limit - 1n
            function probe(a, op, b, result, code, rhs = type) {
                const name = `integer_${probes.length}`
                const unary = b === undefined
                const args = unary ? '' : `let y: ${rhs} = ${b};`
                const expression = unary ? op : `x ${op} y`
                const body = `pub fn ${name}() -> u32 {
    let x: ${type} = ${a};
    ${args}
    let z: ${type} = ${expression};
    if z == ${result} { 1 } else { 0 }
}`
                probes.push({ name, body, code })
            }
            const exact = (a, op, b, n) =>
                probe(a, op, b, n < min || n > max ? 0 : n, n < min || n > max ? 6 : 0)
            for (const [a, b] of [
                [max, 1n],
                [max, 0n],
                [max, 2n],
                [min, 1n],
                [max / 2n, 2n],
                [min, max],
                [max, max],
                [min, min],
                ...(signed
                    ? [
                          [min, -1n],
                          [min / 2n, 2n],
                          [-1n, -1n],
                          [max, -1n]
                      ]
                    : [])
            ]) {
                exact(a, '+', b, a + b)
                exact(a, '-', b, a - b)
                exact(a, '*', b, a * b)
                const code = b === 0n ? 7 : a / b > max ? 6 : 0
                probe(a, '/', b, code ? 0 : a / b, code)
                probe(a, '%', b, code ? 0 : a % b, code)
            }
            if (signed) {
                probe(min, '-x', undefined, 0, 6)
                probe(min + 1n, '-x', undefined, max, 0)
                probe(min, 'x.wrapping_abs()', undefined, min, 0)
            }
            for (const op of ['<<', '>>']) {
                probe(1, op, bits - 1n, op === '>>' ? 0 : signed ? min : limit / 2n, 0)
                probe(1, op, bits, 0, 8)
                probe(1, op, -1, 0, 8, 'i8')
                probe(1, op, 1n << 32n, 0, 8, 'u64')
                probe(1, op, 1n << 64n, 0, 8, 'u128')
            }
            if (width === 128) {
                const half = 1n << 64n
                for (const [a, b] of [
                    [half, half],
                    [half - 1n, half - 1n],
                    [half, half - 1n],
                    [max, half],
                    [half / 2n, half],
                    ...(signed
                        ? [
                              [-half / 2n, half],
                              [-half / 2n - 1n, half]
                          ]
                        : [])
                ]) {
                    exact(a, '*', b, a * b)
                    exact(a, '+', b, a + b)
                    exact(a, '-', b, a - b)
                }
            }
        }
    }
    const guest = library(t, probes)
    for (const { name, body, code } of probes) {
        if (code) assert.throws(guest[name], (error) => error.code === code, body)
        else assert.equal(guest[name](), 1, body)
    }
})

test('Keep saturation, wrapped words and overflow flags separate from strict faults', (t) => {
    const probes = []
    for (const width of [8, 16, 32, 64, 128]) {
        for (const signed of [false, true]) {
            const type = (signed ? 'i' : 'u') + width
            const limit = 1n << BigInt(signed ? width - 1 : width)
            const min = signed ? -limit : 0n
            const max = limit - 1n
            const narrow = signed ? BigInt.asIntN : BigInt.asUintN
            for (const [a, b] of [
                [max, 1n],
                [min, 1n],
                [max, 2n],
                [max / 2n, 2n],
                ...(signed
                    ? [
                          [min, -1n],
                          [min, 2n],
                          [-1n, -1n],
                          [min / 2n, 2n]
                      ]
                    : [])
            ]) {
                for (const [op, exact] of [
                    ['add', a + b],
                    ['sub', a - b],
                    ['mul', a * b]
                ]) {
                    const name = `modes_${probes.length}`
                    const clamp = exact < min ? min : exact > max ? max : exact
                    const wrap = narrow(width, exact)
                    const body = `pub fn ${name}() -> u32 {
    let x: ${type} = ${a};
    let y: ${type} = ${b};
    let (word, carry) = x.overflowing_${op}(y);
    if word != ${wrap} { return 1; }
    if carry != ${exact !== wrap} { return 2; }
    if x.wrapping_${op}(y) != ${wrap} { return 3; }
    if x.saturating_${op}(y) != ${clamp} { return 4; }
    0
}`
                    probes.push({ name, body })
                }
            }
        }
    }
    const guest = library(t, probes)
    for (const { name, body } of probes) assert.equal(guest[name](), 0, body)
})

test('Compare every pair of 8-bit arguments with exact arithmetic', (t) => {
    const probes = []
    for (const type of ['i8', 'u8']) {
        const signed = type === 'i8'
        const narrow = signed ? (n) => (n << 24) >> 24 : (n) => n & 255
        for (const [op, evaluate] of [
            ['+', (x, y) => x + y],
            ['-', (x, y) => x - y],
            ['*', (x, y) => x * y],
            ['/', (x, y) => Math.trunc(x / y)],
            ['%', (x, y) => x % y],
            ['<<', (x, y) => narrow(x << y)],
            ['>>', (x, y) => x >> y]
        ]) {
            const name = `binary_${probes.length}`
            probes.push({
                name,
                params: ['i32', 'i32'],
                body: `pub fn ${name}(x: ${type}, y: ${type}) -> ${type} { x ${op} y }`,
                op,
                signed,
                narrow,
                evaluate
            })
        }
    }
    const guest = library(t, probes)
    for (const { name, op, signed, narrow, evaluate } of probes) {
        const first = signed ? -128 : 0
        for (let x = first; x < first + 256; x++) {
            for (let y = first; y < first + 256; y++) {
                const quotient = op === '/' || op === '%'
                const shift = op === '<<' || op === '>>'
                const result = evaluate(x, y)
                let expected = 0
                if (quotient && y === 0) expected = 7
                else if (shift && (y < 0 || y >= 8)) expected = 8
                else if ((quotient && x === -128 && y === -1) || narrow(result) !== result) expected = 6
                let actual
                try {
                    actual = guest[name](x, y)
                } catch (error) {
                    if (expected !== 0 && error.code === expected) continue
                    throw Error(`${name}(${x}, ${y}) expected ${expected || result}`, { cause: error })
                }
                if (expected || actual !== result)
                    assert.fail(
                        `${name}(${x}, ${y}) returned ${actual}, expected ${expected ? 'abort ' + expected : result}`
                    )
            }
        }
    }
})
