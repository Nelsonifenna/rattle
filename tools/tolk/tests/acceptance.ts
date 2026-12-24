import { followup } from './compat/followup.ts'
import { criteria } from './compat/evidence.ts'
import { changedTime, replayBundleControls } from './compat/replay.ts'
import { assertReport } from './compat/report.ts'
import { regenerate } from './compat/regenerate.ts'
import { failureControls } from './compat/failures.ts'
import { authorFiles, imported, scopeControls, graphControls } from './compat/coverage.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { base, digest, save, json, readLock } from '../src/proof.ts'
import { exerciseOracle } from './limits/oracle.ts'
import { instances } from './compat/instances.ts'

const installed = resolve(process.env.RATTLE_TOLK_HOME ?? base)
const tool = join(installed, 'src/cli.ts')
const work = mkdtempSync(join(tmpdir(), 'rattle tolk acceptance '))
const single = join(work, 'single'),
    pair = join(work, 'pair'),
    toggle = join(work, 'toggle')
const results: Record<string, unknown> = {}
const report: Record<string, any> = {
    schema: 1,
    profile: 'ton-internal-v1',
    status: 'incomplete',
    tests: results,
    skipped: [],
    trusted: ['compiler and source checkout', 'Acton and emulator', 'RTK1 adapter', 'TON decoder and driver'],
    limits: [
        'Flat workchain 0 messages',
        'Finite observed scenarios',
        'No proof of Tolk equivalence, fees or reachability'
    ]
}
const output = resolve('verification-summary.json')
function record(id: keyof typeof criteria, actual: unknown) {
    const [input, expected, evidence] = criteria[id]
    assert(!results[id])
    results[id] = { status: 'pass', input, expected, actual, evidence: 'tools/tolk/' + evidence }
    save(output, report)
    console.log(id, expected)
}
function run(cwd: string, args: string[], exit = 0, env = process.env) {
    const r = spawnSync(tool, [...args, '--json'], { cwd, encoding: 'utf8', env })
    assert.equal(r.status, exit, [cwd, args, r.stderr, r.stdout].join('\n'))
    const data = JSON.parse(r.stdout)
    assert.equal(data.tolkEquivalence, 'not-proved')
    if (exit !== 0) assert.equal(data.status, 'fail')
    return data
}
function checked(cwd: string) {
    const data = run(cwd, ['check'])
    assert.equal(data.status, 'pass')
    assert.equal(data.traceCheck, 'matched')
    assert.equal(data.modelProof, 'proved')
    assert(Object.values(data.stages).every((s) => s === 'completed'))
    return data
}
function replay(cwd: string, id: string, exit = 0, runId = 'latest') {
    return run(cwd, ['replay', `.rattle-tolk/runs/${runId}/bundle.json`, '--case', id], exit)
}
function binary(dir: string, data: any) {
    return join(dir, '.rattle-tolk/models', data.model.key, 'oracle')
}
function change<T>(file: string, find: string, replacement: string, check: () => T) {
    const original = readFileSync(file, 'utf8')
    assert(original.includes(find))
    writeFileSync(file, original.replace(find, replacement))
    try {
        return check()
    } finally {
        writeFileSync(file, original)
    }
}

