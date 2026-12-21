import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json, save } from '../../src/proof.ts'

export type Run = (cwd: string, args: string[], exit?: number, env?: NodeJS.ProcessEnv) => any
export function failureControls(pair: string, run: Run) {
    const tools = mkdtempSync(join(tmpdir(), 'tool errors '))
    const env = { ...process.env, PATH: tools + ':' + process.env.PATH }
    const outcomes: Record<string, unknown> = {}
    function check(name: string, r: any, code: string, stage: string) {
        assert.equal(r.error.code, code)
        assert.equal(r.error.stage, stage)
        assert.notEqual(r.modelProof, 'rejected')
        outcomes[name] = { code, stage, status: r.error.status, signal: r.error.signal }
    }
    const restored = () => assert.equal(run(pair, ['test']).traceCheck, 'matched')
    restored()
    for (const [name, script, code] of [
        ['version', 'echo "bazel 8.0.0"', 'BAZEL_VERSION'],
        ['timeout', 'exec sleep 30', 'RESOURCE_LIMIT'],
        ['signal', 'kill -TERM $$', 'BAZEL_FAILED']
    ]) {
        const version =
            name === 'version' ? '' : 'if [ "$1" = --version ]; then echo "bazel 9.3.1"; exit 0; fi\n'
        writeFileSync(join(tools, 'bazel'), '#!/bin/sh\n' + version + script + '\n', { mode: 0o700 })
        const r = run(pair, ['prove'], 5, { ...env, RATTLE_TOLK_PROOF_TIMEOUT_MS: '300' })
        check(name, r, code, 'prove')
        if (name === 'signal') assert.equal(r.error.signal, 15)
        if (name === 'timeout') assert.equal(r.error.status, 124)
        restored()
    }
    const manifest = join(pair, 'rattle-tolk.json'),
        original = readFileSync(manifest)
    for (const empty of [true, false]) {
        const m = json(manifest)
        if (empty) m.cases = []
        else m.cases[0].test = 'test missing'
        save(manifest, m)
        try {
            const r = run(pair, ['test'], empty ? 2 : 5)
            assert.equal(r.replay, undefined)
            assert(!existsSync(join(pair, '.rattle-tolk/runs', r.runId, 'bundle.json')))
            check(
                empty ? 'empty' : 'missingTest',
                r,
                empty ? 'MANIFEST_CASES' : 'JUNIT_CASE',
                empty ? 'arguments' : 'compare'
            )
        } finally {
            writeFileSync(manifest, original)
        }
        restored()
    }
    const test = join(pair, 'tests/flow.test.tolk'),
        assertions = readFileSync(test, 'utf8')
    writeFileSync(test, assertions.replace('c.current()).toEqual(7)', 'c.current()).toEqual(8)'))
    try {
        const r = run(pair, ['test'], 1)
        check('assertion', r, 'ACTON_ASSERTION', 'test')
        assert.equal(r.error.status, 1)
        writeFileSync(
            test,
            assertions.replace('test single', 'test renamed') +
                '\nget fun `test extra`() { expect(1).toEqual(2); }\n'
        )
        const missing = run(pair, ['test'], 5)
        check('missingWithFailure', missing, 'JUNIT_CASE', 'test')
        assert.equal(missing.case, 'single')
        assert.equal(missing.error.status, 1)
        assert.deepEqual(missing.error.failures, ['test extra'])
        assert.deepEqual(missing.coverage, {})
        assert.equal(missing.replay, undefined)
        assert(!existsSync(join(pair, '.rattle-tolk/runs', missing.runId, 'bundle.json')))
    } finally {
        writeFileSync(test, assertions)
    }
    restored()
    return outcomes
}
