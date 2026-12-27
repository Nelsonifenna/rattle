import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { model, read } from '../lib/data.ts'
import { lock } from '../lib/sources.ts'
import { examples, type Capture } from '../rounding.ts'

const saved = read<Capture>(join(model, 'fixtures/rounding-v1.json'))

test('Every pinned result becomes an AnTT equation with the original arguments', () => {
    const source = examples(saved)
    assert.equal(source.match(/pub vector-/g)?.length, 36)
    assert.match(
        source,
        /divide nearest \(neg_succ 4\) \(of_nat 2\) \[\] ≡ ok \(integer \(neg_succ 1\) ∷ \[\]\)/
    )
})

test('Reject a missing result, a different program and a truncated Fift record', () => {
    const first = saved.rows[0]
    for (const rows of [
        saved.rows.slice(1),
        [{ ...first, code: saved.rows[1].code }, ...saved.rows.slice(1)],
        [{ ...first, stdout: first.stdout.split('STACK')[0] }, ...saved.rows.slice(1)],
        [{ ...first, stdout: first.stdout.replace('GAS\t31', 'GAS\t30') }, ...saved.rows.slice(1)]
    ])
        assert.throws(() => examples({ ...saved, rows }))
    assert.throws(() => examples({ ...saved, gas: '30' }))
})

test('The rounding records keep their own build, version and Fift mode', () => {
    assert.equal(saved.fift.referenceBuildSha256, lock.fift.referenceBuildSha256)
    for (const fift of [
        lock.fift,
        { ...saved.fift, referenceBuildSha256: lock.fift.mixedBuildSha256 },
        { ...saved.fift, globalVersion: saved.fift.globalVersion - 1 },
        { ...saved.fift, mode: 0 }
    ])
        assert.throws(() => examples({ ...saved, fift }), /Rounding capture/)
})
