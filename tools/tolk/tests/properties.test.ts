import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateProperties } from '../src/properties.ts'
import type { Property } from '../src/properties.ts'
import type { SnapshotCase } from '../src/snapshot-types.ts'

const rule: Property = {
    id: 'counter',
    precondition: { path: '/request/enabled', op: 'eq', value: 'true' },
    assertion: { path: '/counter', op: 'gte', value: '2' },
    scope: { messages: [1, 2] }
}
const evidence = {
    artifact: 'a'.repeat(64),
    assumptions: [],
    replays: { c: 'run again' },
    cases: [{ id: 'c', account: { code: { hash: 'b'.repeat(64) } }, messages: [{}, {}] } as SnapshotCase],
    coverage: {
        c: {
            observations: [1, 2].map((step) => ({
                step,
                transaction: 'c'.repeat(64),
                lt: String(step),
                request: { enabled: 'true' },
                state: { '/counter': String(3 - step) },
                exit: 0,
                sends: []
            }))
        }
    }
}
test('Only an admissible observation can refute the claim', () => {
    const check = (p: Property) => evaluateProperties([p], evidence)[0]
    assert.equal(check(rule).outcome, 'COUNTEREXAMPLE')
    assert.equal(check({ ...rule, diagnostic: true }).outcome, 'WARNING')
    assert.equal(check({ ...rule, selected: false }).outcome, 'NOT_CHECKED')
    for (const p of [
        { ...rule, scope: { messages: [1] } },
        { ...rule, scope: { messages: [3] } },
        { ...rule, precondition: { ...rule.precondition, value: 'false' } },
        { ...rule, assertion: { ...rule.assertion, path: '/absent' } },
        { ...rule, assertion: { ...rule.assertion, value: 'bad integer' } }
    ])
        assert.equal(check(p).outcome, 'UNKNOWN')
    assert.equal(evaluateProperties([rule], { ...evidence, selected: 'd' })[0].outcome, 'NOT_CHECKED')
})
test('Keep the stopping point for incomplete execution', () => {
    for (const interrupted of ['unsupported instruction', 'time limit']) {
        const result = evaluateProperties([rule], { ...evidence, coverage: {}, interrupted })[0]
        assert.equal(result.outcome, 'UNKNOWN')
        assert.equal('stoppingPoint' in result && result.stoppingPoint, interrupted)
    }
})
