import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectSnapshotVersion } from '../src/snapshot-versions.ts'
import type { SnapshotVersion } from '../src/snapshot-versions.ts'

const v = (layout: string, rules: SnapshotVersion['rules'] = []): SnapshotVersion => ({
    codeHash: 'a'.repeat(64),
    model: 'model',
    decoder: 'decoder',
    layout,
    rules
})

test('selects by code hash, effective clock and configuration', () => {
    const version = v('layout', [
        {
            source: 'old',
            interval: { through: 9 },
            configuration: { network: 'main' },
            evidence: 'documented'
        },
        {
            source: 'current',
            interval: { from: 10 },
            configuration: { network: 'main' },
            evidence: 'observed',
            reason: 'seen in traces'
        }
    ])
    const selected = selectSnapshotVersion([version], {
        id: 'case',
        codeHash: 'a'.repeat(64),
        clock: 12,
        configuration: { network: 'main' }
    })
    assert.equal(selected.status, 'selected')
    if (selected.status === 'selected')
        assert.deepEqual(
            selected.applicableRules.map((r) => r.source),
            ['current']
        )
})

test('unknown hashes report missing bindings and do not inherit an older match', () => {
    const selected = selectSnapshotVersion([v('old')], {
        id: 'new',
        codeHash: 'b'.repeat(64),
        clock: 2,
        configuration: {}
    })
    assert.equal(selected.status, 'unknown')
    if (selected.status === 'unknown') assert.equal(selected.diagnostics.length, 4)
})

test('duplicate applicable hash bindings are ambiguous', () => {
    assert.equal(
        selectSnapshotVersion([v('narrow'), v('wide')], {
            id: 'x',
            codeHash: 'a'.repeat(64),
            clock: 1,
            configuration: {}
        }).status,
        'ambiguous'
    )
})
