import assert from 'node:assert/strict'
import { execFileSync as exec } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync as read, rmSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { nested } from './workers.mjs'
import { growthPaths } from './counter/growth.mjs'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const load = (name) => import(pathToFileURL(join(home, name)))
const { root, verifyTerm } = await load('proofs/project.mjs')
const { targetTerm } = await load('proofs/finite.mjs')
const { heapAssembly, heapTarget, proposal } = await load('proofs/heap.mjs')
const { routes, schedules } = await load('proofs/routes.mjs')
const { execute } = await load('host.mjs')
const { sha } = await load('driver.mjs')
const { list } = await load('proofs/deposit.mjs')
const { libraries } = await load('proofs/libraries.mjs')
const fare = read(join(home, 'examples/tickets/main.rt'), 'utf8')
const quiet = fare.replace('fn main() {', 'fn main() -> u8 {')
    .replace('println!("Fare {}", amount);\n            break;', 'return amount;')
const contract = JSON.parse(read(join(root, 'contracts.json')))['finite-mir']
const cli = join(home, 'bin/rattle-wasm')

function project(t, source = fare) {
    const dir = mkdtempSync(join(tmpdir(), 'ticket office '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bundle = join(dir, '.rattle-wasm')
    const call = (...args) => JSON.parse(exec(cli, args, { cwd: dir, stdio: 'pipe' }))
    const main = join(dir, 'main.rt')
    const receipt = join(bundle, 'certificate.json')
    write(main, source)
    const report = call('build')
    assert.equal(report.proof, 'unchecked')
    return { dir, call, main, bundle, receipt, report, wasm: read(join(bundle, 'program.wasm')) }
}

function start(bytes) {
    const fail = () => {
        throw Error('Unexpected import')
    }
    const module = new WebAssembly.Module(bytes)
    const runtime = { abort: fail, trap: fail, remainder: fail }
    return new WebAssembly.Instance(module, { rattle: runtime }).exports._start()
}

test('Resume a quote and charge seven rides at six each', (t) => {
    const { dir, call, bundle, receipt, report, wasm } = project(t)
    const program = exec(cli, ['run'], { cwd: dir, stdio: 'pipe' })
    assert.deepEqual(program, Buffer.from('Fare 42\n'))
    assert.throws(() => call('prove'), /Expected a u8 literal/)
    const result = call('prove', '--from-mir')
    assert.deepEqual(result, {
        scope: 'finite-mir',
        code: 0,
        stdout: sha(program),
        outputBytes: program.length,
        module: report.module,
        proof: 'unchecked',
        assumptions: contract.assumptions
    })
    const saved = JSON.parse(read(receipt))
    assert.equal(saved.receipt.files['main.rt'], sha(fare))
    assert.equal(saved.receipt.files['program.rtm'], sha(read(join(bundle, 'program.rtm'))))
    assert.equal(saved.receipt.files['program.wasm'], sha(wasm))
    assert.deepEqual(Object.keys(saved.modules).sort(), ['Kit.antt', 'Lib.antt', 'Proof.antt'])
    const review = join(dir, 'ticket proof')
    assert.deepEqual(call('verify', '--from-mir', '--emit-antt', review), result)
    for (const [file, hash] of Object.entries(saved.modules))
        assert.equal(sha(read(join(review, 'src', file))), hash)
    assert.throws(() => call('verify'), /Expected a u8 literal/)
    const rejected = join(dir, 'rejected')
    for (const change of [
        (c) => (c.scope = 'u8-entry'),
        (c) => (c.code = 42),
        (c) => (c.stdout = sha('Fare 35\n')),
        (c) => (c.outputBytes = 7),
        (c) => c.contract.assumptions.pop(),
        (c) => (c.receipt.files['main.rt'] = sha(fare + '\n')),
        (c) => delete c.modules['Proof.antt'],
        (c) => (c.modules['Lib.antt'] = sha('changed claim'))
    ]) {
        const bad = structuredClone(saved)
        change(bad)
        write(receipt, JSON.stringify(bad, null, 2) + '\n')
        assert.throws(() => call('verify', '--from-mir', '--emit-antt', rejected), /Certificate differs/)
        assert.ok(!existsSync(rejected))
    }
})

test('Keep the order number when the heap cannot hold the fares', async (t) => {
    const source = read(join(home, 'examples/order/main.rt'), 'utf8')
    const { call, dir, receipt, report, wasm } = project(t, source)
    const printed = exec(cli, ['run'], { cwd: dir, stdio: 'pipe' })
    assert.deepEqual(printed, Buffer.from('Order 17\nTotal 42\n'))
    const { growth, code, stdout } = await execute(wasm, { ...report.limits, observe: true })
    assert.deepEqual(stdout, printed)
    assert.equal(code, 0)
    assert.deepEqual(growth.writes.map(([, n, size]) => [n, size]), [[9, growth.initial], [9, growth.final]])
    const paths = growthPaths(dir, wasm, printed, {
        pointer: null,
        lengths: [9, 9],
        before: [Buffer.from('Order 17\n')]
    })
    assert.deepEqual(paths, schedules())
    const result = call('prove', '--from-mir')
    assert.deepEqual(result, {
        scope: 'finite-mir',
        code: 0,
        stdout: sha(printed),
        outputBytes: printed.length,
        paths: 77,
        traces: 69,
        module: report.module,
        proof: 'unchecked',
        assumptions: contract.assumptions
    })
    const saved = JSON.parse(read(receipt))
    assert.equal(Object.keys(saved.modules).length, 73)
    const review = join(dir, 'rejected')
    for (const change of [
        (c) => (c.paths = 76),
        (c) => delete c.traces,
        (c) => delete c.modules['Route68.antt'],
        (c) => (c.modules['Assembly.antt'] = sha('missing refusal'))
    ]) {
        const bad = structuredClone(saved)
        change(bad)
        write(receipt, JSON.stringify(bad, null, 2) + '\n')
        assert.throws(() => call('verify', '--from-mir', '--emit-antt', review), /Certificate differs/)
        assert.ok(!existsSync(review))
    }
    // Same stdout and exit code, but the order number comes too late.
    const shifted = structuredClone(growth)
    shifted.writes[0][2] = growth.final
    const term = heapTarget(wasm, code, proposal(printed, shifted))
    assert.throws(() => verifyTerm(term, undefined, { stepLimit: 1_200_000_000 }), /TypeMismatch.*returns/)
})

test('Reject a missing write before an allocation refusal in the MIR trace', () => {
    const term = heapAssembly(routes(schedules()))
    const lost = term.replace('(events [] pre) ++ [ map_refused', '[] ++ [ map_refused')
    assert.notEqual(lost, term)
    assert.throws(() => verifyTerm(lost), /TypeMismatch.*assemble/)
})

test('Require the actual growth requests even if the final memory size matches', async () => {
    const input = `(module
        (import "rattle" "abort" (func (param i32)))
        (memory (export "memory") 131 4096)
        (func (export "_start") (result i32) i32.const 93 memory.grow drop i32.const 0))`
    const bytes = exec('wat2wasm', ['-', '--output=-'], { input })
    const limits = { timeoutMs: 10000, outputBytes: 64 }
    const ordinary = await execute(bytes, limits)
    assert.equal(ordinary.growth, undefined)
    const { growth, stdout, code } = await execute(bytes, { ...limits, observe: true })
    assert.deepEqual(ordinary, { stdout, code, reason: 'return' })
    assert.equal(growth.final, 224 * 65536)
    const guessed = proposal(stdout, growth)
    assert.throws(() => verifyTerm(heapTarget(bytes, code, guessed)), /TypeMismatch.*returns/)
    assert.throws(() => proposal(stdout, { ...growth, final: growth.final + 65536 }), /one heap/)
    assert.throws(() => proposal(stdout, { ...growth, writes: [[0, 0, growth.initial + 65536]] }), /between/)
    assert.throws(() => proposal(Buffer.from('x'), growth), /Incomplete/)
    assert.throws(() => proposal(stdout, { ...growth, overflow: true }), /at most 64/)
})

test('Count empty writes even when they leave stdout unchanged', async () => {
    const limits = { timeoutMs: 10000, outputBytes: 64, observe: true }
    for (const [fd, count, accepted] of [[1, 64, true], [1, 65, false], [2, 1, false]]) {
        const write = `i64.const ${fd} i64.const 0 i64.const 0 call $write drop\n`
        const input = `(module
            (import "sys" "write" (func $write (param i64 i64 i64) (result i64)))
            (memory (export "memory") 131 4096)
            (func (export "_start") (result i32)
                ${write.repeat(count)}
                i32.const 93 memory.grow drop i32.const 0))`
        const bytes = exec('wat2wasm', ['-', '--output=-'], { input })
        const { growth, stdout, reason } = await execute(bytes, limits)
        assert.equal(reason, 'return')
        assert.equal(stdout.length, 0)
        assert.equal(growth.writes.length, fd === 1 ? 64 : 0)
        assert.equal(growth.overflow, !accepted)
        if (accepted) assert.equal(proposal(stdout, growth).post, '[]')
        else assert.throws(() => proposal(stdout, growth), /at most 64/)
    }
})

test('Find sys.write by its name and type in both import orders', () => {
    const report = '(import "sys" "report" (func (param i64 i64) (result i64)))'
    const write = '(import "sys" "write" (func $write (param i64 i64 i64) (result i64)))'
    const text = Buffer.from('AB')
    function module(first, second, fd = 1) {
        const input = `(module
            (import "rattle" "abort" (func (param i32)))
            (import "rattle" "trap" (func (param i32 i32)))
            (import "rattle" "remainder" (func (param f64 f64) (result f64)))
            ${first}
            ${second}
            (memory (export "memory") 130 4096)
            (data (i32.const 4095) "AB")
            (func (export "_start") (result i32)
                i64.const ${fd} i64.const 4095 i64.const 1 call $write drop
                i64.const ${fd} i64.const 4096 i64.const 1 call $write drop
                i32.const 0))`
        return exec('wat2wasm', ['-', '--output=-'], { input })
    }
    for (const bytes of [module(report, write), module(write, report)]) {
        const chunks = []
        const fail = () => {
            throw Error('Unexpected import')
        }
        const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
            rattle: { abort: fail, trap: fail, remainder: fail },
            sys: {
                report: fail,
                write(fd, ptr, size) {
                    assert.equal(fd, 1n)
                    chunks.push(Buffer.from(exports.memory.buffer.slice(Number(ptr), Number(ptr + size))))
                    return size
                }
            }
        })
        assert.equal(exports._start(), 0)
        assert.deepEqual(chunks, [Buffer.from('A'), Buffer.from('B')])
        verifyTerm(targetTerm(bytes, 0, text))
    }
    for (const bytes of [
        module(write.replace('"write"', '"other"'), report),
        module(report.replace('i64 i64)', 'i32 i64)'), write),
        module(report, write, 2)
    ]) assert.throws(() => verifyTerm(targetTerm(bytes, 0, text)), /TypeMismatch.*returns/)
    assert.throws(() => verifyTerm(targetTerm(module(report, write), 0, Buffer.from('BA'))), /TypeMismatch.*returns/)
})

