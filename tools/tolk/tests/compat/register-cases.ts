import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { json, save } from '../../src/proof.ts'
import { editEvidence } from './replay.ts'
import type { Run } from './failures.ts'

export function registerCases(source: string, run: Run) {
    const project = mkdtempSync(join(source, '../register cases '))
    try {
        cpSync(source, project, { recursive: true, filter: (path) => !path.endsWith('/.rattle-tolk/runs') })
        const manifest = join(project, 'rattle-tolk.json')
        const test = join(project, 'tests/register.test.tolk')
        const original = readFileSync(test, 'utf8')
        const start = original.indexOf('get fun')
        assert(start > 0)
        const scenario = (name: string) => original.slice(start).replace('test public register', name)
        const config = json(manifest)
        const item = config.cases[0]
        const dir = (r: any) => join(project, '.rattle-tolk/runs', r.runId)
        const play = (r: any, id: string, exit = 0) =>
            run(project, ['replay', join(dir(r), 'bundle.json'), '--case', id], exit)
        const report = (r: any, edit: (copy: any) => void, check: () => void) =>
            editEvidence(
                dir(r),
                'report.json',
                (text) => {
                    const copy = JSON.parse(text)
                    edit(copy)
                    return JSON.stringify(copy)
                },
                check
            )

        const failing = '\nget fun `test extra`() { expect(1).toEqual(2); }\n'
        writeFileSync(test, original + failing)
        assert.equal(run(project, ['test'], 1).error.code, 'ACTON_ASSERTION')
        writeFileSync(test, original.replace(item.test, 'test renamed register') + failing)
        const missing = run(project, ['test'], 5)
        assert.equal(missing.case, item.id)
        assert.equal(missing.error.code, 'JUNIT_CASE')
        assert.equal(missing.error.status, 1)
        assert.deepEqual(missing.error.failures, ['test extra'])
        assert.deepEqual(missing.coverageOrder, [])
        assert(!readdirSync(dir(missing)).includes('bundle.json'))
        assert.equal(missing.replay, undefined)
        writeFileSync(test, original)
        assert.deepEqual(run(project, ['test']).coverage[item.id], { steps: 6, transactions: 8 })

        const extra = structuredClone(config)
        delete extra.cases[0].roots[0].valueNano
        save(manifest, extra)
        writeFileSync(test, original + '\n' + scenario('test extra register'))
        const extended = run(project, ['test'])
        const clean = () => {
            const r = play(extended, item.id)
            assert.deepEqual(r.uncheckedAmounts, ['public-register/roots/0'])
            assert.deepEqual(r.additionalTests, [
                { test: 'test extra register', passed: true, modelCovered: false }
            ])
        }
        const reject = () => assert.equal(play(extended, item.id, 5).error.code, 'BUNDLE_INTEGRITY')
        clean()
        for (const edit of [
            (r: any) => (r.uncheckedAmounts = []),
            (r: any) => (r.additionalTests = []),
            (r: any) => (r.additionalTests[0].passed = false),
            (r: any) => (r.additionalTests[0].modelCovered = true)
        ]) {
            report(extended, edit, reject)
            clean()
        }
        const junit = join(dir(extended), 'build/junit')
        const xml = readdirSync(junit).find((f) => f.endsWith('.xml'))!
        editEvidence(
            dir(extended),
            'build/junit/' + xml,
            (text) =>
                text
                    .replace(/<testcase name="test extra register"[^>]*>[\s\S]*?<\/testcase>/, '')
                    .replaceAll('tests="2"', 'tests="1"'),
            reject
        )
        clean()

        const history = (ids: string[], shortFirst = false) => {
            const cases = ids.map((id) => ({ ...item, id, test: 'test register ' + id }))
            if (shortFirst) cases[0].roots = item.roots.slice(0, 1)
            save(manifest, { ...config, cases })
            const bodies = cases.map((c, i) => {
                const body = scenario(c.test)
                return shortFirst && !i ? body.replace(/^ +book\.sendShift\(issuer, [2-5],.*\n/gm, '') : body
            })
            writeFileSync(test, original.slice(0, start) + bodies.join('\n'))
        }
        const rejectAll = (r: any, ids: string[], changed?: string) => {
            for (const id of ids) {
                const failed = play(r, id, 5)
                assert.equal(failed.error.code, 'BUNDLE_INTEGRITY')
                assert.equal(failed.case, changed)
                assert.deepEqual(failed.coverage, {})
            }
        }
        const numeric = ['10', '2', '1']
        history(numeric)
        const full = run(project, ['test'])
        assert.deepEqual(full.coverageOrder, numeric)
        assert(full.replay.endsWith('--case 10'))
        for (const edit of [
            (r: any) => {
                r.coverage['10'].steps++
                r.coverage['2'].steps++
            },
            (r: any) => delete r.coverage['10'],
            (r: any) => r.coverageOrder.reverse()
        ]) {
            report(full, edit, () => rejectAll(full, numeric, '10'))
            assert.deepEqual(play(full, '10').coverageOrder, ['10'])
        }
        report(
            full,
            (r) => (r.coverage.ghost = r.coverage['1']),
            () => rejectAll(full, numeric, 'ghost')
        )
        const ids = ['first', 'second', 'third']
        history(ids, true)
        const contract = join(project, 'contracts/Register.tolk')
        const text = readFileSync(contract, 'utf8')
        writeFileSync(contract, text.replace('s.N = totalN;', 's.N = 0;'))
        const partial = run(project, ['test'], 4)
        const restored = () => {
            assert.deepEqual(play(partial, 'first').coverageOrder, ['first'])
            const bad = play(partial, 'second', 4)
            assert.equal(bad.error.path, '/book/N')
            assert.equal(bad.error.expected, '1')
            assert.equal(bad.error.actual, '0')
            assert.equal(play(partial, 'third', 2).error.code, 'CASE_NOT_COMPARED')
        }
        restored()
        report(
            partial,
            (r) => (r.coverage.third = { transactions: 8, steps: 6 }),
            () => rejectAll(partial, ids, 'third')
        )
        restored()
        report(
            partial,
            (r) => r.uncheckedAmounts.push('third/roots/0'),
            () => rejectAll(partial, ids)
        )
        restored()
        writeFileSync(contract, text)
        const all = run(project, ['test'])
        report(
            all,
            (r) => (r.coverage = Object.fromEntries(Object.entries(r.coverage).reverse())),
            () => rejectAll(all, ids, 'first')
        )
        assert.equal(play(all, 'third').traceCheck, 'matched')
    } finally {
        rmSync(project, { recursive: true, force: true })
    }
}