console.log('Acceptance evidence', work)
try {
    for (const name of ['single', 'pair']) {
        const args = ['new', name, '--template', name]
        run(work, args)
        const readme = join(work, name, 'README.md')
        const guide = readFileSync(readme, 'utf8')
        assert(guide.includes('rattle-tolk check'))
        for (const id of name === 'single' ? ['single'] : ['single', 'relay-ok', 'relay-bounce'])
            assert(guide.includes('rattle-tolk replay .rattle-tolk/runs/latest/bundle.json --case ' + id))
        assert.equal(run(work, args, 2).error.code, 'USAGE')
        assert.equal(readFileSync(readme, 'utf8'), guide)
    }
    const evaa = join(work, 'EVAA positions')
    run(work, ['new', evaa, '--template', 'evaa'])
    assert(readFileSync(join(evaa, 'README.md'), 'utf8').includes('--case positions'))
    assert(readFileSync(join(evaa, 'LICENSE.md'), 'utf8').includes('Business Source License 1.1'))
    assert.equal(run(work, ['new', evaa, '--template', 'evaa'], 2).error.code, 'USAGE')
    const before = authorFiles(pair)
    const a = checked(single),
        b = checked(pair)
    assert.deepEqual(Object.values(b.coverage), [
        { transactions: 4, steps: 2 },
        { transactions: 5, steps: 2 },
        { transactions: 6, steps: 3 }
    ])
    assert.deepEqual(a.coverage.single, b.coverage.single)
    assert.equal(replay(pair, 'relay-bounce').traceCheck, 'matched')
    report.revision = b.revision
    report.driver = {
        revision:
            process.env.GITHUB_SHA ??
            spawnSync('git', ['rev-parse', 'HEAD'], { cwd: base, encoding: 'utf8' }).stdout.trim(),
        digest: b.driver
    }
    report.versions = b.versions
    report.measurements = { single: a.measurements, pair: b.measurements }
    report.threads = b.model.graph.threads
    graphControls(b.revision, b.model.graph)
    assert.equal(before, authorFiles(pair))
    report.obligations = b.obligations
    report.models = [a.model, b.model]
    record('T01', { single: a.coverage, pair: b.coverage, import: imported(pair, work, run) })
    record('T07', {
        ok: b.coverage['relay-ok'],
        amount: followup(pair, run, b),
        bounce: b.coverage['relay-bounce'],
        observations: b.observations
    })
    const books = checked(evaa)
    changedTime(evaa, run, 'positions')
    assert.equal(books.coverage.positions.steps, 2)
    assert.equal(replay(evaa, 'positions').traceCheck, 'matched')
    const failedBooks = change(
        join(evaa, 'contracts/Reconciliation.tolk'),
        'm.supplied == m.poolSupply && m.borrowed == m.poolBorrow',
        'm.supplied - m.borrowed == m.poolSupply - m.poolBorrow',
        () => {
            const wrong = run(evaa, ['test'], 4)
            assert.equal(wrong.error.code, 'STATE_MISMATCH')
            assert.equal(wrong.error.path, '/audit/consistent')
            assert.equal(wrong.error.expected, false)
            assert.equal(wrong.error.actual, true)
            assert.deepEqual(replay(evaa, 'positions', 4).error, wrong.error)
            report.accounting = {
                sources: books.sources,
                model: books.model.hash,
                coverage: books.coverage,
                mismatch: wrong.error
            }
            return wrong
        }
    )
    const restoredBooks = run(evaa, ['test'])
    assert.equal(restoredBooks.traceCheck, 'matched')
    assert.equal(replay(evaa, 'positions').originalRun, restoredBooks.runId)
    const savedFailure = replay(evaa, 'positions', 4, failedBooks.runId)
    assert.equal(savedFailure.originalRun, failedBooks.runId)
    assert.deepEqual(savedFailure.error, failedBooks.error)
    const probes = exerciseOracle(binary(single, a), binary(pair, b), work)
    for (const id of ['T02', 'T03', 'T04', 'T06', 'T08'] as const) record(id, probes[id])
    const original = instances(single, work, binary(single, a), run)
    writeFileSync(join(single, 'tests/flow.test.tolk'), original)
    assert.equal(run(single, ['test']).traceCheck, 'matched')
    record('T05', { ids: [1, 2, 2], steps: 3 })
    record('T09', { instances: 2, substitution: 'TRACE_ROOT', reordered: 'matched' })
    const unit = spawnSync(
        process.execPath,
        ['--test', 'tests/driver.test.ts', 'tests/wire.test.ts', 'tests/trace.test.ts'],
        { cwd: base, encoding: 'utf8' }
    )
    assert.equal(unit.status, 0, unit.stdout + unit.stderr)
    record('T10', { renumbered: 'matched', incompatible: 'UNSUPPORTED', swapped: 'GENERATED_DRIFT' })
    record('T11', { cycle: 'Counter -> Relay -> Counter', returnRoute: b.coverage['relay-bounce'] })
    record('T13', { decoderOnly: ['ACTION_FAILED', 'COMPUTE_SKIPPED', 'BOUNCE_FAILED'] })
    const complete = replayBundleControls(pair, run, 0)
    assert.equal(run(pair, ['test', '--dev']).modelProof, 'unproved')
    assert.equal(replay(pair, 'single', 0).modelProof, 'unproved')
    replayBundleControls(pair, run, 0)
    const source = join(pair, 'contracts/Counter.tolk')
    const fresh = pair + ' clean'
    run(work, ['new', fresh, '--template', 'pair'])
    const clean = checked(fresh)
    assert.deepEqual(clean.coverage, b.coverage)
    assert.equal(clean.observations, b.observations)
    assert.equal(run(pair, ['test']).observations, b.observations)
    assert.equal(clean.model.hash, b.model.hash)
    change(source, 's.last = a.q;', 's.last = a.q + 1;', () => {
        const bad = run(pair, ['check'], 4)
        assert.notEqual(bad.code.Counter, b.code.Counter)
        assert.equal(bad.interface, b.interface)
        assert.equal(bad.model.hash, b.model.hash)
        const replayed = replay(pair, 'single', 4)
        assertReport(bad, 'check')
        assertReport(replayed, 'replay')
        const mutant = replayBundleControls(pair, run, 4)

        for (const r of [bad, replayed]) {
            assert.equal(r.error.code, 'STATE_MISMATCH')
            assert.equal(r.error.path, '/c/last')
            assert.equal(r.error.expected, '1')
            assert.equal(r.error.actual, '2')
        }
        report.mismatch = {
            message: bad.message,
            traceIndex: bad.traceIndex,
            lt: bad.lt,
            case: bad.case,
            instance: bad.instance,
            error: bad.error,
            replayed: replayed.error.path,
            model: bad.model.hash
        }
        const file = join(pair, 'tests/flow.test.tolk')
        const scenario = readFileSync(file, 'utf8').match(
            /val t = r\.sendForward\(a, 1, 7,[^}]+\}\);[\s\S]*?expect\(r\.latestFailed\(\)\).toEqual\(false\);/
        )![0]
        change(file, scenario, 'expect(c.current()).toEqual(0);', () => {
            const partial = run(pair, ['test'], 5)
            assert.equal(partial.error.code, 'TRACE_INCOMPLETE')
            assert.equal(partial.traceCheck, 'incomplete')
            assert.equal(partial.replay, undefined)
            assert(!existsSync(join(pair, '.rattle-tolk/runs', partial.runId, 'bundle.json')))
            assert.deepEqual(partial.coverage, {})
        })
        assert.equal(run(pair, ['test'], 4).error.path, '/c/last')
        record('T12', {
            complete,
            mutant,
            laterCase: 'TRACE_INCOMPLETE',
            integrity: ['TRACE_GRAPH', 'TRACE_BOC', 'CODE_HASH', 'JUNIT_CASE']
        })
        const index = join(pair, '.rattle-tolk/runs/latest/bundle.json')
        change(index, 'report.json', 'wrong.json', () =>
            assert.equal(replay(pair, 'single', 5).error.code, 'BUNDLE_INTEGRITY')
        )
    })
    assert.deepEqual(run(pair, ['test']).coverage, b.coverage)
    record('T14', report.mismatch)
    change(join(pair, 'verification/generated/src/lib.rt'), 'SCHEMA_HASH', 'STALE', () =>
        assert.equal(run(pair, ['generate', '--check'], 2).error.code, 'GENERATED_DRIFT')
    )
    change(join(pair, 'contracts/types.tolk'), 'n: uint32', 'n: uint64', () => {
        const r = run(pair, ['generate', '--check'], 2)
        assert.equal(r.error.code, 'GENERATED_DRIFT')
        assert(
            r.error.layouts.some(
                (d: any) => d.before.name === 'n' && d.before.type === 'uint32' && d.after.type === 'uint64'
            )
        )
    })
    assert.equal(run(pair, ['generate', '--check']).interface, b.interface)
    record('T17', {
        clean: b.observations,
        second: clean.observations,
        cached: run(pair, ['test']).observations,
        regeneration: regenerate(pair, run, b)
    })
    const scopes = scopeControls(pair, run)
    const spec = join(pair, 'verification/model/specs/Lib.antt')
    change(spec, '(401, last, n)', '(0, last, n)', () =>
        assert.equal(run(pair, ['prove'], 3).error.code, 'LOCK_DRIFT')
    )
    run(pair, ['doctor'])
    change(spec, 'abbrev pub counter', 'axiom counter', () =>
        assert.equal(run(pair, ['prove'], 3).error.code, 'PROOF_INPUT')
    )
    run(pair, ['doctor'])
    change(join(pair, 'verification/BUILD.bazel'), '"oracle"', '"oracle.dev"', () =>
        assert.equal(run(pair, ['prove'], 3).error.code, 'PROOF_INPUT')
    )
    run(pair, ['doctor'])
    const receipt = join(pair, '.rattle-tolk/models', b.model.key, 'proof.json')
    change(receipt, '"//:oracle"', '"--output_groups=code", "//:oracle"', () =>
        assert.equal(run(pair, ['test'], 3).error.code, 'PROOF_INPUT')
    )
    assert.equal(run(pair, ['test']).traceCheck, 'matched')
    const executable = binary(pair, b),
        bytes = readFileSync(executable)
    chmodSync(executable, 0o700)
    try {
        writeFileSync(executable, 'altered')
        assert.equal(run(pair, ['test'], 5).error.code, 'MODEL_HASH')
    } finally {
        writeFileSync(executable, bytes)
    }
    assert.equal(run(pair, ['test']).traceCheck, 'matched')
    record('T16', {
        scopes,
        receipt: 'MODEL_RECEIPT',
        duplicateLock: 'LOCK_DRIFT',
        graph: b.model.graph,
        codeOnly: 'PROOF_INPUT',
        hidden: 'PROOF_INPUT',
        binary: 'MODEL_HASH',
        definition: 'LOCK_DRIFT'
    })
    const manifest = join(pair, 'rattle-tolk.json')
    change(manifest, '"transactionsPerCase": 256', '"transactionsPerCase": 1', () =>
        assert.equal(run(pair, ['test'], 5).error.code, 'RESOURCE_LIMIT')
    )
    const absent = run(pair, ['test'], 5, { ...process.env, RATTLE_SOURCE: join(work, 'absent') })
    assert.equal(absent.modelProof, 'not-run')
    assert.equal(run(pair, ['test']).traceCheck, 'matched')
    record('T19', {
        ...failureControls(pair, run),
        compiler: absent.error.code,
        transactions: 'RESOURCE_LIMIT'
    })
    cpSync(join(base, 'tests/compat/toggle'), toggle, {
        recursive: true,
        filter: (f) => !f.endsWith('.rattle-tolk')
    })
    if (installed !== base) {
        const lock = 'verification/toolchain.lock.json'
        const { revision, compiler } = readLock(join(single, lock))
        save(join(toggle, lock), { ...readLock(join(toggle, lock)), revision, compiler })
    }
    assert.equal(checked(toggle).coverage.flip.steps, 1)
    assert.equal(replay(toggle, 'flip').traceCheck, 'matched')
    change(join(toggle, 'verification/model/src/lib.rt'), '(!enabled, number)', '(enabled, number)', () => {
        const r = run(toggle, ['prove'], 3)
        assert.equal(r.error.code, 'PROOF_REJECTED')
        assert.equal(r.error.goal, 'returns')
        assert.equal(r.error.module, 'model')
        assert.equal(r.error.definition, 'flip')
        assert.equal(r.error.kind, 'transition')
        const stopped = run(toggle, ['prove'], 5, { ...process.env, RATTLE_TOLK_PROOF_TIMEOUT_MS: '1' })
        assert.equal(stopped.error.code, 'RESOURCE_LIMIT')
        assert.notEqual(stopped.modelProof, 'rejected')
        assert.equal(stopped.error.goal, undefined)
    })
    change(join(toggle, 'verification/model/src/lib.rt'), '(!enabled, number)', '(!enabled,', () => {
        const broken = run(toggle, ['prove'], 5)
        assert.equal(broken.error.code, 'BAZEL_FAILED')
        assert.notEqual(broken.modelProof, 'rejected')
        assert.equal(broken.error.goal, undefined)
    })
    const restored = checked(toggle)
    record('T18', { negative: 'flip/returns', restored: restored.coverage, checked: restored.obligations })
    const controls = spawnSync('bash', [join(base, 'tests/mutations/proof.sh'), tool], {
        cwd: pair,
        encoding: 'utf8'
    })
    assert.equal(controls.status, 0, controls.stdout + controls.stderr)
    report.controls = Object.fromEntries(
        Array.from({ length: 6 }, (_, i) => [
            'P' + (i + 1),
            json(join(pair, 'P' + (i + 1) + '.json')).error.goal
        ])
    )
    const forward = json(join(pair, 'P6-forward.json'))
    assert.equal(forward.error.goal, 'returns')
    record('T15', {
        goals: report.controls,
        restored: true,
        equality: [
            { transition: 'counter', goal: report.controls.P6, overlap: ['P2', 'P3', 'P6'] },
            { transition: 'forward', goal: forward.error.goal, overlap: ['P3', 'P4', 'P6'] }
        ]
    })
    if (installed !== base && process.env.RATTLE_ARCHIVE && process.env.TOLK_ARCHIVE) {
        assert.equal(readFileSync(join(installed, 'REVISION'), 'utf8').trim(), b.revision)
        report.archives = {
            compiler: digest(process.env.RATTLE_ARCHIVE),
            tool: digest(process.env.TOLK_ARCHIVE)
        }
        const legacy = spawnSync('bash', [join(base, 'tests/compat/legacy.sh'), b.revision], {
            cwd: base,
            encoding: 'utf8'
        })
        assert.equal(legacy.status, 0, legacy.stderr)
        assert.equal(report.driver.revision, b.revision)
        record('T20', {
            legacy: legacy.stdout.trim().split('\n').at(-1),
            templates: ['single', 'pair', 'evaa'],
            revision: b.revision,
            archives: report.archives,
            policy: 'Latest may be experimental, select stable by exact tag'
        })
    }
    report.status = Object.keys(results).length === 20 ? 'pass' : 'experimental'
} finally {
    report.skipped = Array.from({ length: 20 }, (_, i) => 'T' + String(i + 1).padStart(2, '0')).filter(
        (id) => !results[id]
    )
    save(output, report)
}