test('Keep the silent return bound to the exact source even if the price stays the same', (t) => {
    const { call, main, receipt } = project(t, quiet)
    const result = call('prove', '--from-mir')
    assert.equal(result.scope, 'finite-mir')
    assert.equal(result.code, 42)
    assert.equal(result.proof, 'unchecked')
    assert.equal(result.stdout, undefined)
    const proof = read(receipt)
    write(main, quiet + '\n')
    assert.throws(() => call('verify', '--from-mir'), /Changed (build.json|program.rtm|program.wasm)/)
    assert.deepEqual(read(receipt), proof)
})

test('Reject a missing slot, a null pointer and a callee with the wrong type', (t) => {
    const { wasm } = project(t, quiet)
    const wat = exec('wasm2wat', ['--no-debug-names', '-'], { input: wasm, encoding: 'utf8' })
    const entry = wat.match(/\(export "_start" \(func (\d+)\)\)/)[1]
    assert.match(wat, /call_indirect \(type \d+\)/)
    assert.match(wat, /f64\.promote_f32/)
    assert.match(wat, /f64\.mul/)
    function assemble(text) {
        return exec('wat2wasm', ['-', '--output=-'], { input: text })
    }
    const copy = assemble(wat)
    assert.equal(start(copy), 42)
    verifyTerm(targetTerm(copy, 42))
    for (const text of [
        wat.replace('call_indirect', 'drop i32.const 2 call_indirect'),
        wat.replace('call_indirect', 'drop i32.const 0 call_indirect'),
        wat.replace(/(\(elem [^\n]* func )\d+\)/, (_, prefix) => prefix + entry + ')')
    ]) {
        assert.notEqual(text, wat)
        const changed = assemble(text)
        assert.ok(WebAssembly.validate(changed))
        assert.throws(() => start(changed), WebAssembly.RuntimeError)
        assert.throws(() => verifyTerm(targetTerm(changed, 42)), /TypeMismatch.*returns/)
    }
})

