import { verifyCases } from './results.mjs'
import { readFileSync as read, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { compile, sha, identity } from '../driver.mjs'
import { inspect } from '../inspect.mjs'
import { execute } from '../host.mjs'
import { checkCounter, mutate } from './counter/check.mjs'

const root = resolve(import.meta.dirname, '../../..')
const pilot = read(join(root, 'spec/wasm/pilot.tsv'), 'utf8')
    .trim()
    .split('\n')
    .slice(1)
    .map((s) => s.split('\t'))
const cases = []
const toolchain = identity()
const limits = { timeoutMs: 10000, outputBytes: 1048576 }
for (const [suite, name, outcome, stdoutHash, , fallback] of [
    ...pilot,
    ['counter', 'original', 'returned 0'],
    ['counter', 'mutant', 'returned 0']
]) {
    const dir = mkdtempSync(join(tmpdir(), 'rattle-case-'))
    const row = { suite, name, status: 'fail' }
    cases.push(row)
    try {
        const ref = join(root, 'rattle/tests/first_programs', name)
        const file =
            suite === 'counter'
                ? join(import.meta.dirname, 'counter/main.rt')
                : suite === 'reference'
                  ? join(ref, 'src/main.rt')
                  : join(root, 'tools/wasm/vendor/diagnostic', name, 'main.rs')
        let source = read(file, 'utf8')
        if (name === 'mutant') source = mutate(source)
        const app = compile(source, name, dir, suite === 'diagnostic' ? 'main.rs' : 'main.rt')
        Object.assign(row, { source: sha(source), mir: app.mir, module: sha(app.bytes), traps: app.traps })
        const r = app.interpret()
        row.interpreter = { outcome: r.outcome, stdout: sha(r.stdout) }
        assert.equal(r.outcome, outcome)
        if (suite === 'reference') {
            assert.equal(
                r.outcome,
                /status = PANICKED/.test(read(join(ref, 'BUILD.bazel'), 'utf8'))
                    ? 'aborted: UserAbort'
                    : 'returned 0'
            )
            assert.deepEqual(r.stdout, read(join(ref, 'expected.txt')))
        }
        if (stdoutHash) assert.equal(row.interpreter.stdout, stdoutHash)
        assert.equal(app.traps, Number(fallback || 0))
        if (['generics', 'threads', 'floats'].includes(name)) {
            assert.throws(
                () => inspect(app.bytes),
                name !== 'generics' ? /Unsupported imports/ : /fallback trap/
            )
            row.node = { reason: name !== 'generics' ? 'unsupported-import' : 'fallback-trap' }
        } else {
            inspect(app.bytes)
            const actual = await execute(app.bytes, limits)
            row.node = { reason: actual.reason, code: actual.code, stdout: sha(actual.stdout) }
            const expected = outcome.startsWith('returned ')
                ? 'return'
                : outcome === 'aborted: UserAbort'
                  ? 'user-abort'
                  : 'overflow'
            assert.equal(actual.reason, expected)
            if (expected === 'return') assert.equal(actual.code, Number(outcome.split(' ')[1]))
            assert.equal(row.node.stdout, row.interpreter.stdout)
            if (suite === 'counter') {
                const native = app.native()
                row.native = { code: 0, stdout: sha(native) }
                assert.deepEqual(native, r.stdout)
                for (const bytes of [r.stdout, native, actual.stdout]) {
                    row.firstDifference = await checkCounter(bytes.toString())
                    assert.equal(row.firstDifference?.request ?? null, name === 'mutant' ? 1 : null)
                }
            }
        }
        row.status = 'pass'
    } catch (e) {
        row.error = e.message.slice(0, 280)
        process.exitCode = 1
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
    console.log(name, row.status, row.error ?? row.node.reason)
}
for (const [suite, n] of Object.entries({ reference: 26, diagnostic: 13, counter: 2 })) {
    const group = cases.filter((r) => r.suite === suite)
    assert.equal(group.length, n)
    assert.equal(new Set(group.map((r) => r.name)).size, n)
}
writeFileSync(
    'wasm-summary.json',
    JSON.stringify(
        {
            toolchain,
            revision: toolchain.revision,
            status: process.exitCode ? 'fail' : 'pass',
            proof: 'unchecked',
            skipped: [],
            limits,
            cases
        },
        null,
        2
    ) + '\n'
)
verifyCases(cases)
