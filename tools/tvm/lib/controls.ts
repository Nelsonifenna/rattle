import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { batch } from './batch.ts'
import { replay, saveRun } from './bundle.ts'
import { checkConsumer, CheckFailure, missingMount, refusals, sources, stage } from './consumer.ts'
import { conclusion } from './conclusion.ts'
import { Failure, hash, identity, parse, requireEvidence } from './data.ts'
import { openBundle, publish } from './files.ts'
import { prove, verify, type Checkers } from './proof.ts'
import { request } from './profile.ts'
import { derivation } from './rules.ts'
import { run } from './run.ts'
import { vectors } from './vectors.ts'

type Control = {
    id: string
    stage: 'request' | 'consumer' | 'replay' | 'run'
    inputSha256: string
    status: 2 | 3 | 4 | 5
    reason: string
}
const encode = (input: unknown) => Buffer.from(JSON.stringify(input))
const v01 = vectors[0].request
const prefix = encode({ ...v01, fuel: 4 })
const wire = (code: string) =>
    'b5ee9c720101010100' + Buffer.from([code.length / 2 + 2, 0, 0, code.length]).toString('hex') + code

export function dataControls(): Control[] {
    const controls: Control[] = []
    function invalid(id: string, raw: Buffer, reason: string) {
        try {
            request(raw)
        } catch (e) {
            if (!(e instanceof Failure && e.status === 2 && e.code === reason)) throw e
            controls.push({ id, stage: 'request', inputSha256: hash(raw), status: e.status, reason })
            return
        }
        throw new Failure(4, 'CONTROL_ACCEPTED', 'Accepted invalid request ' + id)
    }
    const change = (codeBocHex: string) => encode({ ...v01, codeBocHex })
    invalid('duplicate-key', Buffer.from('{"fuel":512,' + JSON.stringify(v01).slice(1)), 'INVALID_REQUEST')
    invalid('wrong-profile', encode({ ...v01, profile: 'cp0-getter-v1' }), 'UNSUPPORTED_PROFILE')
    invalid('truncated-immediate', change(wire('80')), 'UNSUPPORTED_PROFILE')
    invalid('excess-trailer', change(v01.codeBocHex + '00'), 'INVALID_REQUEST')
    invalid('outside-profile', change(wire('00')), 'UNSUPPORTED_PROFILE')
    invalid('second-root', change('b5ee9c72010102020004000100000000'), 'UNSUPPORTED_PROFILE')
    const scratch = mkdtempSync(join(tmpdir(), 'tvm-control-'))
    try {
        const saved = saveRun(scratch, prefix)
        const result = replay(saved.bundle, saved.indexSha256)
        requireEvidence(
            result.status === 5 &&
                'stop' in saved &&
                saved.stop.code === 'FUEL_EXHAUSTED' &&
                saved.steps === 4 &&
                !('observation' in saved),
            'Expected a pre-quit cutoff'
        )
        controls.push({
            id: 'cutoff',
            stage: 'run',
            inputSha256: hash(prefix),
            status: 5,
            reason: 'FUEL_EXHAUSTED'
        })
        const stale = '0'.repeat(64)
        try {
            replay(saved.bundle, stale)
        } catch (e) {
            if (!(e instanceof Failure && e.status === 5 && e.message === 'Bundle index digest')) throw e
            controls.push({
                id: 'stale-digest',
                stage: 'replay',
                inputSha256: identity([saved.indexSha256, stale]),
                status: 5,
                reason: e.code
            })
            return controls
        }
        throw new Failure(4, 'CONTROL_ACCEPTED', 'Accepted stale bundle digest')
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
}

export function statements() {
    const inputs = [0, 2, 4, 20].map((i) => vectors[i].request)
    const good: Record<string, string> = {
        ...batch(inputs),
        ...derivation(prefix).generated,
        Outcome: conclusion(run(prefix))
    }
    const bad: Record<string, string> = {}
    const controls: Control[] = []
    function mutate(id: string, source: string, original: string, replacement: string) {
        const name =
            'Bad' +
            id
                .split('-')
                .map((x) => x[0].toUpperCase() + x.slice(1))
                .join('')
        const changed = source.replace(original, replacement)
        requireEvidence(source !== changed && !Object.hasOwn(bad, name), 'Inactive control ' + id)
        bad[name] = changed
        controls.push({
            id,
            stage: 'consumer',
            inputSha256: hash(changed),
            status: 3,
            reason: 'TypeMismatch'
        })
    }
    const outcome = good.Outcome0
    mutate('add-result', outcome, 'I.of_nat 42', 'I.of_nat 43')
    mutate('scaled-result', good.Outcome3, 'I.of_nat 317', 'I.of_nat 318')
    mutate('gas', outcome, '75 (I.of_nat 999925)', '74 (I.of_nat 999926)')
    mutate(
        'stack-order',
        good.Outcome1,
        'V.integer (I.neg_succ 4), V.integer (I.of_nat 10)',
        'V.integer (I.of_nat 10), V.integer (I.neg_succ 4)'
    )
    mutate(
        'commit-on-failure',
        good.Outcome2,
        'B.false S.none',
        'B.true (S.some ((C.ordinary 0 0 []), (C.ordinary 0 0 [])))'
    )
    mutate('raw-exit', good.Outcome2, 'O.halted (I.of_nat 13)', 'O.halted (I.neg_succ 13)')
    mutate(
        'missing-commit',
        outcome,
        'B.true (S.some ((C.ordinary 0 0 []), (C.ordinary 0 0 [])))',
        'B.false S.none'
    )
    mutate('disconnected', good.Execution0, 'P.running 32 52', 'P.running 24 52')
    mutate(
        'missing-event',
        'from native.List use drop\n' + outcome,
        'E.moves expected',
        '(drop 1 E.moves) expected'
    )
    // Change only the input in the conclusion. 21 + 21 still leaves
    // 42 after 75 gas, but the original derivation is indexed by 20 + 22.
    const literal = (code: string) => '[ ' + [...Buffer.from(wire(code), 'hex')].join(', ') + ' ]'
    mutate('opcode', outcome, 'L.input E.initial', literal('80148016a1') + ' E.initial')
    mutate('equal-answer', outcome, 'L.input E.initial', literal('80158015a0') + ' E.initial')
    const expected = (source: string) => source.split('\n').find((line) => line.startsWith('expected = '))!
    mutate('cutoff-as-halt', good.Outcome, expected(good.Outcome), expected(outcome))
    return { good, bad, controls }
}

function plan() {
    const checks = dataControls()
    const { files } = sources([])
    const { good, bad, controls } = statements()
    const missing = new Map([...files].filter(([path]) => !path.startsWith('antt/lib/native/')))
    const library: Control = {
        id: 'missing-library',
        stage: 'consumer',
        inputSha256: identity([...missing.keys()].sort()),
        status: 5,
        reason: 'MISSING_NATIVE_MOUNT'
    }
    const falseObservation = { ...run(encode(v01)).outcome, stack: [{ int: '43' }] }
    const rewritten: Control = {
        id: 'reindexed-result',
        stage: 'consumer',
        inputSha256: identity(falseObservation),
        status: 3,
        reason: 'TypeMismatch'
    }
    const report = { schema: 'tvm.controls.v1', controls: [...checks, ...controls, library, rewritten] }
    return { files, good, bad, missing, report, falseObservation }
}

export function expectedControls() {
    return plan().report
}

export function checkControls(tools: Checkers) {
    const { checker } = tools
    const { files, good, bad, missing, report, falseObservation } = plan()
    stage(files, good, (dir, audit) => {
        try {
            checkConsumer(dir, checker, Object.keys(good))
        } finally {
            audit('consumer')
        }
    })
    stage(files, { ...good, ...bad }, (dir, audit) => {
        try {
            refusals(dir, checker, Object.keys(bad))
        } finally {
            audit('consumer')
        }
    })
    stage(missing, {}, (dir, audit) => {
        try {
            missingMount(dir, checker)
        } finally {
            audit('consumer')
        }
    })
    // Rewrite the result, proof and report together. Verification must
    // reach the false statement even with a new, valid external digest.
    const scratch = mkdtempSync(join(tmpdir(), 'tvm-false-'))
    try {
        const result = prove(scratch, encode(v01), tools)
        requireEvidence(result.status === 0 && result.comparison === 'matched', 'V01 positive control failed')
        const { expected, records } = openBundle(result.bundle, result.indexSha256)
        const saved = Object.fromEntries(expected.map((name, i) => [name, parse(records[i])])) as Record<
            string,
            Record<string, unknown>
        >
        const proof = { ...saved['proof.json'], outcomeSha256: identity(falseObservation) }
        const forged = publish(scratch, 'tvm.index.v1', {
            ...saved,
            'observation.json': falseObservation,
            'proof.json': proof,
            'report.json': { ...saved['report.json'], proofSha256: identity(proof) }
        })
        requireEvidence(forged.indexSha256 !== result.indexSha256, 'Inactive false observation')
        try {
            verify(forged.bundle, forged.indexSha256, tools)
        } catch (error) {
            if (
                error instanceof CheckFailure &&
                error.status === 3 &&
                error.phase === 'consumer' &&
                /src\/Outcome\.antt:.*TypeMismatch/.test(error.message)
            )
                return report
            throw error
        }
        throw new Failure(4, 'CONTROL_ACCEPTED', 'Accepted a re-indexed false conclusion')
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
}
