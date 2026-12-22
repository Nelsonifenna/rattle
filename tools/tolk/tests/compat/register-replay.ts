import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
    cpSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmdirSync,
    rmSync,
    writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { bundle } from '../../src/evidence.ts'
import { editEvidence } from './replay.ts'
import { files, modelKey, readLock } from '../../src/proof.ts'
import { type Run } from './failures.ts'
import { prependRootFields } from './json.ts'

const body = 'model/src/lib.rt'
const lock = 'toolchain.lock.json'

// The driver asks Bazel for its version after taking the private snapshot
export function checkRegister(project: string, run: Run) {
    const tools = mkdtempSync(join(project, '../edit during check '))
    const path = join(project, 'verification', body)
    const original = readFileSync(path)
    writeFileSync(
        join(tools, 'bazel'),
        `#!/bin/sh
set -eu
if [ "$1" = --version ]; then
    printf '\n// Changed during the build\n' >> "$REGISTER_MODEL"
fi
exec "$PINNED_BAZEL" "$@"
`,
        { mode: 0o700 }
    )
    try {
        const report = run(project, ['check'], 0, {
            ...process.env,
            PATH: tools + ':' + process.env.PATH,
            REGISTER_MODEL: path,
            PINNED_BAZEL: execFileSync('which', ['bazel'], { encoding: 'utf8' }).trim()
        })
        assert.notDeepEqual(readFileSync(path), original)
        const dir = join(project, '.rattle-tolk/runs', report.runId)
        const v = join(dir, 'verification')
        const names = files(v, [lock])
        const pin = readLock(join(v, lock))
        assert.deepEqual(names, Object.keys(pin.definitions).sort())
        assert.deepEqual(readFileSync(join(v, body)), original)
        assert.equal(modelKey(v, names, pin), report.model.key)
        const r = run(project, ['replay', join(dir, 'bundle.json'), '--case', 'public-register'], 0)
        assert.equal(r.traceCheck, 'matched')
        return report
    } finally {
        writeFileSync(path, original)
        rmSync(tools, { recursive: true, force: true })
    }
}

