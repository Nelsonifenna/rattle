import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { canonical } from '../../src/abi.ts'
import { digest, sha, json, save } from '../../src/proof.ts'
import { type Run } from './failures.ts'
import { prependRootFields } from './json.ts'

// Update only the inventory row so replay has to check the evidence itself
export function editEvidence(
    dir: string,
    name: string,
    change: ((text: string) => string) | undefined,
    check: () => void
) {
    const index = join(dir, 'bundle.json')
    const path = join(dir, name)
    const original = readFileSync(index)
    const saved = readFileSync(path)
    const b = json(index)
    const row = b.inventory.findIndex((x: any) => x.path === name)
    assert(row >= 0)
    try {
        if (change) {
            const text = saved.toString('utf8')
            const changed = change(text)
            assert.notEqual(changed, text)
            writeFileSync(path, changed)
            Object.assign(b.inventory[row], { size: Buffer.byteLength(changed), sha256: digest(path) })
        } else {
            rmSync(path)
            b.inventory.splice(row, 1)
        }
        save(index, b)
        check()
    } finally {
        writeFileSync(path, saved)
        writeFileSync(index, original)
    }
}

export function replayBundleControls(project: string, run: Run, exit: number) {
    const dir = mkdtempSync(join(tmpdir(), 'replay controls '))
    cpSync(realpathSync(join(project, '.rattle-tolk/runs/latest')), dir, { recursive: true })
    const index = join(dir, 'bundle.json')
    const original = readFileSync(index)
    const proof = json(join(dir, 'report.json')).modelProof
    const check = (code: number) => run(project, ['replay', index, '--case', 'single'], code)
    function restored() {
        const r = check(exit)
        assert.equal(r.modelProof, proof)
        assert.equal(r.traceCheck, exit ? 'mismatch' : 'matched')
        if (exit) assert.equal(r.error.path, '/c/last')
    }
    restored()
    const pinned = ['replay', index, '--case', 'single', '--bundle-sha256', sha(original)]
    assert.equal(run(project, pinned, exit).traceCheck, exit ? 'mismatch' : 'matched')
    if (exit) {
        const path = join(dir, 'report.json')
        const saved = readFileSync(path)
        const report = json(path)
        for (const key of [
            'traceIndex',
            'lt',
            'instance',
            'message',
            'causalPath',
            'lastMatchingStep',
            'uncheckedSuffix',
            'shortestFailingPrefix',
            'fullTrace'
        ])
            delete report[key]
        report.traceCheck = 'incomplete'
        report.error = {
            code: 'ORACLE_EXIT',
            stage: 'compare',
            message: 'Oracle invocation failed',
            status: 1,
            signal: null
        }
        save(path, report)
        const b = json(index)
        const row = b.inventory.find((x: any) => x.path === 'report.json')
        row.size = readFileSync(path).length
        row.sha256 = digest(path)
        b.interruption = sha(canonical([report.case, report.error]))
        save(index, b)
        assert.equal(check(5).interruptionSource, 'saved')
        assert.equal(run(project, pinned, 5).error.code, 'BUNDLE_INTEGRITY')
        writeFileSync(path, saved)
        writeFileSync(index, original)
        restored()
    }
    const outcomes: Record<string, string> = {}
    function reject(label: string, expected = 'BUNDLE_INTEGRITY') {
        const data = check(5)
        assert.equal(data.error.code, expected, label)
        if (label === 'caseSteps' && !exit) assert.equal(data.case, 'single')
        assert.notEqual(data.traceCheck, 'mismatch')
        outcomes[label] = data.error.code
    }
    if (!exit) {
        for (const [label, edit] of Object.entries({
            parameters: (b: any): unknown => delete b.parameters,
            seed: (b: any): unknown => (b.parameters.fuzzSeed = 7),
            unknown: (b: any): unknown => (b.extra = true),
            model: (b: any): unknown => (b.model.key = '0'.repeat(64)),
            revision: (b: any): unknown => (b.revision = '0'.repeat(40)),
            report: (b: any): unknown => (b.runId = 'unrelated'),
            duplicatePath: (b: any): unknown => b.inventory.push(b.inventory[0])
        })) {
            const b = json(index)
            edit(b)
            save(index, b)
            reject(label)
            writeFileSync(index, original)
            restored()
        }
        writeFileSync(index, prependRootFields(original.toString(), '"schema":1'))
        reject('duplicateKey')
        writeFileSync(index, original)
        restored()
    }

    function inconsistent(
        label: string,
        name: string,
        edit: (text: string) => string,
        expected = 'BUNDLE_INTEGRITY'
    ) {
        editEvidence(dir, name, edit, () => reject(label, expected))
        restored()
    }
    inconsistent('proofStatus', 'report.json', (s) => {
        const r = JSON.parse(s)
        r.modelProof = proof === 'proved' ? 'unproved' : 'proved'
        return JSON.stringify(r)
    })
    inconsistent('caseSteps', 'report.json', (s) => {
        const r = JSON.parse(s)
        r.coverage.single = { transactions: 4, steps: 123 }
        return JSON.stringify(r)
    })
    for (const field of ['assumptions', 'unchecked'])
        inconsistent(field, 'report.json', (s) => JSON.stringify({ ...JSON.parse(s), [field]: [] }))
    inconsistent('initialState', 'rattle-tolk.json', (s) => {
        const m = JSON.parse(s)
        m.cases[0].initial.c.n = '5'
        return JSON.stringify(m)
    })
    inconsistent('rootValue', 'rattle-tolk.json', (s) => {
        const m = JSON.parse(s)
        delete m.cases[0].roots[1].valueNano
        return JSON.stringify(m)
    })
    inconsistent('observationsDigest', 'report.json', (s) =>
        s.replace(JSON.parse(s).observations, '0'.repeat(64))
    )
    inconsistent('observations', 'observations.json', () => '[]')
    changedTime(project, run, 'single', exit)
    const lock = 'verification/toolchain.lock.json'
    inconsistent('reportIdentity', 'report.json', (s) => {
        const r = JSON.parse(s)
        r.model.revision = '0'.repeat(40)
        return JSON.stringify(r)
    })
    inconsistent('reportCode', 'report.json', (s) => s.replace(JSON.parse(s).code.Counter, '0'.repeat(64)))
    inconsistent('compiler', lock, (s) => s.replace(JSON.parse(s).compiler, '0'.repeat(64)))
    inconsistent('duplicateSchema', lock, (s) => prependRootFields(s, '"schema":999'))
    inconsistent('duplicateDefinition', lock, (s) =>
        s.replace('"definitions": {', '"definitions": {"BUILD.bazel":"",')
    )
    for (const id of ['single', 'relay_bounce']) {
        const name = `build/traces/test_${id}_trace.json`
        inconsistent(
            'truncated-' + id,
            name,
            (s) => {
                const trace = JSON.parse(s)
                trace.traces.pop()
                return JSON.stringify(trace)
            },
            'TRACE_INCOMPLETE'
        )
    }
    return outcomes
}

