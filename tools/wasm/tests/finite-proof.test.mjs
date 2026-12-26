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
const { split } = await load('proofs/image.mjs')
const { heapAssembly, heapTarget, proposal } = await load('proofs/heap.mjs')
const { routes, schedules, scenario } = await load('proofs/routes.mjs')
const { execute } = await load('host.mjs')
const { sha } = await load('driver.mjs')
const { list } = await load('proofs/deposit.mjs')
const { libraries, installedLibraries } = await load('proofs/libraries.mjs')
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
        reason: 'return',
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
        (c) => (c.reason = 'user-abort'),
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

test('Distinguish a return of 1 from an abort after the same write', async (t) => {
    const returned = project(t, 'fn main() -> u8 { println!("Order 17"); 1 }')
    const aborted = project(t, 'fn main() { println!("Order 17"); panic!("insufficient funds"); }')
    const bytes = Buffer.from('Order 17\n')
    for (const [guest, reason, wrong] of [
        [returned, 'return', 'user-abort'],
        [aborted, 'user-abort', 'return']
    ]) {
        const run = await execute(guest.wasm, guest.report.limits)
        assert.deepEqual(run, { code: 1, reason, stdout: bytes })
        const result = guest.call('prove', '--from-mir')
        assert.deepEqual(result, {
            scope: 'finite-mir',
            code: 1,
            reason,
            stdout: sha(bytes),
            outputBytes: bytes.length,
            module: guest.report.module,
            proof: 'unchecked',
            assumptions: contract.assumptions
        })
        assert.throws(() => verifyTerm(targetTerm(guest.wasm, 1, bytes, wrong)), /TypeMismatch.*returns/)
        const saved = JSON.parse(read(guest.receipt))
        const dir = join(guest.dir, 'changed')
        write(guest.receipt, JSON.stringify({ ...saved, reason: wrong }, null, 2) + '\n')
        assert.throws(() => guest.call('verify', '--from-mir', '--emit-antt', dir), /Certificate differs/)
        assert.ok(!existsSync(dir))
    }
    assert.throws(() => verifyTerm(targetTerm(aborted.wasm, 0, bytes, 'user-abort')), /TypeMismatch.*returns/)
    const mir = read(join(aborted.bundle, 'program.rtm'))
    const swapped = `pub mod Proof
from Application.Proof use image
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterLinks use Library
from RattleWasmOutput.MirBoot use Ready
from RattleWasmOutput.FiniteImage use Accept
from RattleWasmOutput.FiniteEntry use budget
from RattleWasmOutput.FiniteReplay use leaf
from RattleWasmOutput.MirDecoder use Bytes
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev app : Bytes
app = ${list(mir)}

abbrev inputs : List Library
inputs = ${libraries()}

pub start : Ready app inputs
start = λ _. (refl, refl)

abbrev cancelled : Image
cancelled = ${split(aborted.wasm).image}

pub correct : Accept app inputs budget (leaf []) cancelled
correct = (refl, refl, (start, refl))

pub false-return : Accept app inputs budget (leaf []) image
false-return = (refl, refl, (start, refl))
`
    assert.throws(
        () => verifyTerm(targetTerm(returned.wasm, 1, bytes), swapped, { stepLimit: 1_200_000_000 }),
        (error) => {
            assert.match(error.message, /TypeMismatch.*false-return/)
            assert.doesNotMatch(error.message, /TypeMismatch.*(start|correct|returns)|ResourceLimit/)
            return true
        }
    )
})

test('Check an abort before the first write and replay the proof', (t) => {
    const { call, dir, receipt, wasm } = project(t, 'fn main() { panic!("closed"); }')
    const result = call('prove', '--from-mir')
    assert.equal(result.reason, 'user-abort')
    assert.equal(result.code, 1)
    assert.equal(result.stdout, undefined)
    const review = join(dir, 'review')
    assert.deepEqual(call('verify', '--from-mir', '--emit-antt', review), result)
    const source = read(join(review, 'src', 'Lib.antt'))
    assert.equal(sha(source), JSON.parse(read(receipt)).modules['Lib.antt'])
    assert.match(source.toString(), /Receipt panicked 1 \[\]/)
    assert.throws(() => verifyTerm(targetTerm(wasm, 1)), /TypeMismatch.*returns/)
})