export function registerReplay(project: string, run: Run, report: any) {
    const dir = mkdtempSync(join(project, '../register replay '))
    cpSync(join(project, '.rattle-tolk/runs', report.runId), dir, { recursive: true })
    const index = join(dir, 'bundle.json')
    const replay = (code: number) => run(project, ['replay', index, '--case', 'public-register'], code)
    function restore() {
        const r = replay(report.error ? 4 : 0)
        assert.equal(r.traceCheck, report.traceCheck)
        assert.deepEqual(r.error, report.error)
        assert.deepEqual(r.versions, report.versions)
        assert.equal(r.sources, report.sources)
        if (!report.error) assert.deepEqual(r.coverage['public-register'], { steps: 6, transactions: 8 })
    }
    function edit(name: string, mutate?: (s: string) => string) {
        editEvidence(dir, name, mutate, () => assert.equal(replay(5).error.code, 'BUNDLE_INTEGRITY', name))
        restore()
    }
    function changeReport(change: (r: any) => void) {
        edit('report.json', (text) => {
            const r = JSON.parse(text)
            change(r)
            return JSON.stringify(r)
        })
    }
    restore()
    if (!report.error) {
        const junit = 'build/junit/' + readdirSync(join(dir, 'build/junit')).find((f) => f.endsWith('.xml'))
        for (const name of [
            junit,
            'build/traces/contracts/Register.json',
            'build/Register.json',
            'build/abi/Register.json',
            'build/boc/Register.boc',
            'build/traces/test_public_register_trace.json'
        ]) {
            editEvidence(dir, name, undefined, () => {
                if (name === junit) rmdirSync(join(dir, 'build/junit'))
                try {
                    const r = replay(5)
                    assert.deepEqual(r.coverage, {})
                    assert.deepEqual(r.coverageOrder, [])
                    assert(!JSON.stringify(r.error).includes(dir))
                    if (name.endsWith('_trace.json')) {
                        assert.equal(r.error.code, 'TRACE_CASE')
                        assert.equal(r.case, 'public-register')
                    } else {
                        const path = name === junit ? 'build/junit' : name
                        assert.equal(r.error.code, 'TRACE_MISSING')
                        assert.equal(r.error.path, path)
                        assert.equal(r.error.message, 'Missing ' + path)
                    }
                } finally {
                    if (name === junit) mkdirSync(join(dir, 'build/junit'))
                }
            })
            restore()
        }
        for (const [before, after] of [
            ['<testcase ', '<testcase status="notrun" result="suppressed" '],
            ['failures="0"', 'failures="1"'],
            ['errors="0"', 'errors="1"'],
            ['disabled="0"', 'disabled="1"'],
            ['name="test-results" tests="1"', 'name="test-results" tests="2"']
        ]) {
            editEvidence(
                dir,
                junit,
                (s) => s.replaceAll(before, after),
                () => {
                    const r = replay(5)
                    assert.equal(r.error.code, 'JUNIT_INVALID')
                    assert.deepEqual(r.coverage, {})
                }
            )
            restore()
        }
        editEvidence(
            dir,
            'build/traces/test_public_register_trace.json',
            (s) => prependRootFields(s, '"skipped_traces_count":1,"skipped_traces_count":0'),
            () => {
                const r = replay(5)
                assert.equal(r.error.code, 'TRACE_INVALID')
                assert.deepEqual(r.coverage, {})
            }
        )
        restore()
        for (const missing of [true, false]) {
            editEvidence(
                dir,
                junit,
                (s) =>
                    (missing ? s.replace('test public register', 'test unrelated') : s)
                        .replaceAll('failures="0"', 'failures="1"')
                        .replace('</testcase>', '<failure>Expected 1</failure></testcase>'),
                () => {
                    const r = replay(missing ? 5 : 1)
                    assert.equal(r.error.code, missing ? 'JUNIT_CASE' : 'ACTON_ASSERTION')
                    assert.deepEqual(r.coverage, {})
                    if (missing) {
                        assert.equal(r.case, 'public-register')
                        assert.deepEqual(r.error.failures, ['test unrelated'])
                    }
                }
            )
            restore()
        }
        for (const tool of ['acton', 'tolk', 'bazel', 'node'])
            changeReport((r) => (r.versions[tool] = tool === 'node' ? 'v25.0.0' : '9.9.9'))
        changeReport((r) => (r.sources = '0'.repeat(64)))
        changeReport((r) => (r.command = r.command === 'check' ? 'test' : 'check'))
    }
    changeReport((r) => (r.status = report.error ? 'pass' : 'fail'))
    changeReport((r) => (r.stages.compare = report.error ? 'completed' : 'failed'))
    changeReport((r) => (r.stages.prove = report.command === 'check' ? 'skipped' : 'completed'))
    changeReport((r) => (r.traceCheck = 'incomplete'))
    if (report.error) {
        assert.equal(report.lt, '4000000')
        assert.equal(report.error.expected, '1')
        assert.equal(report.error.actual, '0')
        changeReport((r) => (r.case = 'unrelated'))
        changeReport((r) => (r.instance = 'totals'))
        changeReport((r) => (r.lt = '999999999'))
        changeReport((r) => (r.traceIndex += 1))
        changeReport((r) => (r.causalPath[0].lt = '999999999'))
        changeReport((r) => (r.error.path = '/totals/none'))
        changeReport((r) => (r.error.expected = '999'))
        changeReport((r) => (r.error.actual = '999'))
        changeReport((r) => (r.error.code = 'ACTION_MISMATCH'))
    }
    edit('verification/model/proofs/Lib.antt')
    edit('verification/' + body, (s) => s.replace('p == 0 || n == 0', 'p == 0 && n == 0'))
    if (!report.error) {
        const cache = join('.rattle-tolk/models', report.model.key)
        cpSync(join(project, cache), join(dir, cache), { recursive: true })
        rmSync(index)
        bundle(dir, report)
        const nested = run(dir, ['replay', index, '--case', 'public-register'], 5)
        assert.equal(nested.error.code, 'BUNDLE_INTEGRITY')
    }
    rmSync(dir, { recursive: true, force: true })
}
