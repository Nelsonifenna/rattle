import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { checkCounter, mutate } from './check.mjs'

const expected = await readFile(new URL('./expected.txt', import.meta.url), 'utf8')
const observations = (stdout) => ({ interpreter: stdout, native: stdout, node: Buffer.from(stdout) })
const second = 'request=1 accepted=false last=1 count=7'
const altered = second.replace('count=7', 'count=8')

test('keep the first wrong write from each runner even when the request repeats', () => {
    for (const runner of ['interpreter', 'native', 'node']) {
        const runs = observations(expected)
        runs[runner] = Buffer.from(expected.replace(second, altered))
        assert.deepEqual(checkCounter('original', runs), { write: 2, runner, expected: second, actual: altered })
        runs[runner] = expected
        assert.equal(checkCounter('original', runs), null)
    }
})

test('compare writes in order against the oracle even when two runners agree on an error', () => {
    const runs = observations(expected.replace(second, altered))
    runs.interpreter = expected.replace('count=8', 'count=9')
    assert.deepEqual(checkCounter('original', runs), {
        write: 2,
        runner: 'native',
        expected: second,
        actual: altered
    })
})

test('keep missing, extra and unterminated Counter writes distinct', () => {
    const runs = observations(expected)
    const last = expected.trimEnd().split('\n').at(-1)
    for (const [stdout, write, before, after] of [
        [expected.slice(0, -last.length - 1), 3, last, null],
        [expected + 'extra\n', 4, null, 'extra'],
        [expected.trimEnd(), 3, last + '\n', last],
        [expected + '\n', 4, null, '']
    ]) {
        runs.node = stdout
        assert.deepEqual(checkCounter('original', runs), {
            write,
            runner: 'node',
            expected: before,
            actual: after
        })
    }
})

test('report a missing write before an extra write in an earlier runner', () => {
    const runs = observations(expected)
    runs.interpreter = expected + 'extra\n'
    runs.native = expected.slice(0, expected.indexOf('request=2'))
    assert.deepEqual(checkCounter('original', runs), {
        write: 3,
        runner: 'native',
        expected: expected.trimEnd().split('\n').at(-1),
        actual: null
    })
    runs.native = expected + 'later\n'
    assert.deepEqual(checkCounter('original', runs), {
        write: 4,
        runner: 'interpreter',
        expected: null,
        actual: 'extra'
    })
})

test('report a runner error separately from the shared Counter mutation', async () => {
    assert.match(
        mutate(await readFile(new URL('./main.rt', import.meta.url), 'utf8')),
        /self\.last = q \+ 1;/
    )
    const mutated = expected.replaceAll('last=1', 'last=2').replace('true last=2 count=8', 'false last=2 count=7')
    const runs = observations(mutated)
    assert.deepEqual(checkCounter('mutant', runs), {
        request: 1,
        expected: 'request=1 accepted=true last=1 count=7',
        actual: 'request=1 accepted=true last=2 count=7'
    })
    runs.node = mutated.replace('count=7\nrequest=2', 'count=8\nrequest=2')
    assert.deepEqual(checkCounter('mutant', runs), {
        write: 2,
        runner: 'node',
        expected: 'request=1 accepted=false last=2 count=7',
        actual: 'request=1 accepted=false last=2 count=8'
    })
})
