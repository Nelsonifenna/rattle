import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { replay, saveRun } from '../lib/bundle.ts'
import { checkHalt, conclusion } from '../lib/conclusion.ts'
import { CheckFailure } from '../lib/consumer.ts'
import { canonical, identity, parse, root } from '../lib/data.ts'
import { openBundle, publish } from '../lib/files.ts'
import { programs } from '../lib/mixed.ts'
import type { Request } from '../lib/profile.ts'
import { prove, verify } from '../lib/proof.ts'
import { compareOne, pinned, readReferences } from '../lib/reference-set.ts'
import { run } from '../lib/run.ts'
import { vectors } from '../lib/vectors.ts'

const raw = (value: unknown) => Buffer.from(JSON.stringify(value))
const add = vectors[0].request
const absent = { checker: '/no/such/antt', core: '/no/such/antt-core' }
function directory(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm-proof-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}
function records(result: { bundle: string; indexSha256: string }) {
    const { expected, records } = openBundle(result.bundle, result.indexSha256)
    return Object.fromEntries(expected.map((name, i) => [name, parse(records[i])])) as Record<
        string,
        Record<string, unknown>
    >
}
function substitute(files: ReturnType<typeof records>, value: string) {
    const observation = { ...files['observation.json'], stack: [{ int: value }] }
    const proof = { ...files['proof.json'], outcomeSha256: identity(observation) }
    const report = { ...files['report.json'], proofSha256: identity(proof) }
    return { ...files, 'observation.json': observation, 'proof.json': proof, 'report.json': report }
}
function outcome(input: Request) {
    const result = run(raw(input))
    assert.ok(result.outcome.kind === 'halt')
    return result.outcome
}

