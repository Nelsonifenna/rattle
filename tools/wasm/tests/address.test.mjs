import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
    mkdtempSync,
    rmSync,
    readFileSync as read,
    writeFileSync as write,
    mkdirSync,
    existsSync
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execute } from '../host.mjs'
import { build, run, sha } from '../driver.mjs'
import { inspectMemory } from '../proofs/certificate.mjs'
import { checkListing, inspect } from '../inspect.mjs'
import { addressEvidence, initialization, mutexEvidence } from '../proofs/address.mjs'
import { list } from '../proofs/deposit.mjs'
import { mutate } from './counter/check.mjs'
import { counterTerms } from '../proofs/counter.mjs'
import { growthPaths } from './counter/growth.mjs'
import { assembly, routes, schedules as proposedPaths } from '../proofs/routes.mjs'
import { verifyTerm } from '../proofs/entry.mjs'

function verifyCounter(source, mir, bytes, output, fd) {
    const { producer, consumer } = counterTerms(source, mir, bytes, output, fd)
    verifyTerm(producer, consumer, { stepLimit: 500_000_000 })
}

function project(t) {
    const dir = mkdtempSync(join(tmpdir(), 'address test '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

test('Reject a missing or misplaced WABT instruction before checking memory', (t) => {
    const dir = project(t)
    const wat = join(dir, 'listing.wat')
    const wasm = join(dir, 'listing.wasm')
    write(
        wat,
        `(module (memory 1 1 shared)
        (func (param i32)
          i32.const 40 drop
          i64.const -9223372036854775808 drop
          f32.const 1 drop f64.const 2 drop
          local.get 0 i32.load drop
          local.get 0 i32.atomic.load drop)
        (func (local i64) i32.const 0 i32.const 0 i32.const 1 memory.copy))`
    )
    execFileSync('wat2wasm', ['--enable-threads', wat, '-o', wasm])
    const bytes = read(wasm)
    new WebAssembly.Module(bytes)
    const listing = execFileSync('wasm-objdump', ['-d', wasm], { encoding: 'utf8' })
    const rows = checkListing(bytes, listing)
    assert.equal(rows.filter(({ opcode }) => opcode === 40).length, 1)
    const load = listing.split('\n').find((line) => line.includes('i32.load'))
    assert.ok(load)
    const immediate = bytes.indexOf(Buffer.from([65, 40, 26])) + 1
    assert.ok(immediate > 0)
    const moved = load.replace(/[0-9a-f]+:/, immediate.toString(16) + ':')
    for (const edit of ['', moved, load + '\n' + load])
        assert.throws(() => checkListing(bytes, listing.replace(load, edit)), /instruction offset mismatch/)
    assert.throws(
        () => checkListing(bytes, listing.replace(load, load.replace(': 28', ': 29'))),
        /opcode mismatch/
    )
    assert.throws(() => checkListing(bytes, listing + '\n' + load), /after the code section/)
})

test('Derive Counter writes from the module and reject both edited output claims', async (t) => {
    const dir = project(t)
    const source = read(new URL('./counter/main.rt', import.meta.url))
    const expected = read(new URL('./counter/expected.txt', import.meta.url))
    const report = build(source, dir)
    const file = join(dir, 'program.wasm')
    const original = read(file)
    const mir = read(join(dir, 'program.rtm'))
    assert.equal(report.module, sha(original))
    assert.equal(report.mir, sha(mir))
    const listing = execFileSync('wasm-objdump', ['-d', file], {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024
    })
    const rows = checkListing(original, listing)
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(original)).filter(
        (i) => i.kind === 'function'
    )
    const writer = imports.findIndex((i) => i.module === 'sys' && i.name === 'write')
    assert.ok(writer >= 0)
    const writes = rows.filter((row) => row.opcode === 0x10 && row.target === writer)
    assert.equal(writes.length, 1)
    const wrapper = rows.filter((row) => row.body === writes[0].body)
    const call = wrapper.indexOf(writes[0])
    assert.deepEqual(
        wrapper.slice(call - 4, call).map((row) => row.opcode),
        [0x20, 0xad, 0x20, 0x20]
    )
    const descriptor = wrapper[call - 4]
    const asPtr = wrapper.find((row) => row.opcode === 0x10 && row.target === 55)
    assert.ok(asPtr)
    const helper = rows.filter((row) => row.body === asPtr.target - imports.length)
    assert.equal(helper[0].opcode, 0x02)

    function edit(row, before, after) {
        const bytes = Buffer.from(original)
        assert.deepEqual([...bytes.subarray(row.start, row.start + before.length)], before)
        bytes.set(after, row.start)
        assert.ok(WebAssembly.validate(bytes))
        assert.notEqual(sha(bytes), sha(original))
        return bytes
    }

    async function observe(bytes, fd) {
        const trace = []
        const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
            rattle: { abort: assert.fail, trap: assert.fail, remainder: assert.fail },
            sys: {
                report: assert.fail,
                write(descriptor, ptr, len) {
                    const view = new Uint8Array(exports.memory.buffer, Number(ptr), Number(len))
                    trace.push([descriptor, ptr, len, Buffer.from(view)])
                    return len
                }
            }
        })
        const result = await execute(bytes, { timeoutMs: 10000, outputBytes: 1024 }, false)
        if (fd === null) {
            assert.throws(() => exports._start(), WebAssembly.RuntimeError)
            assert.deepEqual(trace, [])
            assert.equal(result.reason, 'trap')
        } else {
            assert.equal(exports._start(), 0)
            assert.deepEqual(trace, [
                [fd, 8454208n, 39n, expected.subarray(0, 39)],
                [fd, 8454208n, 40n, expected.subarray(39, 79)],
                [fd, 8454208n, 39n, expected.subarray(79, 118)]
            ])
            assert.equal(result.reason, 'return')
            assert.equal(result.code, 0)
        }
        assert.deepEqual(result.stdout, fd === 1n ? expected : Buffer.alloc(0))
        const check = () => verifyCounter(source, mir, bytes, expected, fd)
        if (fd === 1n) check()
        else assert.throws(check, /TypeMismatch.*verify-execution/)
    }

    await observe(original, 1n)
    await observe(edit(descriptor, [0x20, 0], [0x41, 2]), 2n)
    await observe(edit(helper[1], [0x20, 0], [0, 0]), null)

    // Both names resolve to real MIR functions. Swapping them preserves
    // the code and stdout but breaks the order of the calls in main.
    const renamed = Buffer.from(original)
    const enter = 'std::rt::enter_main'
    const leave = 'std::rt::leave_main'
    const a = renamed.lastIndexOf(enter)
    const b = renamed.lastIndexOf(leave)
    const [names] = WebAssembly.Module.customSections(new WebAssembly.Module(original), 'name')
    assert.ok(a >= original.length - names.byteLength && b > a)
    assert.equal(enter.length, leave.length)
    renamed.write(leave, a)
    renamed.write(enter, b)
    const result = await execute(renamed, { timeoutMs: 10000, outputBytes: 1024 }, false)
    assert.equal(result.code, 0)
    assert.deepEqual(result.stdout, expected)
    assert.throws(() => verifyCounter(source, mir, renamed, expected, 1n), /TypeMismatch.*verify-calls/)
})

