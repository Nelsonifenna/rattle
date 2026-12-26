import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { DuplicateKey } from '../../tolk/src/json.ts'
import { replay, saveRun } from '../lib/bundle.ts'
import { digest, hash, identity, read, root } from '../lib/data.ts'
import { type Request, type StackItem } from '../lib/profile.ts'
import { compare } from '../lib/references.ts'
import { run } from '../lib/run.ts'
import { recordings } from '../lib/step-compare.ts'
import { inputs } from '../lib/step-model.ts'
import { reference } from '../lib/step-reference.ts'
import { captureFile, type Corpus, vectors } from '../lib/vectors.ts'

const add = vectors[0].request
function scratch(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm candidate '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}
function program(hex: string, changes: Partial<Request> = {}) {
    const code = Buffer.from(hex, 'hex')
    const cell = Buffer.from([code.length + 2, 0, 0, 2 * code.length])
    return JSON.stringify({
        ...add,
        codeBocHex: 'b5ee9c720101010100' + cell.toString('hex') + hex,
        ...changes
    })
}
const int = (n: number | bigint) => ({ int: String(n) })
const tag = (v: StackItem) => ('int' in v ? v.int : 'nan' in v ? 'nan' : 'null')

test('all 24 candidates match Lean steps and observations, Fift projections and captured instruction states', (t) => {
    const dir = scratch(t)
    const { captures } = read<Corpus>(captureFile)
    const { rows } = recordings()
    for (const [i, { id, request, expected }] of vectors.entries()) {
        const bytes = JSON.stringify(request)
        const { steps, trace, outcome } = run(bytes)
        const peers = compare(request, captures[id], expected)
        assert.equal(peers.comparison, 'matched', id)
        assert.deepEqual(outcome, peers.lean.observation, id)
        assert.equal(steps, peers.lean.steps, id)
        const frames = reference(inputs[i], rows[i]).steps
        const seen = trace.events.filter((e) => e.kind === 'instruction' || e.kind === 'implicit-ret')
        assert.equal(seen.length, frames.length, id)
        for (const [j, frame] of frames.entries()) {
            const { before, gasBefore, instruction } = seen[j]
            assert.equal(before.pc, frame.pc, id)
            assert.deepEqual(before.stack.map(tag), frame.stack, id)
            assert.equal(BigInt(request.gasLimit) - BigInt(gasBefore), BigInt(frame.gas), id)
            assert.equal((instruction?.bits.length ?? 0) * 4, frame.width, id)
            assert.equal(
                instruction
                    ? instruction.operand === null
                        ? instruction.id
                        : 'PUSHINT ' + instruction.operand
                    : 'implicit RET',
                frame.op,
                id
            )
        }
        for (const [j, event] of trace.events.entries()) {
            assert.equal(event.index, j)
            assert.equal(BigInt(event.gasBefore) - BigInt(event.charge), BigInt(event.gasAfter))
            if (j) {
                assert.deepEqual(event.before, trace.events[j - 1].after)
                assert.equal(event.gasBefore, trace.events[j - 1].gasAfter)
            }
        }
        const saved = saveRun(dir, bytes)
        assert.deepEqual(replay(saved.bundle, saved.indexSha256), { ...saved, replayed: true }, id)
        assert.equal(saved.indexSha256, saveRun(dir, bytes).indexSha256, id)
    }
})

test('retain exact encodings, full gas precision and stacks deeper than the input bound', (t) => {
    for (let i = 0; i < 272; i++) {
        const tiny = i < 16,
            n = i - 16
        const bits = tiny ? (0x70 + i).toString(16) : '80' + n.toString(16).padStart(2, '0')
        const expected = tiny ? (i <= 10 ? i : i - 16) : n <= 127 ? n : n - 256
        const { trace, outcome } = run(program(bits))
        assert.deepEqual(trace.events[0].instruction, {
            cell: 0,
            ref: 0,
            bits,
            id: tiny ? 'PUSHINT_4' : 'PUSHINT_8',
            operand: expected
        })
        assert(outcome.kind === 'halt')
        assert.deepEqual(outcome.stack, [int(expected)])
    }
    const limit = (1n << 63n) - 1n
    const bytes = program('20'.repeat(127), {
        stack: Array(32).fill(int((1n << 256n) - 1n)),
        gasLimit: String(limit),
        fuel: 129
    })
    const saved = saveRun(scratch(t), bytes)
    assert('observation' in saved)
    assert.equal(saved.observation.stack.length, 159)
    assert.equal(saved.observation.gasRemaining, String(limit - 127n * 18n - 5n))
    assert.equal(saved.events, 130)
    assert.equal(replay(saved.bundle, saved.indexSha256).status, 0)
})

test('the trace retains nulls, quiet NaN and a nontrivial prefix through signed operations', () => {
    const stack = [int(-9), { null: true } as const, int(3)]
    const { trace, outcome } = run(program('83ffb7a00120', { stack }))
    assert(outcome.kind === 'halt')
    assert.deepEqual(outcome.stack, [int(-9), { nan: true }, { null: true }, { null: true }])
    assert.deepEqual(trace.events[1].after.stack, [int(-9), { null: true }, { nan: true }])
    const product = run(program('a986', { stack: [...stack, int(-1), int(-2)] })).outcome
    assert(product.kind === 'halt')
    assert.deepEqual(product.stack, [int(-9), { null: true }, int(2)])
})

test('instruction, exceptional transfer, quit and implicit return have distinct gas and fuel boundaries', () => {
    for (const [hex, gasLimit, fuel, kinds, exit] of [
        ['a0', '17', 1, ['instruction', 'halt'], -14],
        ['a0', '67', 1, ['instruction', 'exception', 'halt'], -14],
        ['a0', '68', 1, ['instruction', 'exception'], null],
        ['a0', '68', 2, ['instruction', 'exception', 'halt'], 2],
        ['', '4', 1, ['implicit-ret', 'halt'], -14],
        ['', '5', 1, ['implicit-ret'], null],
        ['', '5', 2, ['implicit-ret', 'halt', 'commit'], 0]
    ] as const) {
        const { trace, outcome } = run(program(hex, { gasLimit, fuel }))
        assert.deepEqual(
            trace.events.map((e) => e.kind),
            kinds
        )
        if (exit === null) assert.equal(outcome.kind, 'cutoff')
        else {
            assert(outcome.kind === 'halt')
            assert.equal(outcome.exitCode, exit)
            assert.equal(outcome.committed, exit === 0)
        }
    }
    const { trace } = run(program('a070', { fuel: 1 }))
    assert.deepEqual(trace.events[1].after.stack, [int(0), int(2)])
    assert.equal(trace.events[1].after.pc, 8)
})

function cli(cwd: string, status: number, ...args: string[]) {
    const child = spawnSync(process.execPath, [join(root, 'tools/tvm/cli.ts'), ...args, '--json'], {
        cwd,
        encoding: 'utf8',
        env: { PATH: '' },
        timeout: 30000
    })
    assert.equal(child.status, status, child.stderr + child.stdout)
    const result = JSON.parse(child.stdout)
    assert.equal(result.status, status)
    assert.equal(result.proof, 'not-run')
    return result
}
test('CLI validates unexecuted suffixes, replays a cutoff offline and never invents a halt', (t) => {
    const dir = scratch(t),
        file = join(dir, 'request.json')
    writeFileSync(file, program('a080', { fuel: 1 }))
    assert.equal(cli(dir, 2, 'run', '--request', file).code, 'UNSUPPORTED_PROFILE')
    assert.deepEqual(readdirSync(dir), ['request.json'])
    for (const fuel of [4, 5]) {
        const status = fuel === 4 ? 5 : 0
        writeFileSync(file, JSON.stringify({ ...add, fuel }))
        const result = cli(dir, status, 'run', '--request', file)
        rmSync(file)
        const again = cli(
            dir,
            status,
            'replay',
            '--bundle',
            result.bundle,
            '--index-sha256',
            result.indexSha256
        )
        assert.deepEqual(again, { ...result, replayed: true })
        assert.equal(result.comparison, 'not-run')
        assert.equal(result.coreRecheck, 'not-run')
        assert.equal(result.traceVerification, 'not-run')
        assert.equal(result.acceptance, 'pending')
        const files = readdirSync(result.bundle)
        assert.equal(files.includes('observation.json'), status === 0)
        assert.equal(files.includes('stop.json'), status === 5)
        if (status === 5) {
            assert.equal(result.stop.code, 'FUEL_EXHAUSTED')
            assert.equal(result.stop.cursor, 40)
            assert.equal(result.observation, undefined)
        } else assert.deepEqual(result.observation.stack, [int(42)])
    }
})

// Replace raw files and the external pin so each control reaches semantic replay.
function repin(bundle: string, changes: Record<string, unknown>) {
    const file = join(bundle, 'index.json')
    const index = read<{ files: { path: string; bytes: number; sha256: string }[] }>(file)
    for (const [path, data] of Object.entries(changes)) {
        const bytes = Buffer.from(typeof data === 'string' ? data : JSON.stringify(data))
        writeFileSync(join(bundle, path), bytes)
        const entry = index.files.find((e) => e.path === path)!
        entry.bytes = bytes.length
        entry.sha256 = hash(bytes)
    }
    writeFileSync(file, JSON.stringify(index))
    return digest(file)
}

test('replay rejects freshly indexed false outcomes, trace edits, proof flags and cutoff claims', (t) => {
    const dir = scratch(t)
    function reject(bytes: string, path: string, change: (data: any) => void) {
        const { bundle } = saveRun(dir, bytes)
        const data = read(join(bundle, path))
        change(data)
        const pin = repin(bundle, { [path]: data })
        assert.throws(() => replay(bundle, pin), new RegExp(path + ' does not follow'))
    }
    const bytes = JSON.stringify(add)
    reject(bytes, 'observation.json', (o) => (o.stack = [int(43)]))
    reject(JSON.stringify(vectors[20].request), 'observation.json', (o) => (o.stack = [int(318)]))
    reject(bytes, 'observation.json', (o) => {
        o.gasConsumed = '74'
        o.gasRemaining = '999926'
    })
    reject(program('7172'), 'observation.json', (o) => o.stack.reverse())
    reject(program('a0'), 'observation.json', (o) => {
        o.committed = true
        o.committedState = { c4: o.liveC4, c5: o.liveC5 }
    })
    reject(bytes, 'trace.json', (t) => t.events.splice(2, 1))
    reject(bytes, 'trace.json', (t) => t.events[2].before.stack.reverse())
    reject(bytes, 'trace.json', (t) => (t.events[0].instruction.operand = 21))
    reject(bytes, 'trace.json', (t) => (t.events[1].gasBefore = '999975'))
    reject(bytes, 'trace.json', (t) => t.events.pop())
    reject(program('a0'), 'trace.json', (t) => (t.events[1].after.stack[1] = int(7)))
    reject(bytes, 'report.json', (r) => (r.proof = 'checked'))
    reject(bytes, 'report.json', (r) => (r.driverSha256 = '0'.repeat(64)))
    reject(bytes, 'environment.json', (e) => (e.c7.mode = 0))
    reject(bytes, 'profile.json', (p) => (p.globalVersion = 18))
    reject(program('7172', { fuel: 1 }), 'stop.json', (s) => (s.cursor = 16))
    const { bundle, indexSha256 } = saveRun(dir, bytes)
    assert.throws(() => replay(bundle, '0'.repeat(64)), /index digest/)
    assert.throws(() => replay(bundle, indexSha256, '0'.repeat(64)), /no Fift binary/)
    const badRequest = repin(bundle, { 'request.json': { ...add, fuel: 0 } })
    assert.throws(() => replay(bundle, badRequest), /Invalid saved request/)
    const trace = run(bytes).trace
    Object.assign(trace.events[0].after, { extra: false })
    const unknown = repin(bundle, { 'request.json': add, 'trace.json': trace })
    assert.throws(() => replay(bundle, unknown), /Invalid trace schema/)
})

test('replay rejects literal and escaped duplicate event keys even when the last value is correct', (t) => {
    const bytes = JSON.stringify(add)
    const { bundle } = saveRun(scratch(t), bytes)
    const { trace } = run(bytes)
    const fields = JSON.stringify(trace).slice(1)
    for (const key of ['events', 'ev\\u0065nts']) {
        const duplicate = '{"' + key + '":[],' + fields
        assert.deepEqual(JSON.parse(duplicate), trace)
        const pin = repin(bundle, { 'trace.json': duplicate })
        assert.throws(() => replay(bundle, pin), DuplicateKey)
    }
})

test('changing bytes and refreshing all request identities cannot reuse an old trace even at equal output', (t) => {
    const dir = scratch(t)
    for (const [oldHex, newHex, first] of [
        ['7170a8', '7270a8', 0],
        ['7272a0', '7272a8', 2]
    ] as const) {
        const old = program(oldHex),
            fresh = program(newHex)
        assert.deepEqual(run(old).outcome, run(fresh).outcome)
        const { bundle } = saveRun(dir, old)
        const request = JSON.parse(fresh)
        const changes: Record<string, unknown> = { 'request.json': request }
        for (const path of ['report.json', 'trace.json'])
            changes[path] = { ...read<object>(join(bundle, path)), requestSha256: identity(request) }
        const pin = repin(bundle, changes)
        assert.throws(
            () => replay(bundle, pin),
            new RegExp('trace.json does not follow from the request at /events/' + first)
        )
    }
})