test('Read only complete writes across a timeout and a memory retry', () => {
    const term = read(new URL('./worker-output.antt', import.meta.url), 'utf8')
    verifyTerm(term)
    const partial = term.replace('pub racing : Read chunks 1 [ 65, 66 ]', 'pub racing : Read chunks 1 [ 65, 66, 67 ]')
    assert.notEqual(partial, term)
    assert.throws(() => verifyTerm(partial), /TypeMismatch.*racing/)
})

test('Stop before the first write that does not fit the output budget', async (t) => {
    const order = project(t, read(join(home, 'examples/order/main.rt'), 'utf8'))
    const cancelled = project(t, 'fn main() { println!("Order 17"); panic!("insufficient funds"); }')
    const first = 'Order 17\n'
    for (const [guest, outputBytes, reason, expected] of [
        [order, 0, 'output-limit', ''],
        [order, 8, 'output-limit', ''],
        [order, 9, 'output-limit', first],
        [order, 17, 'output-limit', first],
        [order, 18, 'return', first + 'Total 42\n'],
        [cancelled, 8, 'output-limit', ''],
        [cancelled, 9, 'user-abort', first]
    ]) {
        const run = await execute(guest.wasm, { ...guest.report.limits, outputBytes })
        assert.deepEqual(run, { code: reason === 'return' ? 0 : 1, reason, stdout: Buffer.from(expected) })
    }
})

