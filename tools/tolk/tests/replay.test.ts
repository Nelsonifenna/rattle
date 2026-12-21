import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseUnique } from '../src/json.ts'

test('duplicate JSON keys are rejected at every depth', () => {
    assert.throws(() => parseUnique('{"schema":1,"schema":1}'))
    assert.throws(() => parseUnique('{"x":{"y":1,"y":2}}'))
    assert.doesNotThrow(() => parseUnique('{"x":[{"y":1},{"y":2}]}'))
})

test('JSON parser preflight rejects malformed and trailing input', () => {
    for (const raw of ['{', '{"x":}', '{"x":1} trailing', '[1,,2]']) assert.throws(() => parseUnique(raw))
    assert.doesNotThrow(() => parseUnique('{"x":"quoted \\\" key"}'))
})
