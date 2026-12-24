import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest, json, readLock, save } from '../../src/proof.ts'
import { type Run } from './failures.ts'

export function pairComposition(report: any, scope: Record<string, Record<string, string>>) {
    assert.equal(report.traceCheck, 'matched')
    const targets =
        'pair-history record-flight ack-flight return-flight completion desk-priority record-priority pair-priority pair-commit'
    const checked =
        report.modelProof === 'proved' &&
        report.stages.prove === 'completed' &&
        ['Desk', 'Totals'].every((name) => {
            const role = name.toLowerCase()
            return (
                report.obligations[role]?.includes('S1') &&
                scope[name]?.S1 === 'model::' + role + ' ' + targets
            )
        })
    return checked ? 'model-proved' : 'trace-only'
}

// Each edit changes a definition while keeping the registered statement intact
export function proofControls(project: string, run: Run, original: any) {
    const v = join(project, 'verification')
    const name = 'model/specs/Lib.antt'
    const spec = join(v, name)
    const model = join(v, 'model/src/lib.rt')
    const lock = join(v, 'toolchain.lock.json')
    const saved = [spec, model, lock].map((path) => [path, readFileSync(path, 'utf8')] as const)
    const results: string[] = []
    function edit(path: string, before: string, after: string) {
        const text = readFileSync(path, 'utf8')
        assert.equal(text.split(before).length, 2, before)
        writeFileSync(path, text.replace(before, after))
    }
    function reject(goal: string, change: () => void) {
        try {
            change()
            assert.equal(run(project, ['prove'], 3).error.code, 'LOCK_DRIFT')
            const reviewed = readLock(lock)
            reviewed.definitions[name] = digest(spec)
            save(lock, reviewed)
            const rejected = run(project, ['prove'], 3)
            assert.equal(rejected.modelProof, 'rejected')
            assert.equal(rejected.error.code, 'PROOF_REJECTED')
            assert.equal(rejected.error.goal, goal)
            assert.equal(rejected.error.kind, 'theorem')
            assert.equal(rejected.error.module, 'model')
            assert.equal(rejected.error.definition, goal)
            results.push(goal)
        } finally {
            for (const [path, text] of saved) writeFileSync(path, text)
        }
        const clean = run(project, ['check'])
        assert.equal(clean.modelProof, 'proved')
        assert.equal(clean.model.hash, original.model.hash)
        assert.equal(clean.observations, original.observations)
    }
    reject('ack-message', () => {
        for (const path of [spec, model])
            edit(path, '(sent, 2, 0, false, 50000000, q)', '(sent, 2, 0, true, 50000000, q)')
    })
    reject('record-priority', () => {
        edit(
            spec,
            '(validRecord slot op on np nn) post',
            '(validRecord slot op on np nn) (cond (eqb q 6) (reject 405) post)'
        )
        edit(model, 'else if p < op || n < on', 'else if q == 6 || p < op || n < on')
    })
    reject('completion', () => {
        edit(spec, 'remaining (reply _ _) = 1', 'remaining (reply _ _) = 99')
    })
    return results
}

export function sixthShift(project: string, run: Run, play: string[]) {
    const test = join(project, 'tests/settlement.test.tolk')
    const manifest = join(project, 'rattle-tolk.json')
    const source = readFileSync(test, 'utf8')
    const config = readFileSync(manifest, 'utf8')
    const m = json(manifest)
    m.cases[0].roots.push({
        from: 'issuer',
        to: 'desk',
        type: 'Shift',
        args: ['6', '0', false, '254'],
        valueNano: '500000000',
        bounce: false
    })
    try {
        save(manifest, m)
        writeFileSync(
            test,
            source.slice(0, source.lastIndexOf('}')) +
                '    desk.sendShift(issuer, 6, 0, false, 254, { value: grams("0.5") });\n}\n'
        )
        const result = run(project, ['test'])
        assert.deepEqual(result.coverage['public-pair'], { steps: 20, transactions: 23 })
        assert.deepEqual(run(project, play).coverage, result.coverage)
        return result.coverage['public-pair']
    } finally {
        writeFileSync(test, source)
        writeFileSync(manifest, config)
    }
}