test('Tie a rejected Counter request to its MIR even when stdout stays the same', async (t) => {
    const source = read(new URL('./counter/main.rt', import.meta.url), 'utf8')
    const changed = source.replace('(1, 7), (2, 1)', '(1, 8), (2, 1)')
    const expected = read(new URL('./counter/expected.txt', import.meta.url))
    async function compile(text) {
        const dir = project(t)
        const input = Buffer.from(text)
        build(input, dir)
        const { stdout, code } = await run(input, dir)
        assert.equal(code, 0)
        assert.deepEqual(stdout, expected)
        return read(join(dir, 'program.rtm'))
    }
    const original = await compile(source)
    const other = await compile(changed)
    assert.notEqual(sha(original), sha(other))

    function check(text, delta, mir) {
        verifyTerm(`from Prim.Native.Nat use ℕ
from RattleWasmOutput.Counter use Observed
from RattleWasmOutput.CounterMain use Statics, HasMain, check-main
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev input : List ℕ
input = ${list(Buffer.from(text))}

abbrev file : List ℕ
file = ${list(mir)}

pub same-output : Observed input ${list(expected)}
same-output = (refl, refl)

pub format-strings : Statics file
format-strings = refl

pub check-requests : HasMain input file
check-requests = check-main input file (1, 7) (1, ${delta}) (2, 1) refl format-strings refl
`)
    }
    check(changed, 8, other)
    assert.throws(() => check(source, 7, other), /TypeMismatch.*check-requests/)
    assert.throws(() => check(changed, 8, original), /TypeMismatch.*check-requests/)
    const edited = Buffer.from(original)
    const at = edited.indexOf(' accepted=')
    assert.ok(at >= 0)
    edited[at + 1] = 'A'.charCodeAt(0)
    assert.throws(() => check(source, 7, edited), /TypeMismatch.*format-strings/)
})

