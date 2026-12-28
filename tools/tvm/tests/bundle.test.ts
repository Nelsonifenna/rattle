import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { build, replay, saveBundle } from '../lib/bundle.ts'
import { digest, model, read, root } from '../lib/data.ts'
import { runReferences } from '../lib/sources.ts'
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

test('replay preserves a failure to start either reference', (t) => {
    const dir = scratch(t)
    const fift = join(dir, 'fift')
    writeFileSync(fift, '', { mode: 0o644 })
    const failed = runReferences(
        {
            checkout: dir,
            bin: dir,
            lib: dir,
            paths: corpus.binaries,
            adapter: join(model, 'reference/lean/Runner.lean'),
            lake: join(dir, 'missing-lake'),
            fift
        },
        input
    )
    for (const [name, reason] of [
        ['lean', 'ENOENT'],
        ['fift', 'EACCES']
    ] as const) {
        const record = failed[name]
        assert.equal(record.stdout, '')
        assert.equal(record.stderr, '')
        assert(record.error?.includes(reason))
        const capture = { ...sample, [name]: record }
        const saved = saveBundle(dir, input, capture, info)
        assert.equal(saved.status, 5)
        assert.equal(saved.comparison, 'incomplete')
        assert.deepEqual(read(join(saved.bundle, 'capture.json')), capture)
        const report = cli(dir, 5, 'replay', '--bundle', saved.bundle, '--index-sha256', saved.indexSha256)
        assert.equal(report.replayed, true)
        assert.equal(report.comparison, 'incomplete')
        assert.match(report.reason, new RegExp(name + '.*' + reason))
    }
})

test('a malformed capture leaves no bundle or staging directory', (t) => {
    const dir = scratch(t)
    const invalid = structuredClone(sample)
    Reflect.deleteProperty(invalid.fift, 'stderr')
    assert.throws(() => saveBundle(dir, input, invalid, info), /Invalid reference capture/)
    assert.deepEqual(readdirSync(dir), [])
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
})

test('Qualification rejects unsupported profiles and malformed options before opening a receipt', (t) => {
    const dir = scratch(t)
    assert.equal(cli(dir, 2, 'accept', '--profile', 'cp0-getter-v1').code, 'UNSUPPORTED_PROFILE')
    for (const args of [
        ['accept'],
        ['accept', '--profile', input.profile, '--sources='],
        ['accept', '--profile', input.profile, '--check-only', '--check-only'],
        ['verify-receipt', '--receipt', 'receipt.json', '--receipt-sha256', 'short'],
        ['verify-receipt', '--receipt', 'receipt.json', '--receipt-sha256', '0'.repeat(64), '--check-only']
    ])
        assert.equal(cli(dir, 2, ...args).code, 'USAGE')
})

test('inventory distinguishes an omitted source directory from an empty one', (t) => {
    const dir = scratch(t)
    const offline = cli(dir, 0, 'inventory', '--check')
    assert.equal(offline.all.ids, 919)
    assert.equal(offline.sources, 'offline')
    for (const args of [['--sources', ''], ['--sources=']]) {
        const result = cli(dir, 2, 'inventory', '--check', ...args)
        assert.equal(result.code, 'USAGE')
        assert.equal(result.comparison, 'incomplete')
    }
})
