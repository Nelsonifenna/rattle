import assert from 'node:assert/strict'
import { Ajv2020 } from 'ajv/dist/2020.js'
import schema from '../../schemas/report.schema.json' with { type: 'json' }

const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(schema)

export function assertReport(r: any, command: 'check' | 'replay') {
    assert(valid(r as unknown), JSON.stringify(valid.errors))
    assert.equal(r.command, command)
    assert.equal(r.case, 'single')
    assert.equal(r.traceIndex, 2)
    assert.equal(r.lt, '3000000')
    assert.equal(r.instance, 'c')
    assert.deepEqual(r.message, { type: 'Add', q: '1', delta: '7' })
    assert.equal(r.lastMatchingStep, null)
    assert.deepEqual(r.causalPath, [r.fullTrace[2]])
    assert.deepEqual(r.shortestFailingPrefix, r.fullTrace.slice(0, 3))
    assert.deepEqual(r.uncheckedSuffix, [r.fullTrace[3]])
    assert.equal(r.fullTrace.length, 4)
    assert(
        r.getterAssertions.some(
            (a: any) => a.test === 'test single' && a.getter === 'current' && a.expected === '7'
        )
    )
    assert.equal(r.additionalTests.length, command === 'check' ? 0 : 2)
    assert.deepEqual(r.uncheckedAmounts, [])
}
