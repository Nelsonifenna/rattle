import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { checkCounter, mutate } from './check.mjs'

test('counter matches each independent expected state', async () => {
    const expected = await readFile(new URL('./expected.txt', import.meta.url), 'utf8')
    assert.equal(await checkCounter(expected), null)
})

test('counter reports the first write difference', async () => {
    const expected = await readFile(new URL('./expected.txt', import.meta.url), 'utf8')
    assert.match(
        mutate(await readFile(new URL('./main.rt', import.meta.url), 'utf8')),
        /self\.last = q \+ 1;/
    )
    const mutated = expected.replaceAll('last=1', 'last=2')
    assert.deepEqual(await checkCounter(mutated), {
        request: 1,
        expected: 'request=1 accepted=true last=1 count=7',
        actual: 'request=1 accepted=true last=2 count=7'
    })
})