test('Stop before a Counter write that exceeds the remaining host budget', async (t) => {
    const dir = project(t)
    const expected = read(new URL('./counter/expected.txt', import.meta.url))
    build(read(new URL('./counter/main.rt', import.meta.url)), dir)
    const bytes = read(join(dir, 'program.wasm'))
    for (const [limit, written] of [
        [38, 0],
        [39, 39],
        [78, 39],
        [79, 79],
        [117, 79],
        [118, 118]
    ]) {
        const result = await execute(bytes, { timeoutMs: 10000, outputBytes: limit }, false)
        assert.equal(result.reason, written === 118 ? 'return' : 'output-limit')
        assert.equal(result.code, written === 118 ? 0 : 1)
        assert.deepEqual(result.stdout, expected.subarray(0, written))
    }
})

test('Read the same write buffer at different MIR and guest addresses', () => {
    const term = read(new URL('./counter/buffer.antt', import.meta.url), 'utf8')
    verifyTerm(term)
    const changed = term.replace('store [] 4095 2 16961', 'store [] 4095 2 17217')
    assert.notEqual(changed, term)
    assert.throws(() => verifyTerm(changed), /TypeMismatch.*guest/)
    const moved = term.replace('i + 48', 'i + 49')
    assert.notEqual(moved, term)
    assert.throws(() => verifyTerm(moved), /TypeMismatch.*read-both/)
    const skipped = term.replace('(more (publish omega) (more resume stop))', '(more resume stop)')
    assert.notEqual(skipped, term)
    assert.throws(() => verifyTerm(skipped), /TypeMismatch.*split/)
})

test('Explore both answers to every Counter memory growth request', (t) => {
    const dir = project(t)
    const expected = read(new URL('./counter/expected.txt', import.meta.url))
    build(read(new URL('./counter/main.rt', import.meta.url)), dir)
    const paths = growthPaths(dir, read(join(dir, 'program.wasm')), expected)
    assert.deepEqual(proposedPaths(), paths)
    const schedules = paths.map(({ answers }) => answers.map(Number).join(''))
    assert.equal(new Set(schedules).size, 77)
    const outcomes = paths.map(({ refusals, allocated }) => JSON.stringify([refusals, allocated]))
    assert.equal(new Set(outcomes).size, 69)
    assert.deepEqual(paths.find((_, i) => schedules[i] === '0000').refusals, [2104, 2104, 2104, 2104])
    const reused = paths.filter(({ answers, mappings }) => answers.length < mappings.length)
    assert.equal(reused.length, 8)
    const retry = paths[schedules.indexOf('10100')]
    assert.deepEqual(retry.refusals, [2097136, 2097136, 4194288])
    assert.deepEqual(retry.mappings, [true, false, true, false, false, true])

    assert.throws(() => routes(paths.slice(1)), /Missing growth path/)
    assert.throws(() => routes([...paths, paths[0]]), /Duplicate growth path/)
    assert.throws(() => routes([...paths, { ...paths[0], answers: [] }]), /terminal answer/)

    const tree = routes(paths)
    assert.equal(tree.witnesses.length, 69)
    assert.equal(tree.proof.match(/\bpath\d+\b/g).length, 77)
    const claim = assembly(tree)
    verifyTerm(claim)
    // Keep every witness and change the branch that uses it.
    const swapped = tree.proof.replace(/\bpath0\b/, 'path68')
    assert.notEqual(swapped, tree.proof)
    assert.throws(() => verifyTerm(assembly({ ...tree, proof: swapped })), /TypeMismatch.*assemble/)
    // These requests both need 63 pages. Only one byte count matches the MIR event.
    const wrongSize = claim.replace('map_refused 2097136', 'map_refused 2097152')
    assert.notEqual(wrongSize, claim)
    assert.throws(() => verifyTerm(wrongSize), /TypeMismatch.*assemble/)
})