export function partialReplay(project: string, run: Run, report: any) {
    const dir = mkdtempSync(join(tmpdir(), 'partial replay '))
    cpSync(join(project, '.rattle-tolk/runs', report.runId), dir, { recursive: true })
    const index = join(dir, 'bundle.json')
    const replay = (id: string, exit: number) => run(project, ['replay', index, '--case', id], exit)
    try {
        for (const change of [
            (r: any) => (r.coverage.single.steps = 123),
            (r: any) => (r.coverage = {}),
            (r: any) => (r.modelProof = 'proved'),
            (r: any) => (r.error.path = '/r/actions/0/bounce')
        ]) {
            editEvidence(
                dir,
                'report.json',
                (text) => {
                    const r = JSON.parse(text)
                    change(r)
                    return JSON.stringify(r)
                },
                () => {
                    for (const id of ['single', 'relay-ok'])
                        assert.equal(replay(id, 5).error.code, 'BUNDLE_INTEGRITY')
                }
            )
            assert.equal(replay('single', 0).modelProof, 'unproved')
            assert.deepEqual(replay('relay-ok', 4).error, report.error)
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

export function changedTime(project: string, run: Run, id: string, exit = 0) {
    const dir = mkdtempSync(join(tmpdir(), 'changed time '))
    const original = realpathSync(join(project, '.rattle-tolk/runs/latest'))
    cpSync(original, dir, { recursive: true })
    const index = join(dir, 'bundle.json')
    const b = json(index)
    const rows = json(join(dir, 'observations.json'))
    rows[0][0].lt = String(BigInt(rows[0][0].lt) + 1n)
    const report = json(join(dir, 'report.json'))
    report.observations = sha(canonical(rows))
    for (const [name, data] of Object.entries({ 'observations.json': rows, 'report.json': report })) {
        const path = join(dir, name)
        save(path, data)
        Object.assign(
            b.inventory.find((x: any) => x.path === name),
            {
                size: readFileSync(path).length,
                sha256: digest(path)
            }
        )
    }
    save(index, b)
    const r = run(project, ['replay', index, '--case', id], 5)
    assert.equal(r.error.code, 'BUNDLE_INTEGRITY')
    assert.notEqual(r.traceCheck, 'mismatch')
    run(project, ['replay', join(original, 'bundle.json'), '--case', id], exit)
}
