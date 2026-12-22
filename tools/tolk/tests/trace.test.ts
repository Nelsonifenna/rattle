import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readCase } from '../src/trace.ts'

test('readCase rejects missing trace evidence with integrity exit', () => {
    const item = { id: 'missing', test: 'missing', deploy: [], initial: {}, roots: [] }
    const manifest = {
        schema: 1,
        profile: 'ton-internal-v1',
        manifest: '',
        model: '',
        roles: {},
        cases: [item],
        routes: [],
        limits: { transactionsPerCase: 256, traceBytesPerCase: 16777216 }
    } as const
    assert.throws(() => readCase('/definitely-not-present', item, manifest as any), {
        exit: 5,
        code: 'TRACE_MISSING',
        message: 'Missing build/junit',
        details: { path: 'build/junit' }
    })
})