test('Match Counter::add in the application MIR and check each line of guest output', async (t) => {
    const source = read(new URL('./counter/main.rt', import.meta.url), 'utf8')
    const compile = (text) => {
        const out = project(t)
        build(Buffer.from(text), out)
        return out
    }
    const dir = compile(source)
    const { stdout, code } = await run(Buffer.from(source), dir)
    assert.equal(code, 0)
    const claim = (out, input = source, output = stdout) => `
from Prim.Native.Nat use ℕ
from RattleWasmOutput.Counter use HasAdd, check-add, Observed
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev file : List ℕ
file = ${list(read(join(out, 'program.rtm')))}

abbrev input : List ℕ
input = ${list(Buffer.from(input))}

pub counter-method : HasAdd input file
counter-method = check-add input file refl refl

pub counter-output : Observed input ${list(output)}
counter-output = (refl, refl)
`
    const module = read(join(dir, 'program.wasm'))
    const mir = read(join(dir, 'program.rtm'))
    // The last linked body moves when the compiler emits a cast guard.
    // Read the data section from the validated file. AnTT checks its boundary.
    const dataSection = (bytes) => {
        let at = 8
        while (at < bytes.length) {
            const start = at
            const id = bytes[at++]
            let size = 0
            for (let shift = 0; shift <= 28; shift += 7) {
                const b = bytes[at++]
                size += (b & 127) * 2 ** shift
                if (b < 128) break
            }
            at += size
            if (id === 11) return [start, at]
        }
        assert.fail('Missing data section')
    }
    const [data, names] = dataSection(module)
    // WABT lists instruction offsets. Check each offset against the module
    // and split after the 18 and 31 bodies that AnTT decodes independently.
    const listing = execFileSync('wasm-objdump', ['-d', join(dir, 'program.wasm')], {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024
    })
    const rows = checkListing(module, listing)
    const start = (id) => rows.find((row) => row.body === id - 5).start
    const endOf = (id) => {
        const last = rows.findLast((row) => row.body === id - 5)
        assert.equal(last.opcode, 11)
        return last.start + 1
    }
    const printing = endOf(22)
    const linked = endOf(53)
    const display = start(22) + 1
    const chunks = (bytes) => {
        const parts = []
        for (let i = 0; i < bytes.length; i += 2048) parts.push(list(bytes.subarray(i, i + 2048)))
        return '[ ' + parts.join(', ') + ' ]'
    }
    const check = (wasm, end = data) => {
        assert.ok(WebAssembly.validate(wasm))
        const prefix = list(wasm.subarray(0, printing))
        const segments = list(wasm.subarray(data, names))
        const image = `(record { prefix = ${prefix}; printing = ${list(wasm.subarray(printing, linked))};
    linked = ${chunks(wasm.subarray(linked, end))};
    segments = ${segments}; names = ${chunks(wasm.subarray(names))} })`
        const producer = `from RattleWasmOutput.CounterExecution use LocalEvidence, Checked, check, check-linked
${claim(dir)}
abbrev prefix : List ℕ
prefix = ${prefix}

pub counter-steps : Checked prefix
counter-steps = check prefix (refl, (refl, refl, refl, refl, refl, refl, refl))

pub evidence : LocalEvidence input file ${image} ${list(stdout)}
evidence = record { method = counter-method; observed = counter-output; layout = (refl, refl, refl);
    output-call = check-linked ${list(wasm.subarray(printing, linked))} (refl, refl); steps = counter-steps; format-bytes = refl }
`
        const consumer = `pub mod Proof
from Application.Proof use evidence
from RattleWasmOutput.CounterExecution use LocalEvidence
from std.List use [], ◌∷◌, ◌++◌

pub checked : LocalEvidence ${list(Buffer.from(source))} ${list(mir)} ${image} ${list(stdout)}
checked = evidence
`
        verifyTerm(producer, consumer)
    }
    check(module)
    // A missing byte in the proof is an error even with the original module and output.
    assert.throws(() => check(module, data - 1), /TypeMismatch.*evidence/)
    // Keep source, application MIR and output fixed. Redirect the call to
    // another (i64, i64, i64) -> i32 function or swap the two field offsets.
    for (const [pos, before, after] of [
        [start(16) + 475, 20, 119],
        [start(20) + 78, 0, 8],
        [start(20) + 189, 8, 0],
        // A lossy cast and an overflow use different abort codes.
        [start(20) + 151, 6, 5],
        // Read the heap cursor in place of the stack cursor in Arguments::begin.
        [start(21) + 1, 0, 1],
        // Read the wrong global in Printer::display after the old prefix.
        [display, 0, 1]
    ]) {
        const bytes = Buffer.from(module)
        assert.equal(bytes[pos], before)
        bytes[pos] = after
        assert.ok(WebAssembly.validate(bytes))
        if (pos === display) {
            assert.deepEqual(bytes.subarray(0, endOf(21)), module.subarray(0, endOf(21)))
            assert.deepEqual(bytes.subarray(data), module.subarray(data))
            const observed = await execute(bytes, { timeoutMs: 10000, outputBytes: 1024 }, false)
            assert.equal(observed.code, 0)
            assert.deepEqual(observed.stdout, stdout)
        }
        assert.notEqual(sha(bytes), sha(module))
        assert.throws(() => check(bytes), /TypeMismatch.*counter-steps/)
    }
    // Redirect the linked write wrapper to a local function of the same type.
    for (const [pos, before, after] of [
        [start(23) + 1, 0, 1],
        [start(53) + 38, 3, 21]
    ]) {
        const bytes = Buffer.from(module)
        assert.equal(bytes[pos], before)
        bytes[pos] = after
        assert.ok(WebAssembly.validate(bytes))
        assert.deepEqual(bytes.subarray(0, printing), module.subarray(0, printing))
        assert.deepEqual(bytes.subarray(data), module.subarray(data))
        assert.notEqual(sha(bytes), sha(module))
        assert.throws(() => check(bytes), /TypeMismatch.*evidence/)
    }
    // Swap the two sys names without changing either type index.
    const swappedImports = Buffer.concat([
        module.subarray(0, 0x281),
        module.subarray(0x28d, 0x294),
        module.subarray(0x287, 0x28d),
        module.subarray(0x281, 0x287),
        module.subarray(0x294)
    ])
    assert.notEqual(sha(swappedImports), sha(module))
    assert.throws(() => check(swappedImports), /TypeMismatch.*counter-steps/)
    // The string literal is in active memory, well past the checked code.
    const changedLabel = Buffer.from(module)
    assert.equal(changedLabel[data + 12], 114)
    changedLabel[data + 12] = 82
    assert.deepEqual(changedLabel.subarray(0, endOf(21)), module.subarray(0, endOf(21)))
    assert.notEqual(sha(changedLabel), sha(module))
    assert.throws(() => check(changedLabel), /TypeMismatch.*evidence/)
    const observed = await execute(changedLabel, { timeoutMs: 10000, outputBytes: 1024 }, false)
    assert.equal(observed.code, 0)
    assert.equal(observed.stdout.toString(), stdout.toString().replaceAll('request=', 'Request='))
    const edited = compile(mutate(source))
    assert.throws(() => verifyTerm(claim(edited)), /TypeMismatch.*counter-method/)
    const changed = source.replace('self.count += delta;', 'self.count += q;')
    assert.throws(() => verifyTerm(claim(dir, changed)), /TypeMismatch.*counter-method/)
    const [first, second, third] = stdout.toString().trimEnd().split('\n')
    const swapped = Buffer.from([second, first, third, ''].join('\n'))
    assert.throws(() => verifyTerm(claim(dir, source, swapped)), /TypeMismatch.*counter-output/)
    const different = source.replace('(2, 1)', '(2, 3)')
    assert.throws(() => verifyTerm(claim(dir, different)), /TypeMismatch.*counter-output/)
})

