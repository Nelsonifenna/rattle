import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fused } from '../host.mjs'

test('Round only after cancellation in both formats', () => {
    for (const single of [true, false]) {
        const epsilon = 2 ** (single ? -23 : -52)
        const tiny = 2 ** (single ? -149 : -1074)
        const max = single ? (2 - epsilon) * 2 ** 127 : Number.MAX_VALUE
        assert.equal(fused(1 + epsilon, 1 - epsilon, -1, single), -(epsilon ** 2))
        assert.equal(fused(max, 2, -max, single), max)
        assert.equal(fused(tiny, 0.5, tiny, single), 2 * tiny)
        assert.equal(fused(-tiny, 0.5, 0, single), -0)
        assert.equal(fused(-0, 2, -0, single), -0)
        assert.equal(fused(max, max, -Infinity, single), -Infinity)
        assert.ok(Number.isNaN(fused(Infinity, 0, 1, single)))
    }
})