test('The empty program and the longest single cell attain their exact fuel and gas bounds', () => {
    for (const n of [0, 127]) {
        const code = '70'.repeat(n)
        const codeBocHex = 'b5ee9c720101010100' + Buffer.from([n + 2, 0, 0, n * 2]).toString('hex') + code
        const gas = n * 18 + 5
        const input = { ...add, codeBocHex, gasLimit: String(gas), fuel: n + 2 }
        const exact = run(raw(input))
        assert.ok(exact.outcome.kind === 'halt' && exact.outcome.committed)
        assert.equal(exact.steps, n + 2)
        assert.equal(exact.trace.events.length, n + 3)
        assert.equal(exact.outcome.gasRemaining, '0')
        assert.deepEqual(exact.outcome.stack, Array(n).fill({ int: '0' }))
        assert.deepEqual(outcome({ ...input, fuel: 1000000 }), exact.outcome)
        const pending = run(raw({ ...input, fuel: n + 1 }))
        assert.equal(pending.outcome.kind, 'cutoff')
        assert.match(conclusion(pending), /O.cutoff \(P.returning /)
        assert.deepEqual(pending.trace.events, exact.trace.events.slice(0, n + 1))
        const exhausted = outcome({ ...input, gasLimit: String(gas - 1) })
        assert.equal(exhausted.gasRemaining, '-1')
        assert.equal(exhausted.exitCode, -14)
        assert.equal(exhausted.vmRaw, 13)
        assert.equal(exhausted.committedState, null)
        assert.deepEqual(exhausted.stack, [{ int: String(gas) }])
    }
})

test('All prefixes end on the last connected continuation and reconcile each debit and commit', () => {
    let cutoffs = 0
    const phases = new Set<string>()
    for (const input of [...vectors.map((v) => v.request), ...programs()]) {
        const full = run(raw(input))
        assert.ok(full.outcome.kind === 'halt')
        const {
            outcome: o,
            trace: { events }
        } = full
        assert.equal(o.vmRaw, -1 - o.exitCode)
        assert.equal(events.filter((e) => e.kind === 'commit').length, o.exitCode === 0 ? 1 : 0)
        assert.equal(o.committedState !== null, o.exitCode === 0)
        let remaining = BigInt(input.gasLimit)
        for (const [i, event] of events.entries()) {
            if (i) assert.deepEqual(event.before, events[i - 1].after)
            assert.equal(event.gasBefore, String(remaining))
            const charge = event.instruction
                ? 10 + event.instruction.bits.length * 4
                : event.kind === 'exception'
                  ? 50
                  : event.kind === 'implicit-ret'
                    ? 5
                    : 0
            remaining -= BigInt(charge)
            assert.equal(event.charge, String(charge))
            assert.equal(event.gasAfter, String(remaining))
        }
        assert.equal(o.gasRemaining, String(remaining))
        assert.equal(o.gasConsumed, String(BigInt(input.gasLimit) - remaining))
        assert.deepEqual(outcome({ ...input, fuel: 129 }), o)
        assert.deepEqual(outcome({ ...input, fuel: full.steps }), o)
        for (let fuel = 1; fuel < full.steps; fuel++) {
            const shorter = run(raw({ ...input, fuel }))
            assert.ok(shorter.outcome.kind === 'cutoff')
            assert.deepEqual(
                shorter.trace.events,
                events.filter((e) => e.step <= fuel)
            )
            const last = shorter.trace.events.at(-1)!.after
            phases.add(last.phase)
            assert.equal(shorter.outcome.cursor, last.pc)
            assert.match(conclusion(shorter), /expected = O.cutoff /)
            cutoffs++
        }
    }
    assert.deepEqual([...phases].sort(), ['code', 'exception', 'return'])
    assert.equal(cutoffs, 1201)
})

test('Signed exits, raw gas, NaN, ordered stacks, live cells and snapshot presence are literal', () => {
    for (const i of [0, 2, 4, 5, 8, 20]) {
        const input = vectors[i].request
        const o = outcome(input)
        const literal = conclusion(run(raw(input)))
            .split('expected = ')[1]
            .split('\n')[0]
        checkHalt(literal, o)
        for (const wrong of [
            literal.replace(/^O.halted \(I\.[a-z_]+ [0-9]+\)/, 'O.halted (I.of_nat 777)'),
            literal.replace(' ' + o.gasConsumed + ' (I.', ' 1234567 (I.'),
            literal.replace('C.ordinary 0 0', 'C.ordinary 0 1'),
            literal.replace(/B\.(true|false) .+$/, 'B.false (S.some (x, y))'),
            literal.replace(/\[ .+? \] \(C\.ordinary/, '[ V.absent, V.absent ] (C.ordinary')
        ]) {
            assert.notEqual(wrong, literal)
            assert.throws(() => checkHalt(wrong, o), { status: 5 })
        }
    }
})

test('Missing tools and a cutoff never yield a successful proof or fabricate a reference', (t) => {
    const dir = directory(t)
    for (const input of [add, { ...add, fuel: 4 }, { ...add, case: 'different-name' }]) {
        const result = prove(dir, raw(input), absent)
        assert.equal(result.status, 5)
        assert.equal(result.proof, 'inconclusive')
        assert.equal(result.coreRecheck, 'not-run')
        assert.deepEqual(result.proofRoots, [])
        const files = readdirSync(result.bundle)
        assert.equal(files.includes('stop.json'), input.fuel === 4)
        assert.equal(files.includes('observation.json'), input.fuel !== 4)
        assert.equal(files.includes('references.json'), input === add)
        const saved = replay(result.bundle, result.indexSha256)
        assert.equal(saved.proof, 'not-run')
        assert.equal(saved.status, 5)
        assert.equal(saved.comparison, input === add ? 'matched' : 'not-run')
    }
    const candidate = saveRun(dir, raw(add))
    assert.throws(() => verify(candidate.bundle, candidate.indexSha256, absent), { status: 3 })
})

test('A rejected proof keeps its bundle and takes precedence over unusable fresh references', (t) => {
    const dir = directory(t)
    const checker = join(dir, 'refuse')
    writeFileSync(checker, '#!/bin/sh\necho "TypeMismatch: false outcome" >&2\nexit 1\n', { mode: 0o700 })
    const missing = join(dir, 'missing')
    const localPin = identity('local Fift')
    const args = [
        join(root, 'tools/tvm/cli.ts'),
        'prove',
        '--request',
        join(root, 'tvm-model/fixtures/cp0-arith-v1/add42.json'),
        '--antt',
        checker,
        '--core',
        checker,
        '--json'
    ]
    for (const flag of [true, false]) {
        const command = flag ? [...args, '--sources', missing, '--fift-sha256', localPin] : args
        const result = spawnSync(process.execPath, command, {
            cwd: dir,
            encoding: 'utf8',
            env: { PATH: '', ...(flag ? {} : { TVM_SOURCES: missing }) }
        })
        assert.equal(result.status, 3, result.stderr + result.stdout)
        const report = JSON.parse(result.stdout)
        assert.equal(report.status, 3)
        assert.equal(report.proof, 'rejected')
        assert.equal(report.coreRecheck, 'not-run')
        assert.match(report.message, /TypeMismatch/)
        assert.ok(report.referenceMessage)
        assert.equal(report.referenceFailure, 'FRESH_CAPTURE_FAILED')
        assert.equal(report.comparison, 'incomplete')
        assert.equal(report.runners, null)
        const stored = records(report)
        assert.deepEqual(stored['references.json'], pinned(add))
        assert.equal(stored['report.json'].referenceFailure, 'FRESH_CAPTURE_FAILED')
        assert.equal(stored['proof.json'].proof, 'rejected')
        const pin = flag ? localPin : undefined
        const offline = replay(report.bundle, report.indexSha256, pin)
        assert.equal(offline.status, 3)
        assert.equal(offline.proof, 'not-run')
        assert.equal(offline.comparison, 'incomplete')
        const fresh = verify(report.bundle, report.indexSha256, { checker, core: checker }, pin)
        assert.equal(fresh.status, 3)
        assert.equal(fresh.proof, 'rejected')
        assert.equal(fresh.comparison, 'incomplete')
    }
})

test('A failed local capture still requires the exact archived pair', (t) => {
    const dir = directory(t)
    const pin = identity('local Fift')
    const result = prove(dir, raw(add), absent, join(dir, 'missing'), pin)
    const files = records(result)
    const refs = structuredClone(pinned(add)!)
    refs.binaries.fift = pin
    const changed = publish(dir, 'tvm.index.v1', { ...files, 'references.json': refs })
    assert.throws(() => replay(changed.bundle, changed.indexSha256, pin), /Changed pinned capture/)
    const normal = prove(dir, raw(add), absent)
    assert.throws(() => replay(normal.bundle, normal.indexSha256, pin), /Unexpected Fift binary/)
})

test('A failed fresh comparison on a new input cannot supply runner observations', (t) => {
    const dir = directory(t)
    const result = prove(dir, raw({ ...add, case: 'fresh-only' }), absent, join(dir, 'missing'))
    assert.equal(result.status, 5)
    assert.equal(result.proof, 'inconclusive')
    assert.equal(result.comparison, 'incomplete')
    assert.equal(result.runners, null)
    assert.ok(!readdirSync(result.bundle).includes('references.json'))
    const saved = replay(result.bundle, result.indexSha256)
    assert.equal(saved.status, 5)
    assert.equal(saved.comparison, 'incomplete')
})

test('A fresh local Fift build requires its own external pin in the replay arguments', (t) => {
    const dir = directory(t)
    const result = prove(dir, raw(add), absent)
    const saved = records(result)
    const base = pinned(add)!
    const fift = identity('local Fift')
    const refs = { ...base, origin: 'fresh', binaries: { ...base.binaries, fift } }
    const args = ['replay', '--bundle', '<bundle>', '--index-sha256', '<external-sha256>']
    assert.deepEqual(result.replay, [...args, '--json'])
    const files = { ...saved, 'references.json': refs }
    const incomplete = publish(dir, 'tvm.index.v1', files)
    assert.throws(() => replay(incomplete.bundle, incomplete.indexSha256, fift), /report.json/)
    const expected = [...args, '--fift-sha256', '<external-fift-sha256>', '--json']
    const local = publish(dir, 'tvm.index.v1', {
        ...files,
        'report.json': { ...saved['report.json'], replay: expected }
    })
    for (const pin of [undefined, '0'.repeat(64)])
        assert.throws(() => replay(local.bundle, local.indexSha256, pin), /Unexpected Fift binary/)
    const checked = replay(local.bundle, local.indexSha256, fift)
    assert.ok('replay' in checked)
    assert.deepEqual(checked.replay, expected)
    assert.equal(checked.comparison, 'matched')
    assert.equal(checked.proof, 'not-run')
})

test('A complete re-index cannot hide edited evidence, missing captures or a different equal-answer envelope', (t) => {
    const dir = directory(t)
    const result = prove(dir, raw(add), absent)
    const saved = records(result)
    const removed = { ...saved }
    delete removed['references.json']
    const index = 'tvm.index.v1'
    const trace = run(raw(add)).trace
    trace.events[1].before.pc = 0
    for (const changed of [
        substitute(saved, '43'),
        { ...saved, 'request.json': { ...add, codeBocHex: add.codeBocHex.slice(0, -10) + '80158015a0' } },
        { ...saved, 'proof.json': { ...saved['proof.json'], roots: ['TvmConsumer.P01.binding'] } },
        { ...saved, 'proof.json': { ...saved['proof.json'], proof: 'checked', coreRecheck: 'checked' } },
        {
            ...saved,
            'trace.json': trace,
            'proof.json': { ...saved['proof.json'], traceSha256: identity(trace) }
        },
        { ...saved, 'report.json': { ...saved['report.json'], status: 0, proof: 'checked' } },
        { ...saved, 'environment.json': { ...saved['environment.json'], globalVersion: 18 } },
        { ...saved, 'references.json': { ...saved['references.json'], runs: [] } },
        removed
    ]) {
        const forged = publish(dir, index, changed)
        assert.notEqual(forged.indexSha256, result.indexSha256)
        assert.throws(() => replay(forged.bundle, forged.indexSha256), { status: 5 })
    }
    writeFileSync(join(result.bundle, 'Outcome.antt'), 'pub checked : Unit\nchecked = tt\n')
    assert.throws(() => verify(result.bundle, result.indexSha256, absent), /membership/)
})

test('Two references that agree on a forged answer still disagree with the actual candidate', () => {
    const refs = structuredClone(pinned(add)!)
    assert.throws(() => readReferences(refs, [add], '0'.repeat(64)), /Fift binary/)
    const record = refs.runs[0]
    record.lean.stdout = record.lean.stdout.replace('"42"', '"43"')
    record.fift.stdout = record.fift.stdout.replace('int:42', 'int:43')
    assert.throws(() => readReferences(refs, [add]), /pinned capture/)
    refs.origin = 'fresh'
    const result = compareOne(add, readReferences(refs, [add], refs.binaries.fift))
    assert.equal(result.comparison, 'mismatch')
    assert.match(canonical(result.firstDifference), /stack/)
    record.lean.status = null
    record.lean.error = 'timeout'
    assert.equal(compareOne(add, refs).comparison, 'incomplete')
    assert.throws(() => readReferences(refs, [{ ...add, case: 'wrong' }], refs.binaries.fift), /Misbound/)
    assert.equal(pinned({ ...add, fuel: 511 }), undefined)
})

const antt = process.env.RATTLE_TVM_ANTT
const core = process.env.RATTLE_TVM_CORE
if (core) {
    assert.ok(antt)
    const tools = { checker: resolve(antt), core: resolve(core) }
    test('Both kernels check V01, fresh verification reconstructs it, offline replay grants no proof', (t) => {
        const dir = directory(t)
        const result = prove(dir, raw(add), tools)
        assert.equal(result.status, 0, result.message)
        assert.equal(result.proof, 'checked')
        assert.equal(result.coreRecheck, 'checked')
        assert.equal(result.comparison, 'matched')
        for (const name of ['Published.v01', 'Published.v21', 'Outcome.checked'])
            assert.ok(result.proofRoots.includes('TvmConsumer.' + name))
        const previous = process.env.PATH
        let saved
        try {
            process.env.PATH = ''
            saved = replay(result.bundle, result.indexSha256)
        } finally {
            process.env.PATH = previous
        }
        assert.equal(saved.status, 0)
        assert.equal(saved.proof, 'not-run')
        assert.equal(saved.coreRecheck, 'not-run')
        assert.deepEqual('proofRoots' in saved && saved.proofRoots, [])
        const again = verify(result.bundle, result.indexSha256, tools)
        assert.ok('verified' in again && again.verified)
        assert.equal(again.proof, 'checked')
        assert.equal(again.comparison, 'matched')
        const original = records(result)
        const altered = { ...original['proof.json'], coreCheckerSha256: '0'.repeat(64) }
        const other = publish(dir, 'tvm.index.v1', {
            ...original,
            'proof.json': altered,
            'report.json': { ...original['report.json'], proofSha256: identity(altered) }
        })
        assert.throws(() => verify(other.bundle, other.indexSha256, tools), /Different core checker/)
        const files = substitute(original, '43')
        const forged = publish(dir, 'tvm.index.v1', files)
        assert.notEqual(forged.indexSha256, result.indexSha256)
        assert.equal(identity(files['observation.json']), files['proof.json'].outcomeSha256)
        assert.throws(
            () => verify(forged.bundle, forged.indexSha256, tools),
            (e: unknown) =>
                e instanceof CheckFailure &&
                e.status === 3 &&
                e.phase === 'consumer' &&
                e.message.includes('Outcome.antt') &&
                e.message.includes('TypeMismatch')
        )
    })
    test('A checked V01 stays checked when fresh reference setup fails, without a successful comparison', (t) => {
        const dir = directory(t)
        const result = prove(dir, raw(add), tools, join(dir, 'missing'))
        assert.equal(result.status, 5)
        assert.equal(result.proof, 'checked')
        assert.equal(result.coreRecheck, 'checked')
        assert.ok(result.proofRoots.includes('TvmConsumer.Outcome.checked'))
        assert.equal(result.comparison, 'incomplete')
        const offline = replay(result.bundle, result.indexSha256)
        assert.equal(offline.status, 5)
        assert.equal(offline.proof, 'not-run')
        assert.equal(offline.comparison, 'incomplete')
        const checked = verify(result.bundle, result.indexSha256, tools)
        assert.equal(checked.status, 5)
        assert.equal(checked.proof, 'checked')
        assert.equal(checked.coreRecheck, 'checked')
        assert.equal(checked.comparison, 'incomplete')
        assert.ok('verified' in checked && checked.verified === false)

        const files = records(result)
        const report = files['report.json']
        const refs = files['references.json']
        for (const forged of [
            { ...files, 'report.json': { ...report, status: 0, comparison: 'matched' } },
            { ...files, 'report.json': { ...report, referenceFailure: 'unknown' } },
            { ...files, 'references.json': { ...refs, origin: 'fresh' } }
        ]) {
            const changed = publish(dir, 'tvm.index.v1', forged)
            assert.throws(() => replay(changed.bundle, changed.indexSha256), { status: 5 })
        }
    })
    test('A proved pending exception checks a prefix only, even when both kernels succeed', (t) => {
        const dir = directory(t)
        const input = { ...vectors[5].request, fuel: 1 }
        const result = prove(dir, raw(input), tools)
        assert.equal(result.status, 5, result.message)
        assert.equal(result.terminal, 'cutoff')
        assert.equal(result.proof, 'inconclusive')
        assert.equal(result.traceVerification, 'checked')
        assert.equal(result.coreRecheck, 'checked')
        assert.equal(result.comparison, 'not-run')
        assert.equal(replay(result.bundle, result.indexSha256).status, 5)
    })
}