test('Counter checks local address fragments without certifying the program', (t) => {
    const dir = project(t)
    const out = join(dir, '.rattle-wasm')
    mkdirSync(out)
    const source = read(new URL('./counter/main.rt', import.meta.url))
    write(join(dir, 'main.rt'), source)
    const report = build(source, out)
    const result = inspectMemory(dir)
    assert.equal(result.module, report.module)
    assert.equal(result.proof, 'unchecked')
    assert.equal(result.guardsOnly, 161)
    assert.equal(result.otherIntegerMemoryOperations, 1968)
    assert.deepEqual(
        [result.guards, result.loads, result.stores, result.integerMemoryOperations],
        [811, 487, 163, 2618]
    )
    assert.equal(existsSync(join(out, 'certificate.json')), false)
    const file = join(out, 'program.wasm')
    const bytes = read(file)
    const position = bytes.indexOf(Buffer.from([86, 4, 64, 0, 11, 32]))
    assert.ok(position > 0)
    bytes[position + 3] = 1
    assert.ok(WebAssembly.validate(bytes))
    write(file, bytes)
    write(join(out, 'build.json'), JSON.stringify({ ...report, module: sha(bytes) }, null, 2) + '\n')
    assert.throws(() => inspectMemory(dir), /Changed program.wasm/)
})

