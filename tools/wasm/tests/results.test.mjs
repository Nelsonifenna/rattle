import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyCases } from './results.mjs'

test('Reject incomplete evidence, disagreement and a wrong first write', () => {
    const { cases } = JSON.parse(readFileSync('wasm-summary.json'))
    verifyCases(cases)
    for (const edit of [
        (rows) => rows.pop(),
        (rows) => (rows[1] = rows[0]),
        (rows) => delete rows[0].mir,
        (rows) => delete rows[0].interpreter.outcome,
        (rows) => (rows[0].node.stdout = '0'.repeat(64)),
        (rows) => (rows[1].node.reason = 'trap'),
        (rows) => (rows.at(-1).native.code = 1),
        (rows) => (rows.at(-1).firstDifference.request = 3)
    ]) {
        const rows = structuredClone(cases)
        edit(rows)
        assert.throws(() => verifyCases(rows))
    }
})
