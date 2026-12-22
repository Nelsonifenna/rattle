import assert from 'node:assert/strict'
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { editEvidence, partialReplay } from './replay.ts'
import { type Run } from './failures.ts'
import { prependRootFields } from './json.ts'

export function followup(pair: string, run: Run, b: any) {
    function edit(name: string, mutate: (s: string) => string, test: () => void) {
        const path = join(pair, name)
        const original = readFileSync(path, 'utf8')
        const next = mutate(original)
        assert.notEqual(next, original)
        writeFileSync(path, next)
        try {
            test()
            assert.equal(readFileSync(path, 'utf8'), next)
        } finally {
            writeFileSync(path, original)
        }
    }
    const play = (id: string, exit = 0) =>
        run(pair, ['replay', '.rattle-tolk/runs/latest/bundle.json', '--case', id], exit)
    const receipt = join('.rattle-tolk/models', b.model.key, 'proof.json')
    for (const mutate of [
        (p: any) => (p.revision = '0'.repeat(40)),
        (p: any) => (p.graph.modules = ['generated']),
        (p: any) => delete p.graph.threads['//:oracle Verdict'],
        (p: any) => (p.graph.actions = '0'.repeat(64))
    ]) {
        edit(
            receipt,
            (s) => {
                const p = JSON.parse(s)
                mutate(p)
                return JSON.stringify(p)
            },
            () => {
                const r = run(pair, ['test'], 5)
                assert.equal(r.error.code, 'MODEL_RECEIPT')
                assert.notEqual(r.modelProof, 'proved')
            }
        )
    }
    assert.deepEqual(run(pair, ['test']).coverage, b.coverage)
    for (const mutate of [
        (s: string) => prependRootFields(s, '"schema":999'),
        (s: string) => s.replace('"definitions": {', '"definitions": {"BUILD.bazel":"",'),
        (s: string) => prependRootFields(s, '"unexpected":true')
    ])
        edit('verification/toolchain.lock.json', mutate, () => {
            for (const command of ['doctor', 'test'])
                assert.equal(run(pair, [command], 3).error.code, 'LOCK_DRIFT')
        })
    const doctor = run(pair, ['doctor'])
    assert.equal(doctor.versions.tolk, b.versions.tolk)
    for (const name of ['node', 'compiler', 'acton', 'bazel', 'timeout', 'flock', 'gcc', 'time'])
        assert(doctor.paths[name])
    const log = readFileSync(join(pair, '.rattle-tolk/runs', b.runId, 'acton.log'), 'utf8')
    for (const step of ['build', 'wrapper', 'test']) assert(log.includes('$ acton ' + step))
    for (const [path, before, after] of [
        ['/cases/0/initial/c/n', '"n": "0"', '"n": "-1"'],
        ['/cases/0/roots/0/type', '"type": "Add"', '"type": "Unknown"'],
        ['/cases/0/roots/0/args/0', '"1",', '"-1",']
    ]) {
        edit(
            'rattle-tolk.json',
            (s) => s.replace(before, after),
            () => {
                const r = run(pair, ['build'], 2)
                assert.equal(r.error.path, path)
                assert.equal(r.modelProof, 'not-run')
            }
        )
        run(pair, ['build'])
    }
    for (const mutate of [
        (s: string) =>
            s.replace('expect(c.current()).toEqual(7);', '/* expect(c.current()).toEqual(900); */'),
        (s: string) => s.replace(/^.*\.toEqual\(.*$/gm, '')
    ])
        edit('tests/flow.test.tolk', mutate, () => {
            const r = run(pair, ['check'], 5)
            assert.equal(r.error.code, 'GETTER_COVERAGE')
            assert(!r.getterAssertions.some((a: any) => a.expected === '900'))
        })
    for (const [id, role, getter, assertion] of [
        ['single', 'c', 'current', 'expect(c.current()).toEqual(7);'],
        ['relay-ok', 'r', 'latestFailed', 'expect(r.latestFailed()).toEqual(false);'],
        ['relay-bounce', 'r', 'latestFailed', 'expect(r.latestFailed()).toEqual(true);']
    ]) {
        edit(
            'tests/flow.test.tolk',
            (s) => s.replace(assertion, ''),
            () => {
                const original = run(pair, ['test'], 5)
                assert.equal(original.additionalTests, undefined)
                assert.equal(original.uncheckedAmounts, undefined)
                editEvidence(
                    join(pair, '.rattle-tolk/runs', original.runId),
                    'report.json',
                    (s) => JSON.stringify({ ...JSON.parse(s), additionalTests: [], uncheckedAmounts: [] }),
                    () => assert.equal(play(id, 5).error.code, 'BUNDLE_INTEGRITY')
                )
                for (const r of [original, play(id, 5), play('single', 5)]) {
                    assert.equal(r.error.code, 'GETTER_COVERAGE')
                    assert.equal(r.case, id)
                    assert.equal(r.error.role, role)
                    assert.equal(r.error.getter, getter)
                    assert.deepEqual(r.coverage, {})
                    assert.deepEqual(r.error, original.error)
                }
            }
        )
        assert.deepEqual(run(pair, ['test']).coverage, b.coverage)
    }
    edit(
        'rattle-tolk.json',
        (s) => JSON.stringify({ ...JSON.parse(s), routes: [] }),
        () => {
            const original = run(pair, ['test'], 2)
            assert.equal(original.error.code, 'UNSUPPORTED')
            assert.equal(original.case, 'relay-ok')
            assert.deepEqual(play('single').coverage, { single: b.coverage.single })
            assert.deepEqual(play('relay-ok', 2).error, original.error)
            assert.equal(play('relay-bounce', 2).error.code, 'CASE_NOT_COMPARED')
            editEvidence(
                join(pair, '.rattle-tolk/runs', original.runId),
                'report.json',
                (s) => s.replace('Undeclared route', 'Different route'),
                () => assert.equal(play('single', 5).error.code, 'BUNDLE_INTEGRITY')
            )
        }
    )
    const oracle = join(pair, '.rattle-tolk/models', b.model.key, 'oracle')
    const mode = statSync(oracle).mode
    edit(
        'rattle-tolk.json',
        (s) => s.replace('"single"', '"-demo"'),
        () => {
            const result = run(pair, ['test'])
            assert(result.replay.endsWith('--case=-demo'))
            assert.equal(run(pair, result.replay.split(' ').slice(1)).traceCheck, 'matched')
        }
    )
    const matched = run(pair, ['test'])
    let stopped
    try {
        chmodSync(oracle, 0o600)
        for (const id of ['single', 'relay-bounce']) {
            const unavailable = play(id, 5)
            assert.equal(unavailable.error.code, 'ORACLE_PROCESS')
            assert.equal(unavailable.case, 'single')
            assert.equal(unavailable.originalRun, matched.runId)
            assert.equal(unavailable.interruptionSource, 'live')
        }
        stopped = run(pair, ['test'], 5)
        assert.equal(stopped.error.code, 'ORACLE_PROCESS')
        assert.equal(stopped.case, 'single')
        assert.deepEqual(play('single', 5).error, stopped.error)
        editEvidence(
            join(pair, '.rattle-tolk/runs', stopped.runId),
            'report.json',
            (s) => s.replace('Oracle invocation failed', 'Changed failure'),
            () => assert.equal(play('single', 5).error.code, 'BUNDLE_INTEGRITY')
        )
    } finally {
        chmodSync(oracle, mode)
    }
    const recorded = play('single', 5)
    assert.deepEqual(recorded.error, stopped.error)
    assert.equal(recorded.interruptionSource, 'saved')
    assert.equal(play('relay-ok', 2).error.code, 'CASE_NOT_COMPARED')
    assert.deepEqual(run(pair, ['test']).coverage, matched.coverage)
    let diagnostic
    edit(
        'contracts/Relay.tolk',
        (s) => s.replace('value: grams("0.1")', 'value: grams("0.11")'),
        () => {
            const changed = run(pair, ['test'], 4)
            const replay = play('relay-ok', 4)
            assert.equal(changed.case, 'relay-ok')
            assert.deepEqual(changed.error, replay.error)
            assert.equal(changed.error.path, '/r/actions/0/valueNano')
            assert.equal(changed.error.expected, '100000000')
            assert.equal(changed.error.actual, '110000000')
            assert.match(changed.error.deliveredNano, /^\d+$/)
            const development = run(pair, ['test', '--dev'], 4)
            assert.equal(development.modelProof, 'unproved')
            for (const r of [changed, development]) {
                const index = join('.rattle-tolk/runs', r.runId, 'bundle.json')
                const completed = run(pair, ['replay', index, '--case', 'single'], 0)
                const failed = run(pair, ['replay', index, '--case', 'relay-ok'], 4)
                const later = run(pair, ['replay', index, '--case', 'relay-bounce'], 2)
                assert.equal(later.error.code, 'CASE_NOT_COMPARED')
                assert.deepEqual(later.coverage, {})
                assert.deepEqual(r.coverage, { single: b.coverage.single })
                assert.deepEqual(completed.coverage, r.coverage)
                assert.equal(completed.traceCheck, 'matched')
                assert.equal(completed.modelProof, r.modelProof)
                assert.equal(failed.modelProof, r.modelProof)
                assert.deepEqual(failed.error, r.error)
            }
            partialReplay(pair, run, development)
            diagnostic = changed.error
        }
    )
    const restored = run(pair, ['test'])
    assert.deepEqual(restored.coverage, b.coverage)
    for (const r of [restored, play('relay-ok')]) {
        assert.equal(r.traceCheck, 'matched')
        assert.deepEqual(
            r.getterAssertions.map((a: any) => [a.test, a.getter, a.expected]),
            [
                ['test single', 'current', '7'],
                ['test relay ok', 'current', '7'],
                ['test relay ok', 'latestFailed', 'false'],
                ['test relay bounce', 'current', '0xffffffff'],
                ['test relay bounce', 'latestFailed', 'true']
            ]
        )
    }
    return diagnostic
}