test('Check two-byte local indices and offsets and reject a missing address trap in AnTT', (t) => {
    const dir = project(t)
    const wat = join(dir, 'address.wat'),
        wasm = join(dir, 'address.wasm')
    write(
        wat,
        `(module
      (memory 1)
      (func (param i64) (result i32) (local ${'i64 '.repeat(128)} i32)
        local.get 0 local.tee 128 i64.const 4294967295 i64.gt_u
        if unreachable end
        local.get 128 i32.wrap_i64 local.set 129 local.get 129
        i32.load offset=128))`
    )
    execFileSync('wat2wasm', [wat, '-o', wasm])
    const original = addressEvidence(wasm)
    assert.equal(original.sites.length, 1)
    assert.equal(original.sites[0][2], 'load')
    verifyTerm(original.text)
    const wrongOffset = original.text.replace('(load-at 129 40 128)', '(load-at 129 40 127)')
    assert.notEqual(wrongOffset, original.text)
    assert.throws(() => verifyTerm(wrongOffset), /TypeMismatch|NoProofFound|expected/)
    const bytes = read(wasm)
    const pos = bytes.indexOf(Buffer.from([86, 4, 64, 0, 11, 32]))
    assert.ok(pos > 0)
    bytes[pos + 3] = 1
    write(wasm, bytes)
    const changed = addressEvidence(wasm)
    assert.throws(() => verifyTerm(changed.text), /TypeMismatch|NoProofFound|expected/)
})

test('Check standalone integer loads and stores from stack operands', (t) => {
    const dir = project(t)
    const wat = join(dir, 'operands.wat')
    const wasm = join(dir, 'operands.wasm')
    write(
        wat,
        `(module (memory 1)
      (func (param i32 i64) (result i64)
        local.get 0 local.get 1 i64.store16 offset=255
        local.get 0 i64.load16_s offset=255))`
    )
    execFileSync('wat2wasm', [wat, '-o', wasm])
    const evidence = addressEvidence(wasm)
    assert.equal(evidence.sites.length, 0)
    assert.equal(evidence.operations, 2)
    assert.match(evidence.text, /IntegerWrite 61 255/)
    assert.match(evidence.text, /IntegerRead 50 255/)
    verifyTerm(evidence.text)
})

