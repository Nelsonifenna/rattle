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
    } finally {
        rmSync(project, { recursive: true, force: true })
    }
}
