import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captureFile, type Corpus, vectors } from '../lib/vectors.ts'
import { Failure, read } from '../lib/data.ts'
import { readLean, compare, type Capture } from '../lib/references.ts'
import { readFift } from '../../../tvm-model/reference/fift/read.ts'

const corpus = read<Corpus>(captureFile)
const vector = vectors[0]
const input = vector.request
const capture = corpus.captures.V01
const lean = JSON.parse(capture.lean.stdout)
const failure = (fn: () => unknown) => assert.throws(fn, Failure)
const makeCapture = (changes: Partial<Capture> = {}): Capture => ({ ...capture, ...changes })
const fiftText = (changes: Record<string, string> = {}) => {
    const base = {
        EXIT: '0',
        DEPTH: '1',
        GAS: '10',
        C4: '00'.repeat(32),
        C5: '00'.repeat(32),
        STACK: 'int:1'
    }
    return Object.entries({ ...base, ...changes })
        .map(([key, value]) => (key === 'STACK' ? `STACK\t0\t${value}` : `${key}\t${value}`))
        .join('\n')
}

test('reads V01 Lean observation and rejects incomplete or invalid evidence', () => {
    assert.equal(readLean(input, capture.lean.stdout).observation.exitCode, 0)
    failure(() => readLean(input, '{}'))
    failure(() => readLean(input, JSON.stringify({ ...lean, steps: input.fuel + 1 })))
    failure(() =>
        readLean(input, JSON.stringify({ ...lean, observation: { ...lean.observation, vmRaw: 2 } }))
    )
})

test('reports the first comparable field across runners and expectations', () => {
    assert.equal(compare(input, capture, vector.expected).comparison, 'matched')
    const changed = JSON.parse(capture.lean.stdout)
    changed.observation.exitCode = 1
    changed.observation.vmRaw = -2
    changed.observation.stack = []
    const result = compare(input, makeCapture({ lean: { ...capture.lean, stdout: JSON.stringify(changed) } }))
    assert.equal(result.firstDifference?.path, '/exitCode')
    assert.equal(result.firstDifference?.source, 'fift')
    const original = capture.fift.stdout
    const otherGas = original.replace('GAS\t75', 'GAS\t76')
    const otherStack = otherGas.replace('int:42', 'int:41')
    const otherDepth = otherStack.replace('DEPTH\t1', 'DEPTH\t2') + 'STACK\t1\tnull\n'
    for (const [stdout, path] of [
        [otherDepth, '/stack/length'],
        [otherStack, '/stack/0'],
        [otherGas, '/gasConsumed'],
        [original.replace('C4\t96', 'C4\t00'), '/c4Hash'],
        [original.replace('C5\t96', 'C5\t00'), '/c5Hash']
    ]) {
        const run = makeCapture({ fift: { ...capture.fift, stdout } })
        assert.equal(compare(input, run).firstDifference?.path, path)
        const mixed = compare(input, run, { ...vector.expected, exitCode: 1 })
        assert.equal(mixed.firstDifference?.path, '/exitCode')
        assert.equal(mixed.firstDifference?.source, 'fixture')
    }
})

test('distinguishes a missing commit from empty cells and keeps gas debt', () => {
    const success = compare(input, capture)
    const failed = compare(vectors[4].request, corpus.captures.V05)
    assert.deepEqual(success.lean.observation.committedState, {
        c4: { bits: '', refs: [] },
        c5: { bits: '', refs: [] }
    })
    assert.equal(failed.lean.observation.committedState, null)
    assert.equal(failed.lean.observation.vmRaw, 13)
    assert.equal(failed.lean.observation.exitCode, -14)
    assert.equal(failed.lean.observation.gasRemaining, '-1')
    assert.equal(failed.fift.c4Hash, success.fift.c4Hash)
    assert.equal(failed.fift.committedState, 'unobserved')
    for (const fields of [
        { gasRemaining: '0' },
        { committedState: null },
        { committed: false },
        { liveC5: null }
    ])
        failure(() =>
            readLean(input, JSON.stringify({ ...lean, observation: { ...lean.observation, ...fields } }))
        )
})

test('preserves stack order and distinguishes null and NaN', () => {
    assert.deepEqual(readFift(corpus.captures.V03.fift.stdout).stack, [{ int: '10' }, { int: '-5' }])
    assert.deepEqual(readFift(fiftText({ STACK: 'null' })).stack, [{ null: true }])
    assert.deepEqual(readFift(corpus.captures.V09.fift.stdout).stack, [{ nan: true }])
})

test('requires capture identity and completed runners before VM comparison', () => {
    failure(() => compare({ ...input, case: 'other' }, capture))
    for (const record of [
        { ...capture.lean, status: null },
        { ...capture.lean, signal: 'SIGTERM' },
        { ...capture.lean, status: 1 }
    ])
        failure(() => compare(input, makeCapture({ lean: record })))
    failure(() => compare(input, makeCapture({ fift: { ...capture.fift, status: 124 } })))
})

test('reads Fift stack top first and rejects missing duplicate depth index and invalid values', () => {
    const parsed = readFift(
        fiftText({ DEPTH: '2', STACK: 'int:1' }).replace(
            'STACK\t0\tint:1',
            'STACK\t0\tint:1\nSTACK\t1\tint:2'
        )
    )
    assert.deepEqual(parsed.stack, [{ int: '2' }, { int: '1' }])
    failure(() => readFift(''))
    failure(() => readFift(fiftText().replace('GAS\t10', 'GAS\t10\nGAS\t11')))
    failure(() => readFift(fiftText().replace('DEPTH\t1', 'DEPTH\t2')))
    failure(() => readFift(fiftText().replace('STACK\t0', 'STACK\t1')))
    failure(() => readFift(fiftText({ STACK: 'int:01' })))
})