test('Force the same memory effect on every Core path through a guard', (t) => {
    const dir = project(t)
    const wat = join(dir, 'guard.wat')
    const wasm = join(dir, 'guard.wasm')
    write(
        wat,
        `(module (memory (export "memory") 1)
      (func (export "put") (param i64 i64) (local i32)
        local.get 0 local.tee 0 i64.const 4294967295 i64.gt_u
        if unreachable end
        local.get 0 i32.wrap_i64 local.set 2 local.get 2 local.get 1
        i64.store16 offset=1)
      (func (export "get") (param i32) (result i64)
        local.get 0 i64.load16_s offset=1))`
    )
    execFileSync('wat2wasm', [wat, '-o', wasm])
    const { memory, put, get } = new WebAssembly.Instance(new WebAssembly.Module(read(wasm))).exports
    const bytes = new Uint8Array(memory.buffer)
    bytes.set([7, 8, 9])
    put(0n, 65534n)
    assert.equal(get(0), -2n)
    const before = bytes.slice()
    for (const address of [65534n, 4294967295n, 4294967296n]) {
        assert.throws(() => put(address, 42n), WebAssembly.RuntimeError)
        assert.deepEqual(bytes, before)
    }
    const evidence = addressEvidence(wasm)
    assert.equal(evidence.sites.length, 1)
    assert.deepEqual(
        evidence.offsets.map(([, hex]) => hex),
        ['3d0101', '320101']
    )
    const claim = (low, signed, after) => `
from RattleWasm.Machine use Store, Run, Config, Step, active, frame, faulted
from RattleWasm.Module use Module
from RattleWasmOutput.Predict use Exact, trap-result
from std.List use []
from std.Path use ◌≡◌
${evidence.text}
abbrev st : Store
st = record { globals = []; memory = [ 7, 8, 9 ] }

abbrev updated : Store
updated = record st { memory = [ 7, ${low}, 255 ] }

pub writes : (m : Module) → Exact m
    (active (frame 0 [ 61, 1, 1, 11 ] [ 65534, 0 ] [] []) [] st)
    (active (frame 0 [ 11 ] [] [] []) [] updated)
writes m = ((access0 [ 11 ] m 0 [] [] [] [] st 0 65534).0 omega).0

pub reads : (m : Module) → Exact m
    (active (frame 1 [ 50, 1, 1, 11 ] [ 0 ] [] []) [] updated)
    (active (frame 1 [ 11 ] [ ${signed} ] [] []) [] updated)
reads m = ((access1 [ 11 ] m 1 [] [] [] [] updated 0).0 omega).0

abbrev start : ℕ → Config
start x = active (frame 0 [ 34, 0, 66, 255, 255, 255, 255, 15, 86, 4, 64, 0, 11,
    32, 0, 167, 33, 2, 32, 2, 32, 1, 61, 1, 1, 11 ] [ x ] [ x, 42, 0 ] []) [] st

pub wide : (m : Module) (n : ℕ) (y : Config) → Run m n (start 4294967296) y →
    ((u : Config) → Step m y u → ⊥) → y ≡ faulted ${after}
wide m n y run stuck =
    trap-result (((site0 [ 11 ]).1.1 m 0 [] [ 4294967296, 42, 0 ] [] [] st omega 4294967296).1 omega)
        run stuck

pub beyond : (m : Module) (n : ℕ) (y : Config) → Run m n (start 1) y →
    ((u : Config) → Step m y u → ⊥) → y ≡ faulted st
beyond m n y run stuck =
    trap-result (((site0 [ 11 ]).2 m 0 [] [ 1, 42, 0 ] [] [] st omega omega 1 omega 42 refl).1 omega)
        run stuck
`
    const mirStore = read(new URL('./guarded-store.antt', import.meta.url), 'utf8')
    verifyTerm(evidence.text, mirStore)
    const overwritten = mirStore.replace('[ 7, 254, 255, 10 ]', '[ 7, 254, 255, 11 ]')
    assert.notEqual(overwritten, mirStore)
    assert.throws(() => verifyTerm(evidence.text, overwritten), /TypeMismatch.*guarded-store/)

    const signed = '18446744073709551614'
    verifyTerm(claim(254, signed, 'st'))
    assert.throws(() => verifyTerm(claim(255, signed, 'st')), /TypeMismatch.*writes/)
    assert.throws(() => verifyTerm(claim(254, '65534', 'st')), /TypeMismatch.*reads/)
    assert.throws(() => verifyTerm(claim(254, signed, 'updated')), /TypeMismatch.*wide/)
})

function sharedDiagnostic(t) {
    const dir = project(t)
    const source = Buffer.from(
        '#![dialect(Rust)]\n' + read(new URL('../vendor/diagnostic/threads/main.rs', import.meta.url))
    )
    build(source, dir, 'threads')
    const file = join(dir, 'program.wasm')
    const bytes = read(file)
    const listing = execFileSync('wasm-objdump', ['-d', file], { encoding: 'utf8', maxBuffer: 128 << 20 })
    const rows = checkListing(bytes, listing)
    return { bytes, rows }
}

test('Check all four allocator locks against the shared module', (t) => {
    const { bytes, rows } = sharedDiagnostic(t)
    const evidence = mutexEvidence(bytes, rows)
    const check = (module) =>
        verifyTerm(`
from RattleWasmOutput.Mutex use Checked as Mutex, checked as mutex, map-pages, unmap-pages, take-region, give-region
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl
${mutexEvidence(module, rows).text}
`)
    assert.deepEqual(
        evidence.sites.map((s) => s.body),
        [0, 1, 13, 14]
    )
    check(bytes)
    const [map, unmap, take, give] = evidence.sites
    for (const [at, before, after, body] of [
        [map.enter + 1, 132, 128, 0], // Read the lock instead of the heap cursor.
        [map.take + 8, 0, 1, 0], // Compare with a held lock.
        [unmap.take + 18, 128, 132, 1], // Wait on a different word.
        [take.give + 6, 0, 1, 13], // Keep the lock held.
        [give.give + 17, 1, 0, 14] // Notify no worker.
    ]) {
        const changed = Buffer.from(bytes)
        assert.equal(changed[at], before)
        changed[at] = after
        assert.ok(WebAssembly.validate(changed))
        assert.throws(() => check(changed), new RegExp('TypeMismatch.*allocator' + body + '\\b'))
    }
})

