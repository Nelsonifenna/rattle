import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { build, replay, saveBundle } from '../lib/bundle.ts'
import { digest, model, read, root } from '../lib/data.ts'
import { captureFile, type Corpus, vectors } from '../lib/vectors.ts'

const corpus = read<Corpus>(captureFile)
const input = vectors[0].request
const sample = corpus.captures.V01
const info = build({ paths: corpus.binaries, adapter: join(model, 'reference/lean/Runner.lean') })

function scratch(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm runs '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}
function cli(cwd: string, expected: number, ...args: string[]) {
    const run = spawnSync(process.execPath, [join(root, 'tools/tvm/cli.ts'), ...args, '--json'], {
        cwd,
        encoding: 'utf8',
        env: { PATH: '' },
        timeout: 30000
    })
    assert.equal(run.status, expected, run.stderr + run.stdout)
    const result = JSON.parse(run.stdout)
    assert.equal(result.status, expected)
    assert.equal(result.proof, 'not-run')
    return result
}

test('replay checks the recorded comparison without external commands', (t) => {
    const dir = scratch(t)
    const { bundle, indexSha256 } = saveBundle(dir, input, sample, info)
    const report = cli(dir, 0, 'replay', '--bundle', bundle, '--index-sha256', indexSha256)
    assert.equal(report.replayed, true)
    assert.equal(report.comparison, 'matched')
    assert.deepEqual(report.lean.observation.stack, [{ int: '42' }])
    assert.equal(report.fift.committed, 'unobserved')
    assert.deepEqual(report.proofRoots, [])
    assert.equal(report.acceptance, 'pending')
    assert.equal(report.coreRecheck, 'not-run')
    assert.equal(report.traceVerification, 'not-run')
    assert.equal(
        cli(dir, 5, 'replay', '--bundle', bundle, '--index-sha256', '0'.repeat(64)).code,
        'INCOMPLETE_EVIDENCE'
    )
})

test('replay keeps runner failure separate from a different result', (t) => {
    const dir = scratch(t)
    for (const [expected, change] of [
        [4, { stdout: sample.fift.stdout.replace('int:42', 'int:0') }],
        [5, { status: null, signal: 'SIGTERM', error: 'timeout' }],
        [5, { stdout: '' }]
    ] as const) {
        const { bundle, indexSha256, status } = saveBundle(
            dir,
            input,
            { ...sample, fift: { ...sample.fift, ...change } },
            info
        )
        assert.equal(status, expected)
        assert.equal(replay(bundle, indexSha256).status, expected)
    }
})

test('replay rejects changes to the set of regular files, bytes and build pin', (t) => {
    const dir = scratch(t)
    const run = () => saveBundle(dir, input, sample, info)
    const { bundle, indexSha256 } = run()
    assert.throws(() => replay(bundle, indexSha256, '0'.repeat(64)), /Fift binary/)
    writeFileSync(join(bundle, 'extra.json'), '{}')
    assert.throws(() => replay(bundle, indexSha256), /membership/)
    const next = run()
    writeFileSync(join(next.bundle, 'request.json'), '{}')
    assert.throws(() => replay(next.bundle, next.indexSha256), /request.json/)
    const third = run()
    const file = join(third.bundle, 'capture.json')
    const moved = join(dir, 'copy.json')
    renameSync(file, moved)
    symlinkSync(moved, file)
    assert.throws(() => replay(third.bundle, third.indexSha256), /Invalid bundle file/)
})

test('replay recomputes the report even when a changed report has a new index', (t) => {
    const { bundle } = saveBundle(scratch(t), input, sample, info)
    const path = join(bundle, 'report.json'),
        indexPath = join(bundle, 'index.json')
    const index = read<{ files: { path: string; bytes: number; sha256: string }[] }>(indexPath)
    writeFileSync(path, JSON.stringify({ ...read<object>(path), proof: 'checked' }))
    const entry = index.files.find((entry) => entry.path === 'report.json')!
    entry.bytes = statSync(path).size
    entry.sha256 = digest(path)
    writeFileSync(indexPath, JSON.stringify(index))
    assert.throws(() => replay(bundle, digest(indexPath)), /does not follow/)
})

test('CLI validates a full request before trying either runner', (t) => {
    const dir = scratch(t)
    const file = join(dir, 'request.json')
    const args = ['compare', '--references', 'lean,fift', '--request', file]
    writeFileSync(file, JSON.stringify({ ...input, codeBocHex: input.codeBocHex.slice(0, -2) + 'ff' }))
    assert.equal(cli(dir, 2, ...args).code, 'UNSUPPORTED_PROFILE')
    writeFileSync(file, JSON.stringify(input))
    assert.equal(cli(dir, 5, ...args).code, 'MISSING_SOURCES')
    assert.equal(cli(dir, 2, ...args, '--request', file).code, 'USAGE')
    assert.equal(cli(dir, 2, 'accept', '--profile', input.profile).code, 'USAGE')
    assert.equal(cli(dir, 0, 'inventory', '--check').all.ids, 919)
})