test('Reject the old fare on both machines when the quote changes', (t) => {
    const { wasm, bundle } = project(t, quiet.replace('Ready(1.5)', 'Ready(1.25)'))
    assert.equal(start(wasm), 35)
    verifyTerm(targetTerm(wasm, 35))
    assert.throws(() => verifyTerm(targetTerm(wasm, 42)), /TypeMismatch.*returns/)
    const mir = read(join(bundle, 'program.rtm'))
    const term = `from RattleWasmOutput.FiniteEntry use Source
from RattleWasmOutput.MirBoot use Ready
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.CounterLinks use Library
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev app : Bytes
app = ${list(mir)}

abbrev inputs : List Library
inputs = ${libraries()}

pub loaded : Ready app inputs
loaded = λ _. (refl, refl)

pub new-fare : Source 35 app inputs
new-fare = (loaded, refl)

pub old-fare : Source 42 app inputs
old-fare = (loaded, refl)
`
    assert.throws(() => verifyTerm(term, undefined, { stepLimit: 1_200_000_000 }), (error) => {
        assert.match(error.message, /TypeMismatch.*old-fare/)
        assert.doesNotMatch(error.message, /TypeMismatch.*new-fare|ResourceLimit/)
        return true
    })
})

test('Keep the MIR boundary explicit and leave no evidence after a failed check', (t) => {
    const { call, dir, main, receipt } = project(t, 'fn quotient(x: u8, y: u8) -> u8 { x / y } fn main() -> u8 { quotient(42, 0) }')
    for (const args of [
        ['prove', '--from-mir', '--from-mir'],
        ['prove', '--from-mir', '--emit-antt', 'out'],
        ['verify', '--from-mir', '--emit-antt'],
        ['verify', '--emit-antt', 'out', '--from-mir']
    ]) assert.throws(() => call(...args), /Usage/)
    assert.ok(!existsSync(join(dir, 'out')))
    write(receipt, '{}')
    assert.throws(() => call('prove', '--from-mir'), /worker stopped with division-by-zero/)
    assert.ok(!existsSync(receipt))

    write(main, nested('42'))
    call('build', '--threads')
    assert.throws(() => call('prove', '--from-mir'), /default Node.js build/)
    assert.ok(!existsSync(receipt))
})