test('Check the initializer and keep the shared region stack within 32 slots', (t) => {
    const { bytes, rows } = sharedDiagnostic(t)
    const code = rows.filter((row) => row.body === 17)
    const check = (module) => {
        const { site, text } = initialization(module, rows)
        verifyTerm(`
from RattleWasmOutput.Initialize use Checked as Initialized, checked as initialize, image, done
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl
${text}
`)
        return site
    }
    const { pages, writes, cursorOffset } = check(bytes)
    assert.equal(writes[0][0], 8454150)
    const imported = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).filter(
        (i) => i.kind === 'function'
    ).length
    function redirect(module, name, from, to) {
        const index = module.indexOf(name) + name.length + 1
        assert.equal(module[index], imported + from)
        module[index] = imported + to
        assert.ok(WebAssembly.validate(module))
    }
    const changed = Buffer.from(bytes)
    redirect(changed, 'rattle_init', 17, 13)
    assert.throws(() => inspect(changed, true), /Unexpected shared entry rattle_init/)

    // Turn the first passive segment into an active write at zero.
    const flag = cursorOffset - 2
    assert.deepEqual([...bytes.subarray(flag - 1, cursorOffset)], [writes.length, 1, 1])
    const active = Buffer.concat([
        bytes.subarray(0, flag),
        Buffer.from([0, 65, 0, 11]),
        bytes.subarray(flag + 1)
    ])
    const size = flag - 4
    assert.equal(active[size - 1], 11)
    assert.ok(active[size] < 253)
    active[size] += 3
    assert.ok(WebAssembly.validate(active))
    assert.throws(() => inspect(active, true), /Expected passive worker data/)

    // Export both private helpers for the test without changing any function body.
    const exposed = Buffer.from(bytes)
    redirect(exposed, '_start', 10, 13)
    redirect(exposed, 'rattle_thread', 16, 14)
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 4096, shared: true })
    const unexpected = () => assert.fail('Unexpected host call')
    const {
        exports: { rattle_init, _start: take, rattle_thread: give }
    } = new WebAssembly.Instance(new WebAssembly.Module(exposed), {
        env: { memory },
        rattle: { abort: unexpected, trap: unexpected, remainder: unexpected, spawn: unexpected },
        sys: { write: unexpected, report: unexpected }
    })
    rattle_init()
    assert.equal(memory.buffer.byteLength, pages * 65536)
    const words = new DataView(memory.buffer)
    const state = (n) => {
        assert.equal(words.getUint32(8454144, true), 0)
        assert.equal(words.getUint32(8454148, true), pages * 65536)
        assert.equal(words.getUint32(8454152, true), n)
    }
    state(0)
    assert.equal(take(), 0)
    for (let i = 1; i <= 32; i++) {
        assert.equal(give(i * 65536), 1)
        state(i)
    }
    assert.equal(give(33 * 65536), 0)
    state(32)
    for (let i = 32; i > 0; i--) {
        assert.equal(take(), i * 65536)
        state(i - 1)
    }
    assert.equal(take(), 0)
    state(0)

    for (const [at, before, after] of [
        [cursorOffset, 132, 131], // Move the initial heap cursor back one page.
        [code[10].start + 1, 134, 128], // Overwrite the lock.
        [code[10].start + 1, 134, 136], // Overwrite the region count.
        [code[4].start + 1, 132, 131], // Grow by a different page count.
        [code[12].start + 1, 1, 0], // Omit the heap cursor byte.
        [code[14].start + 2, 0, 1] // Drop another segment.
    ]) {
        const edited = Buffer.from(bytes)
        assert.equal(edited[at], before)
        edited[at] = after
        assert.ok(WebAssembly.validate(edited))
        assert.throws(() => check(edited), /TypeMismatch.*initialized|omega.*initialized|initialized.*omega/i)
    }
})