test('Charge both streams and publish each complete stdout buffer once', async () => {
    const write = (fd, offset, n) =>
        `i64.const ${fd} i64.const ${offset} i64.const ${n} call $write drop`
    const guest = (last) => exec('wat2wasm', ['-', '--output=-'], {
        input: `(module
            (import "sys" "write" (func $write (param i64 i64 i64) (result i64)))
            (memory (export "memory") 1)
            (data (i32.const 0) "AB!CD")
            (func (export "_start") (result i32)
                ${write(1, 0, 2)}
                ${write(2, 2, 1)}
                ${write(1, 3, 0)}
                ${write(1, 3, 2)}
                ${last} i32.const 0))`
    })
    const normal = guest('')
    const waiting = guest('loop br 0 end')
    const shared = globalThis.SharedArrayBuffer
    try {
        for (const buffer of [shared, undefined]) {
            globalThis.SharedArrayBuffer = buffer
            for (const [wasm, outputBytes, reason, expected] of [
                [normal, 2, 'output-limit', 'AB'],
                [normal, 4, 'output-limit', 'AB'],
                [normal, 5, 'return', 'ABCD'],
                [waiting, 5, 'timeout', 'ABCD']
            ]) {
                const run = await execute(wasm, { timeoutMs: 3000, outputBytes })
                assert.deepEqual(run, { reason, code: reason === 'return' ? 0 : 1, stdout: Buffer.from(expected) })
            }
        }
    } finally {
        globalThis.SharedArrayBuffer = shared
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
    assert.deepEqual(growth.writes.map(({ bytes, size }) => [bytes.length, size]), [[9, growth.initial], [9, growth.final]])
    const paths = growthPaths(dir, wasm, printed, {
        pointer: null,
        lengths: [9, 9],
        before: [Buffer.from('Order 17\n')]
    })
    assert.deepEqual(paths, schedules())
    const result = call('prove', '--from-mir')
    assert.deepEqual(result, {
        scope: 'finite-mir',
        reason: 'return',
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
    shifted.writes[0].size = growth.final
    const term = heapTarget(wasm, code, proposal(printed, shifted))
    assert.throws(() => verifyTerm(term, undefined, { stepLimit: 1_200_000_000 }), /TypeMismatch.*returns/)
})

test('Keep the diagnostic separate from stdout when an order is declined', async (t) => {
    const source = read(join(home, 'examples/order/main.rt'), 'utf8').replace('balance = 50u32', 'balance = 35u32')
    const { call, dir, receipt, report, wasm } = project(t, source)
    const printed = Buffer.from('Order 17\nShort 7\n')
    const run = await execute(wasm, { ...report.limits, observe: true })
    assert.equal(run.code, 1)
    assert.equal(run.reason, 'user-abort')
    assert.deepEqual(run.stdout, printed)
    const { growth } = run
    assert.deepEqual(growth.writes.map(({ fd, size }) => [fd, size]), [
        [1, growth.initial], [1, growth.final], [2, growth.final]
    ])
    const diagnostic = Buffer.from(growth.writes[2].bytes)
    assert.match(diagnostic.toString(), /^panicked at main\.rt:\d+:\d+:\ninsufficient funds\n$/)
    const diagnosticPointers = new Set()
    const records = []
    assert.deepEqual(growthPaths(dir, wasm, printed, {
        pointer: null,
        lengths: [9, 8],
        before: [Buffer.from('Order 17\n')],
        diagnostic,
        diagnosticPointers,
        records
    }), schedules())
    assert.ok(diagnosticPointers.has(BigInt(growth.writes[2].ptr)))
    assert.ok(diagnosticPointers.size > 1)
    const need = printed.length + diagnostic.length
    const calls = declinedCalls(proposal(printed, growth), need, records)
    verifyTerm(calls)
    const fewer = calls.replace('growth 32 4194288 true', 'growth 31 4194288 true')
    assert.notEqual(fewer, calls)
    assert.throws(() => verifyTerm(fewer), /TypeMismatch.*path/)
    for (const [outputBytes, reason] of [[printed.length, 'output-limit'], [need - 1, 'output-limit'], [need, 'user-abort']])
        assert.deepEqual(await execute(wasm, { ...report.limits, outputBytes }), { code: 1, reason, stdout: printed })
    const changed = structuredClone(growth)
    changed.writes[2].bytes[0] ^= 1
    const altered = heapTarget(wasm, 1, proposal(printed, changed), run.reason)
    assert.throws(() => verifyTerm(altered, undefined, { stepLimit: 1_200_000_000 }), /TypeMismatch.*returns/)
    assert.deepEqual(call('prove', '--from-mir'), {
        scope: 'finite-mir',
        code: 1,
        reason: 'user-abort',
        stdout: sha(printed),
        outputBytes: printed.length,
        paths: 77,
        traces: 69,
        module: report.module,
        proof: 'unchecked',
        assumptions: contract.assumptions
    })
    const saved = JSON.parse(read(receipt))
    write(receipt, JSON.stringify({ ...saved, reason: 'return' }, null, 2) + '\n')
    assert.throws(() => call('verify', '--from-mir'), /Certificate differs/)
})

test('Reject a missing write before an allocation refusal in the MIR trace', () => {
    const term = heapAssembly(routes(schedules()))
    const lost = term.replace('(events [] pre) ++ [ map_refused', '[] ++ [ map_refused')
    assert.notEqual(lost, term)
    assert.throws(() => verifyTerm(lost), /TypeMismatch.*assemble/)
})

// Four initial refusals stop before the report. Change that one exit
// without changing the trace observed by a worker that obtains memory
function allocationModule(overflow, system = 'sys') {
    const stop = (code) => 'i32.const ' + code + ' call $abort unreachable'
    const done = 'i64.const 4096 i64.const 1 call $report drop i32.const 0 return'
    const ask = (pages, size, grant, refuse) => `block
        i64.const ${size} local.set 0
        i32.const ${pages} memory.grow i32.const -1 i32.eq br_if 0
        ${grant}
    end ${refuse}`
    const round = (n, last, retry) => ask(63, n, done, ask(63, 2097136,
        ask(32, n, done, ask(32, n + 2097152, done, last)),
        ask(63, n, done, ask(95, n + 2097152, done, retry))))
    const short = (n) => round(n, done, round(n, stop(2), stop(2)))
    const long = round(2097136, done, round(2097136, done, short(2097152)))
    const first = (grant, refuse) => ask(30, 2104, grant, refuse)
    const run = first(long, first(long, first(short(2097136), first(short(2097136), stop(overflow)))))
    const input = `(module
        (import "rattle" "abort" (func $abort (param i32)))
        (import "rattle" "trap" (func (param i32 i32)))
        (import "rattle" "remainder" (func (param f64 f64) (result f64)))
        (import "${system}" "report" (func $report (param i64 i64) (result i64)))
        (memory (export "memory") 131 4096)
        (data (i32.const 0) "${'x'.repeat(4096)}!")
        (func (export "_start") (result i32) (local i64) ${run}))`
    return exec('wat2wasm', ['-', '--output=-'], { input })
}

test('Check the last refusal even when the worker obtains memory', async () => {
    const limits = { timeoutMs: 10000, outputBytes: 64, observe: true }
    const original = allocationModule(2)
    const changed = allocationModule(1)
    const run = await execute(original, limits)
    assert.equal(run.reason, 'return')
    assert.deepEqual(await execute(changed, limits), run)
    const writes = proposal(run.stdout, run.growth)
    const term = heapTarget(original, run.code, writes)
    assert.match(term, /both 0 observed claimed/)
    verifyTerm(term)
    assert.throws(() => verifyTerm(heapTarget(changed, run.code, writes)), /TypeMismatch.*returns\d+/)

    // The guest follows the same paths. Only the import module has changed
    const renamed = allocationModule(2, 'log')
    assert.ok(WebAssembly.validate(renamed))
    assert.throws(() => verifyTerm(heapTarget(renamed, run.code, writes)), /TypeMismatch.*`returns`/)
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
    assert.throws(() => proposal(stdout, { ...growth, writes: [{ size: growth.initial + 65536 }] }), /between/)
    assert.throws(() => proposal(Buffer.from('x'), growth), /Incomplete/)
    assert.throws(() => proposal(stdout, { ...growth, overflow: true }), /at most 64/)
    const row = { size: growth.initial, ptr: 0, bytes: Buffer.from('x'), call: 'write', fd: 1 }
    const propose = (write) => proposal(stdout, { ...growth, writes: [write] })
    assert.throws(() => propose(row), /Unexpected stdout bytes/)
    assert.throws(() => propose({ ...row, fd: 0 }), /stdout or stderr/)
    assert.throws(() => propose({ ...row, call: 'report' }), /sys.report/)
    assert.throws(() => propose({ ...row, call: 'unknown', fd: 2 }), /sys.report/)
    assert.match(propose({ ...row, call: 'report', fd: 2 }).pre, /diagnostic/)
    assert.match(propose({ ...row, fd: 2 }).pre, /by-fd 2/)
    assert.throws(() => propose({ ...row, fd: 2, bytes: Buffer.alloc(4097) }), /4096/)
    assert.throws(() => propose({ ...row, fd: 2, ptr: growth.initial }), /complete write/)
    assert.throws(() => proposal(stdout, { ...growth, writes: Array(65).fill(row) }), /at most 64/)
})

test('Count empty writes even when they leave stdout unchanged', async () => {
    const limits = { timeoutMs: 10000, outputBytes: 64, observe: true }
    for (const [fd, count, accepted] of [[1, 64, true], [1, 65, false], [2, 1, true], [2, 65, false]]) {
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
        assert.equal(growth.writes.length, Math.min(64, count))
        assert.ok(growth.writes.every((row) => row.fd === fd && row.bytes.length === 0))
        assert.equal(growth.overflow, !accepted)
        if (accepted) assert.equal(proposal(stdout, growth).post, '[]')
        else assert.throws(() => proposal(stdout, growth), /at most 64/)
    }
})

test('Read the last fare in a table larger than a memory block', async (t) => {
    const prices = '1'.repeat(8192) + '*'
    const source = `#![dialect(Rust)]
fn fare(prices: &[u8], zone: usize) -> u8 { prices[zone] }
fn main() -> u8 { fare(b"${prices}", 8192) }
`
    const { call, report, wasm } = project(t, source)
    const run = await execute(wasm, report.limits)
    assert.equal(run.reason, 'return')
    assert.equal(run.code, 42)
    assert.equal(run.stdout.length, 0)
    const result = call('prove', '--from-mir')
    assert.equal(result.module, report.module)
    assert.equal(result.reason, run.reason)
    assert.equal(result.code, run.code)
    assert.equal(result.proof, 'unchecked')
})

test('Load a long data segment before applying the next one', () => {
    const prefix = 'A' + 'x'.repeat(4094) + 'BC' + 'y'.repeat(4095)
    const address = 65536 - prefix.length - 1
    function module(last, offset = address) {
        const input = `(module
            (import "rattle" "abort" (func (param i32)))
            (memory 1 4096)
            (data (i32.const 57342) "P!")
            (data (i32.const ${offset}) "${prefix}${last}")
            (data (i32.const 61439) "DE")
            (data (i32.const 65536) "")
            (func (export "_start") (result i32)
                i32.const 57342 i32.load16_u i32.const 0x4150 i32.ne if unreachable end
                i32.const 61438 i32.load i32.const 0x79454442 i32.ne if unreachable end
                i32.const 65535 i32.load8_u))`
        return exec('wat2wasm', ['-', '--output=-'], { input })
    }
    // The first two loads read PA and BDEy across the overlapping segments
    const exact = module('Z')
    assert.equal(start(exact), 90)
    verifyTerm(targetTerm(exact, 90))
    const changed = module('X')
    assert.equal(start(changed), 88)
    assert.throws(() => verifyTerm(targetTerm(changed, 90)), /TypeMismatch.*returns/)
    const over = module('Z', address + 1)
    assert.throws(() => start(over), WebAssembly.RuntimeError)
    assert.throws(() => verifyTerm(targetTerm(over, 90)), /ExpectedRecord.*returns/)
})

test('Match a missing column to the two operands of the MIR report', async (t) => {
    const source = `#![dialect(Rust)]

fn column(fields: &[u8], i: usize) -> u8 {
    fields[i]
}

fn main() -> u8 {
    column(b"AB", 2)
}
`
    const { call, report, wasm } = project(t, source)
    const fail = () => assert.fail('Unexpected import')
    const messages = []
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(wasm), {
        rattle: {
            abort(kind) {
                throw Error('abort ' + kind)
            },
            trap: fail,
            remainder: fail
        },
        sys: {
            write: fail,
            report(ptr, n) {
                messages.push(Buffer.from(exports.memory.buffer, Number(ptr), Number(n)).toString())
                return n
            }
        }
    })
    assert.throws(() => exports._start(), /abort 0/)
    assert.deepEqual(messages, ['panicked at main.rt:4:5:\nindex out of bounds\n'])
    const run = await execute(wasm, report.limits)
    assert.deepEqual(run, { code: 1, reason: 'user-abort', stdout: Buffer.alloc(0) })
    const result = call('prove', '--from-mir')
    assert.deepEqual(result, {
        scope: 'finite-mir',
        code: 1,
        reason: 'user-abort',
        module: report.module,
        proof: 'unchecked',
        assumptions: contract.assumptions
    })
})

test('Load a table of string references with the installed slice and string layouts', async (t) => {
    const source = `#![dialect(Rust)]

static NAMES: [&str; 2] = ["Milk", "Tea"];

fn main() -> u8 {
    NAMES[1].len() as u8
}
`
    const { call, report, wasm, bundle } = project(t, source)
    const run = await execute(wasm, report.limits)
    assert.deepEqual(run, { code: 3, reason: 'return', stdout: Buffer.alloc(0) })
    const mir = read(join(bundle, 'program.rtm'))
    verifyTerm(`from RattleDenotation.Program use Program, no_foreign_code
from RattleLanguage.Syntax use Static
from RattleMachine.Statics use Placement
from RattleMemory.Memory use Block, Memory
from RattleMemory.Result use Result, done, undefined, impossible
from RattleWasmOutput.MirApplication use application
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.MirLink use Image, link
from RattleWasmOutput.MirStartup use heap, memory
from std.List use List, [], ◌∷◌, ◌++◌
from std.Option use Option, some, none
from std.Path use refl, ◌≡◌

abbrev app : Bytes
app = ${list(mir)}

abbrev alone : Option Image → Result Memory
alone none = impossible
alone (some i) = memory i no_foreign_code

pub missing-layout : alone (link [ heap app, app ]) ≡ undefined
missing-layout = refl

mod _ (base p : Program) (pl : Placement p.declarations.target) (items : List Static) where
  pub keep : (b : Block) → application base p pl items (done [ b ]) ≡ done [] → ⊥
  keep _ bad = cc bad

  pub overlap : (m : Memory) → application base p pl items impossible ≡ done m → ⊥
  overlap _ bad = cc bad

  pub no-missing-layout : application base p pl [] undefined ≡ done [] → ⊥
  no-missing-layout bad = cc bad
`)
    const result = call('prove', '--from-mir')
    assert.deepEqual(result, {
        scope: 'finite-mir',
        code: 3,
        reason: 'return',
        module: report.module,
        proof: 'unchecked',
        assumptions: contract.assumptions
    })
})

test('Read sys.report as a two-argument write to stderr', async () => {
    const report = '(import "sys" "report" (func $report (param i64 i64) (result i64)))'
    const write = '(import "sys" "write" (func (param i64 i64 i64) (result i64)))'
    function module(imports, ptr = 4095, size = 2, keep = true) {
        const input = `(module
            (import "rattle" "abort" (func (param i32)))
            (import "rattle" "trap" (func (param i32 i32)))
            (import "rattle" "remainder" (func (param f64 f64) (result f64)))
            ${imports}
            (memory (export "memory") 1 4096)
            (data (i32.const 4095) "AB")
            (func (export "_start") (result i32)
                ${keep ? 'i32.const 40' : ''}
                i64.const ${ptr} i64.const ${size} call $report i32.wrap_i64
                ${keep ? 'i32.add' : ''}))`
        return exec('wat2wasm', ['-', '--output=-'], { input })
    }
    const limits = { timeoutMs: 10000, outputBytes: 2 }
    for (const imports of [report + write, write + report, report]) {
        const keep = imports !== report
        const bytes = module(imports, 4095, 2, keep)
        const run = await execute(bytes, limits)
        assert.equal(run.reason, 'return')
        assert.equal(run.code, keep ? 42 : 2)
        assert.equal(run.stdout.length, 0)
        const fail = () => assert.fail('Unexpected import')
        const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
            rattle: { abort: fail, trap: fail, remainder: fail },
            sys: {
                write: fail,
                report(ptr, n) {
                    assert.equal(ptr, 4095n)
                    assert.equal(n, 2n)
                    assert.equal(Buffer.from(exports.memory.buffer, Number(ptr), Number(n)).toString(), 'AB')
                    return n
                }
            }
        })
        assert.equal(exports._start(), run.code)
        verifyTerm(targetTerm(bytes, run.code))
        const short = await execute(bytes, { ...limits, outputBytes: 1 })
        assert.equal(short.reason, 'output-limit')
        assert.equal(short.stdout.length, 0)
    }
    const over = module(report, 65535)
    assert.equal((await execute(over, limits)).reason, 'host-error')
    for (const claim of [
        targetTerm(over, 42),
        targetTerm(module(report), 42, Buffer.from('AB')),
        targetTerm(module(report.replace('"report"', '"other"')), 42)
    ]) assert.throws(() => verifyTerm(claim), /TypeMismatch.*returns/)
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
    verifyTerm(targetTerm(module(report, write, 2), 0))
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
    assert.equal(result.reason, 'return')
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

test('Stop before printing the grocery receipt when the first four allocations fail', (t) => {
    const source = read(new URL('../../../rattle/tests/first_programs/grocery_receipt/src/main.rt', import.meta.url))
    const { bundle } = project(t, source)
    const mir = read(join(bundle, 'program.rtm'))
    const kit = installedLibraries(mir, 'finite-mir').proof + `
abbrev pub mir : Bytes
mir = application

abbrev pub files : List Library
files = inputs
`
    const refused = schedules().find(({ mappings }) => mappings.every((grant) => !grant))
    assert.deepEqual(refused.refusals, [2104, 2104, 2104, 2104])
    const check = `pub mod Kit
from RattleWasmOutput.CounterSource use Execution, policy
from RattleWasmOutput.CounterLinks use Library
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.MirPackage use Link
from std.Option use none-ne-some
${scenario([], refused, 0)}
pub too-early : {app : Bytes} {xs : List Library} → Link app xs →
    Execution app xs (policy []) 0 (aborted heap_overflow) trace0 → ⊥
too-early link claim = none-ne-some (aborted heap_overflow, trace0) (rw link.source at claim.1)
`
    const options = { kit, stepLimit: 1_200_000_000 }
    verifyTerm(check, undefined, options)
    const wrong = check.replace('map_refused 2104', 'map_refused 2105')
    assert.notEqual(wrong, check)
    assert.throws(() => verifyTerm(wrong, undefined, options), (error) => {
        assert.match(error.message, /TypeMismatch.*run0/)
        assert.doesNotMatch(error.message, /ResourceLimit/)
        return true
    })
})

test('Keep the lines printed before the heap runs out in six programs', (t) => {
    const bounds = 'index out of bounds'
    const overflow = 'attempt to subtract with overflow'
    const invalidTime = 'called `Result::unwrap()` on an `Err` value: "no colon in 14.30"'
    for (const [name, location, message, diagnosticCall, before] of [
        ['bowling_night', '50:37', bounds, 'report', []],
        ['dungeon_crawl', '36:23', overflow, 'report', []],
        ['grocery_receipt', '31:29', bounds, 'report', []],
        ['matrix_product', '47:17', bounds, 'report', []],
        ['meter_ring_buffer', '75:31', overflow, 'report', []],
        ['weekly_timesheet', '47:49', invalidTime, 'write', [Buffer.from('Week 1\n')]]
    ]) {
        const base = new URL(`../../../rattle/tests/first_programs/${name}/`, import.meta.url)
        const { dir, wasm } = project(t, read(new URL('src/main.rt', base)))
        const expected = read(new URL('expected.txt', base))
        const paths = growthPaths(dir, wasm, expected, {
            pointer: null,
            lengths: expected.toString().match(/[^\n]*\n/g).map((line) => Buffer.byteLength(line)),
            before,
            diagnosticCall,
            diagnostic: Buffer.from(`panicked at main.rt:${location}:\n${message}\n`)
        })
        assert.deepEqual(paths, schedules(), name)
    }
})

// The same two MIR refusals can come from different growth requests
// Compare each engine run with the calls predicted from one worker run
function declinedCalls({ pages, pre, post }, cap, paths) {
    assert.equal(paths.length, 77)
    const proofs = paths.map(({ answers, calls, allocated }, i) => {
        const picked = calls.map((item) => {
            if ('pages' in item) return `growth ${item.pages} ${item.size} ${item.granted}`
            const via = item.call === 'report' ? 'diagnostic' : `(by-fd ${item.fd})`
            return `sent ${via} ${item.bytes.length} ${list(item.bytes)}`
        })
        picked.push(allocated ? 'aborted 0' : 'aborted 2')
        return `pub path${i} : predict (λ k. get_or [ ${answers.join(', ')} ] k false) 0 ${cap} order ≡
    [ ${picked.join(', ')} ]
path${i} = refl
`
    })
    return `from RattleWasmOutput.CounterTrace use Dialogue, schedule-from, abort
from RattleWasmOutput.HeapCalls use predict, growth, sent, aborted
from RattleWasmOutput.OutputCall use by-fd, diagnostic
from RattleWasmOutput.WorkerWrites use emit
from native.List use get_or
from std.Bool use true, false
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev order : Dialogue
order = emit ${pre} (schedule-from ${pages} (emit ${post} (abort 0)))

${proofs.join('\n')}`
}

const balance = 'fn balance(paid: i32, cost: i32) -> i32 { paid - cost }'

test('Return 1 when 35 does not cover the fare of 42', async (t) => {
    const order = project(t, `${balance}
fn main() -> u8 {
    println!("Order 17");
    if balance(35, 42) < 0 { 1 } else { 0 }
}`)
    const bytes = Buffer.from('Order 17\n')
    const returned = await execute(order.wasm, order.report.limits)
    assert.deepEqual(returned, { code: 1, reason: 'return', stdout: bytes })
    const claim = order.call('prove', '--from-mir')
    assert.equal(claim.scope, 'finite-mir')
    assert.equal(claim.proof, 'unchecked')
    assert.equal(claim.reason, 'return')
    assert.equal(claim.code, 1)
    assert.equal(claim.stdout, sha(bytes))
})

test('Check both signed bounds and require the overflow guard', async (t) => {
    const claims = [
        'from RattleWasmOutput.CounterTrace use abort, finish, unknown',
        'from RattleWasmOutput.FiniteImage use actual',
        'from std.List use [], ◌∷◌, ◌++◌',
        'from std.Path use refl, ◌≡◌'
    ]
    function check(wasm, end) {
        const name = 'case' + claims.length
        claims.push(`\n${name} : actual 2048 ${split(wasm).image} ≡ ${end}\n${name} = refl`)
    }
    for (const [paid, cost, result] of [
        [20, 21, -1],
        [-2147483647, 1, -2147483648],
        [2147483646, -1, 2147483647],
        [-2147483648, 1, null],
        [2147483647, -1, null],
        [2147483647, -2147483648, null],
        [-2147483648, 2147483647, null]
    ]) {
        const source = `${balance}
fn main() -> u8 { if balance(${paid}, ${cost}) == ${result ?? 0} { 42 } else { 1 } }`
        const { wasm, report, call, receipt } = project(t, source)
        const run = await execute(wasm, report.limits)
        if (result === null) {
            assert.deepEqual(run, { code: 1, reason: 'overflow', stdout: Buffer.alloc(0) })
            check(wasm, 'abort 6')
            assert.throws(() => call('prove', '--from-mir'), /worker stopped with overflow/)
            assert.ok(!existsSync(receipt))
        } else {
            assert.deepEqual(run, { code: 42, reason: 'return', stdout: Buffer.alloc(0) })
            check(wasm, 'finish 42')
        }
    }

    // All these modules return 1. Only the first checks the same local
    // and calls rattle.abort(6) if the signed result would change
    const guard = `local.get $a local.get $a i32.wrap_i64 i64.extend_i32_s i64.ne
        if i32.const 6 call 0 unreachable end
        local.get $a i32.wrap_i64 local.set $word`
    const variants = [
        guard,
        guard.replace('local.get $a', 'local.get $b'),
        guard.replace('local.get $a i32.wrap_i64 local.set', 'local.get $b i32.wrap_i64 local.set'),
        guard.replace('const 6', 'const 5'),
        guard.replace('call 0', 'call 1'),
        guard.replace('unreachable', 'nop'),
        'local.get $a i32.wrap_i64 local.set $word'
    ]
    for (const [index, body] of variants.entries()) {
        const input = `(module
            (import "rattle" "abort" (func (param i32)))
            (memory 130 4096)
            (func (param i32))
            (func (export "_start") (result i32) (local $a i64) (local $b i64) (local $word i32)
                i64.const -1 local.set $a i64.const -1 local.set $b
                ${body}
                local.get $word i32.const -1 i32.eq))`
        const wasm = exec('wat2wasm', ['-', '--output=-'], { input })
        assert.equal(start(wasm), 1)
        check(wasm, index === 0 ? 'finish 1' : 'unknown')
    }
    verifyTerm(claims.join('\n') + '\n')
})