test('Check signed loads, shifts, division and float bits in the engine and AnTT', () => {
    const probes = [
        ['i32.const -7 i32.const 2 i32.div_s', 'i32', -3],
        ['i32.const -7 i32.const 2 i32.rem_s', 'i32', -1],
        ['i64.const -9223372036854775808 i64.const -1 i64.rem_s', 'i64', 0],
        ['i64.const -1 i64.const 1 i64.le_s', 'i32', 1],
        ['i32.const 1 i32.const -1 i32.ge_s', 'i32', 1],
        ['i64.const -1 i64.const 66 i64.shr_s', 'i64', -1],
        ['i32.const -3 i32.const 1 i32.shr_s', 'i32', -2],
        ['i32.const -2147483648 i32.const 33 i32.rotl', 'i32', 1],
        ['i64.const 1 i64.const 65 i64.rotr', 'i64', '-9223372036854775808'],
        ['i64.const 7 i64.const 0 i64.rotr', 'i64', 7],
        ['i32.const 0 i32.clz', 'i32', 32],
        ['i64.const 0 i64.ctz', 'i64', 64],
        ['i64.const -1 i64.popcnt', 'i64', 64],
        ['i32.const 255 i32.extend8_s', 'i32', -1],
        ['i64.const 32768 i64.extend16_s', 'i64', -32768],
        ['i64.const 4294967295 i64.extend32_s', 'i64', -1],
        ['i32.const -42 i64.extend_i32_s', 'i64', -42],
        ['i32.const 4095 i32.load8_s', 'i32', -1],
        ['i32.const 4095 i64.load8_u', 'i64', 255],
        ['i32.const 4095 i64.load16_s', 'i64', -1],
        ['i32.const 4095 i64.load16_u', 'i64', 65535],
        ['i32.const 4095 i64.load32_s', 'i64', -1],
        ['i32.const 4095 i64.load32_u', 'i64', 4294967295],
        ['i32.const 9 f64.load i64.reinterpret_f64', 'i64', '-9223372036854775808'],
        ['i32.const 34 f32.load i32.reinterpret_f32', 'i32', '0x7fa54321'],
        ['f64.const 2.5 f64.nearest i32.trunc_f64_s', 'i32', 2],
        ['f64.const inf i32.trunc_sat_f64_u', 'i32', -1],
        ['f32.const -0 f32.const 0 f32.min i32.reinterpret_f32', 'i32', -2147483648],
        ['f32.const 1.5 f64.promote_f32 f64.const 4 f64.mul i32.trunc_f64_u', 'i32', 6]
    ]
    const assertions = probes.map(([expression, type, expected]) =>
        `${expression} ${type}.const ${expected} ${type}.ne if unreachable end`
    )
    function module(tail) {
        const input = `(module
            (import "rattle" "abort" (func (param i32)))
            (memory 130 4096)
            (func (export "_start") (result i32)
                i32.const 4095 i64.const -1 i64.store32
                i32.const 9 f64.const -0 f64.store
                i32.const 34 f32.const nan:0x254321 f32.store
                ${assertions.join('\n')}
                ${tail}))`
        return exec('wat2wasm', ['-', '--output=-'], { input })
    }
    const valid = module('nop i32.const 7 drop i32.const 1 if (result i32) i32.const 42 else i32.const 0 end')
    assert.equal(start(valid), 42)
    verifyTerm(targetTerm(valid, 42))
    for (const tail of [
        'i32.const -2147483648 i32.const -1 i32.div_s drop i32.const 42',
        'f64.const inf i32.trunc_f64_u drop i32.const 42'
    ]) {
        const bad = module(tail)
        assert.throws(() => start(bad), WebAssembly.RuntimeError)
        assert.throws(() => verifyTerm(targetTerm(bad, 42)), /TypeMismatch.*returns/)
    }
})
