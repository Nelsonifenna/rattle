import assert from 'node:assert/strict'
import test from 'node:test'
import {
    compareLedgers,
    entriesFromLinkedTransactions,
    reconcileLedger,
    type Ledger,
    type LedgerEntry,
    type LedgerSnapshot
} from '../src/ledger.ts'

const window = { from: 10, to: 20 }

function snapshot(partial: Partial<LedgerSnapshot> = {}): LedgerSnapshot {
    return {
        account: 'a',
        asset: 'TON',
        unit: 'nanotons',
        owner: 'alice',
        before: 0n,
        after: 0n,
        beforePosition: window.from,
        afterPosition: window.to,
        ...partial
    }
}

function entry(partial: Partial<LedgerEntry> = {}): LedgerEntry {
    return {
        id: 'e1',
        kind: 'credit',
        account: 'a',
        asset: 'TON',
        unit: 'nanotons',
        owner: 'alice',
        amount: 0n,
        evidence: ['receipt', 'snapshot'],
        receipt: 'r1',
        position: 15,
        ...partial
    }
}

function group(ledger: Ledger, owner: string, asset = 'TON', unit = 'nanotons') {
    const found = ledger.groups.find((row) => row.owner === owner && row.asset === asset && row.unit === unit)
    assert.ok(found, `missing group for ${asset} ${unit} ${owner}`)
    return found
}

test('counts an owner balance once across receipts, including a returned remainder', () => {
    const ledger = reconcileLedger(
        window,
        [snapshot({ before: 100n, after: 30n }), snapshot({ account: 'b', owner: 'bob', after: 60n })],
        [
            entry({ id: 'send', kind: 'instruction', amount: -100n }),
            entry({
                id: 'receive',
                account: 'b',
                owner: 'bob',
                amount: 60n
            }),
            entry({ id: 'return', kind: 'return', amount: 35n, receipt: 'r2' }),
            entry({ id: 'fee', kind: 'fee', amount: -5n, receipt: 'r2' })
        ]
    )
    assert.equal(ledger.groups.length, 2)
    const alice = group(ledger, 'alice')
    assert.equal(alice.before, 100n)
    assert.equal(alice.after, 30n)
    assert.equal(alice.observedChange, -70n)
    assert.equal(alice.confirmed, -70n)
    assert.equal(alice.difference, 0n)
    assert.deepEqual(
        alice.receipts.map((row) => [row.receipt, row.confirmed]),
        [
            ['r1', -100n],
            ['r2', 30n]
        ]
    )
    assert.equal(group(ledger, 'bob').difference, 0n)
    assert.deepEqual(ledger.grandTotals, [
        {
            asset: 'TON',
            unit: 'nanotons',
            before: 100n,
            after: 90n,
            observedChange: -10n,
            confirmed: -10n,
            unconfirmed: 0n,
            outstanding: 0n,
            outstandingOwedToOwner: 0n,
            outstandingOwedByOwner: 0n,
            inTransit: 0n,
            difference: 0n,
            complete: true
        }
    ])
})

test('compares the snapshot with the sum of confirmed entries per asset, unit and owner', () => {
    const ledger = reconcileLedger(
        window,
        [
            snapshot({ after: 50n }),
            snapshot({ account: 'a2', unit: 'microtons', after: 5n }),
            snapshot({ account: 'a3', asset: 'USDT', after: 7n })
        ],
        [
            entry({ id: 'one', amount: 20n }),
            entry({ id: 'two', amount: 20n, receipt: 'r2' }),
            entry({ id: 'micro', account: 'a2', unit: 'microtons', amount: 5n }),
            entry({ id: 'usdt', account: 'a3', asset: 'USDT', amount: 7n })
        ]
    )
    const alice = group(ledger, 'alice')
    assert.equal(alice.confirmed, 40n)
    assert.equal(alice.difference, -10n)
    assert.equal(group(ledger, 'alice', 'TON', 'microtons').difference, 0n)
    assert.equal(group(ledger, 'alice', 'USDT').difference, 0n)
})

test('sums several accounts of one owner into one row', () => {
    const ledger = reconcileLedger(
        window,
        [
            snapshot({ account: 'a1', before: 10n, after: 15n }),
            snapshot({ account: 'a2', before: 20n, after: 25n })
        ],
        [
            entry({ id: 'one', account: 'a1', amount: 5n }),
            entry({ id: 'two', account: 'a2', amount: 5n, receipt: 'r2' })
        ]
    )
    assert.equal(ledger.groups.length, 1)
    assert.equal(ledger.groups[0].before, 30n)
    assert.equal(ledger.groups[0].after, 40n)
    assert.equal(ledger.groups[0].difference, 0n)
})

test('reports unexplained changes for every observed owner and asset', () => {
    const ledger = reconcileLedger(
        window,
        [
            snapshot({ before: 100n, after: 0n }),
            snapshot({ account: 'b', owner: 'bob', after: 100n }),
            snapshot({ account: 'a2', asset: 'USDT', after: 7n })
        ],
        []
    )
    assert.equal(ledger.groups.length, 3)
    assert.equal(group(ledger, 'alice').difference, 100n)
    assert.equal(group(ledger, 'bob').difference, -100n)
    assert.equal(group(ledger, 'alice', 'USDT').difference, -7n)
})

test('merges later evidence for a known id in either order and counts it once', () => {
    const callOnly = entry({ amount: 60n, evidence: ['call'], receipt: undefined })
    const confirming = entry({ amount: 60n, evidence: ['receipt', 'snapshot'] })
    for (const entries of [
        [callOnly, confirming],
        [confirming, callOnly]
    ]) {
        const ledger = reconcileLedger(window, [snapshot({ after: 60n })], entries)
        const alice = group(ledger, 'alice')
        assert.equal(alice.credit, 60n)
        assert.equal(alice.confirmed, 60n)
        assert.equal(alice.unconfirmed, 0n)
        assert.equal(alice.difference, 0n)
        assert.deepEqual(
            alice.receipts.map((row) => row.receipt),
            ['r1']
        )
    }
})

test('rejects a repeated id with a conflicting amount, asset or owner', () => {
    const base = entry({ amount: 60n })
    for (const conflict of [
        entry({ amount: 61n }),
        entry({ amount: 60n, asset: 'USDT' }),
        entry({ amount: 60n, owner: 'bob' }),
        entry({ amount: 60n, unit: 'microtons' }),
        entry({ amount: 60n, kind: 'return' }),
        entry({ amount: 60n, receipt: 'r2' })
    ]) {
        assert.throws(
            () => reconcileLedger(window, [snapshot({ after: 60n })], [base, conflict]),
            /conflicting ledger entry e1/
        )
    }
})

test('compares confirmed, unconfirmed and outstanding amounts per group', () => {
    const before = reconcileLedger(
        window,
        [snapshot({ after: 10n }), snapshot({ account: 'b', owner: 'bob' })],
        [
            entry({ id: 'credit', amount: 10n }),
            entry({
                id: 'owed',
                kind: 'obligation',
                amount: 25n,
                evidence: ['call'],
                receipt: undefined
            })
        ]
    )
    const after = reconcileLedger(
        window,
        [snapshot({ after: 10n }), snapshot({ account: 'b', owner: 'bob' })],
        [
            entry({ id: 'credit', amount: 10n, evidence: ['call'], receipt: undefined }),
            entry({
                id: 'owed',
                kind: 'obligation',
                account: 'b',
                owner: 'bob',
                amount: 25n,
                evidence: ['call'],
                receipt: undefined
            })
        ]
    )
    const compared = compareLedgers(before, after)
    const alice = compared.differences.find((row) => row.owner === 'alice')
    const bob = compared.differences.find((row) => row.owner === 'bob')
    assert.ok(alice && bob)
    assert.equal(alice.confirmed, -10n)
    assert.equal(alice.unconfirmed, 10n)
    assert.equal(alice.outstanding, -25n)
    assert.equal(alice.inTransit, -25n)
    assert.equal(bob.outstanding, 25n)
    assert.equal(bob.inTransit, 25n)
    assert.equal(compared.grandTotalsBefore[0].outstanding, 25n)
    assert.equal(compared.grandTotalsAfter[0].outstanding, 25n)
})

test('discharges an obligation only on confirming evidence, with no offset trick', () => {
    const settled = reconcileLedger(
        window,
        [snapshot({ after: 25n })],
        [entry({ kind: 'obligation', amount: 25n })]
    )
    assert.equal(group(settled, 'alice').confirmed, 25n)
    assert.equal(group(settled, 'alice').outstanding, 0n)
    assert.equal(group(settled, 'alice').inTransit, 0n)
    assert.equal(group(settled, 'alice').difference, 0n)

    const callOnly = reconcileLedger(
        window,
        [snapshot({ after: -25n })],
        [
            entry({
                id: 'owed',
                kind: 'obligation',
                amount: 25n,
                evidence: ['call', 'notification'],
                receipt: undefined
            }),
            entry({ id: 'offset', amount: -25n })
        ]
    )
    const alice = group(callOnly, 'alice')
    assert.equal(alice.confirmed, -25n)
    assert.equal(alice.outstanding, 25n)
    assert.equal(alice.inTransit, 25n)
    assert.equal(alice.difference, 0n)
})

test('requires a nonempty receipt reference and receipt evidence to confirm', () => {
    for (const partial of [
        { receipt: undefined },
        { receipt: '' },
        { receipt: '   ' },
        { evidence: ['snapshot'] as LedgerEntry['evidence'] },
        { evidence: ['receipt'] as LedgerEntry['evidence'] }
    ]) {
        const ledger = reconcileLedger(
            window,
            [snapshot({ after: 10n })],
            [entry({ amount: 10n, ...partial })]
        )
        assert.equal(group(ledger, 'alice').confirmed, 0n)
        assert.equal(group(ledger, 'alice').unconfirmed, 10n)
        assert.equal(group(ledger, 'alice').difference, -10n)
    }
})

test('applies the observation window to entry and snapshot positions', () => {
    assert.throws(() => reconcileLedger({ from: 20, to: 10 }, [], []), /inverted or empty/)
    assert.throws(() => reconcileLedger({ from: 10, to: 10 }, [], []), /inverted or empty/)
    for (const position of [9, 10, 21]) {
        assert.throws(
            () => reconcileLedger(window, [snapshot({ after: 1n })], [entry({ amount: 1n, position })]),
            /outside the window/
        )
    }
    const atEnd = reconcileLedger(
        window,
        [snapshot({ after: 1n })],
        [entry({ amount: 1n, position: window.to })]
    )
    assert.equal(group(atEnd, 'alice').difference, 0n)
    assert.throws(() => reconcileLedger(window, [snapshot({ beforePosition: 9 })], []), /outside the window/)
    assert.throws(() => reconcileLedger(window, [snapshot({ afterPosition: 21 })], []), /outside the window/)
    assert.throws(
        () => reconcileLedger(window, [snapshot({ beforePosition: undefined })], []),
        /needs a position/
    )
})

test('keeps grand totals apart by asset and unit', () => {
    const ledger = reconcileLedger(
        window,
        [
            snapshot({ after: 10n }),
            snapshot({ account: 'a2', unit: 'microtons', after: 3n }),
            snapshot({ account: 'a3', asset: 'USDT', after: 7n })
        ],
        [
            entry({ id: 'ton', amount: 10n }),
            entry({ id: 'micro', account: 'a2', unit: 'microtons', amount: 3n }),
            entry({ id: 'usdt', account: 'a3', asset: 'USDT', amount: 7n })
        ]
    )
    assert.deepEqual(
        ledger.grandTotals.map((row) => [row.asset, row.unit, row.after]),
        [
            ['TON', 'microtons', 3n],
            ['TON', 'nanotons', 10n],
            ['USDT', 'nanotons', 7n]
        ]
    )
})

test('counts a duplicate snapshot once and rejects a conflicting one', () => {
    const ledger = reconcileLedger(
        window,
        [
            snapshot({ before: 10n, after: undefined, afterPosition: undefined }),
            snapshot({ before: undefined, beforePosition: undefined, after: 15n }),
            snapshot({ before: 10n, after: 15n }),
            snapshot({ before: 10n, after: 15n })
        ],
        [entry({ amount: 5n })]
    )
    assert.equal(ledger.groups.length, 1)
    assert.equal(group(ledger, 'alice').before, 10n)
    assert.equal(group(ledger, 'alice').after, 15n)
    assert.equal(group(ledger, 'alice').difference, 0n)
    assert.throws(
        () => reconcileLedger(window, [snapshot({ after: 15n }), snapshot({ after: 16n })], []),
        /conflicting ledger snapshot after balance/
    )
})

test('reports inTransit as the signed outstanding amount without adding it again', () => {
    const ledger = reconcileLedger(
        window,
        [snapshot()],
        [
            entry({
                kind: 'obligation',
                amount: -30n,
                evidence: ['call'],
                receipt: undefined
            })
        ]
    )
    const alice = group(ledger, 'alice')
    assert.equal(alice.outstanding, -30n)
    assert.equal(alice.inTransit, -30n)
    assert.equal(alice.confirmed, 0n)
    assert.equal(alice.difference, 0n)
    assert.equal(ledger.grandTotals[0].inTransit, -30n)
    assert.equal(ledger.grandTotals[0].difference, 0n)
})
test('checks each account before summing an owner', () => {
    const snapshots = [
        snapshot({ account: 'a1', before: 100n, after: 0n }),
        snapshot({ account: 'a2', before: 0n, after: 100n })
    ]
    const correct = reconcileLedger(window, snapshots, [
        entry({ id: 'a1-credit', account: 'a1', amount: -100n }),
        entry({ id: 'a2-credit', account: 'a2', amount: 100n, receipt: 'r2' })
    ])
    const moved = reconcileLedger(window, snapshots, [
        entry({ id: 'a1-credit', account: 'a2', amount: -100n }),
        entry({ id: 'a2-credit', account: 'a1', amount: 100n, receipt: 'r2' })
    ])
    assert.equal(group(correct, 'alice').difference, 0n)
    assert.deepEqual(
        group(moved, 'alice').accounts.map((row) => [row.account, row.difference]),
        [
            ['a1', 200n],
            ['a2', -200n]
        ]
    )
    const differences = compareLedgers(correct, moved).differences
    assert.equal(differences.length, 1)
    assert.deepEqual(
        differences[0].accountDifferences.map((row) => [row.account, row.confirmed]),
        [
            ['a1', 200n],
            ['a2', -200n]
        ]
    )
})
test('marks missing balances incomplete instead of zero', () => {
    const missingBefore = reconcileLedger(
        window,
        [snapshot({ before: undefined, beforePosition: undefined, after: 60n })],
        [entry({ amount: 60n })]
    )
    assert.equal(group(missingBefore, 'alice').before, undefined)
    assert.equal(group(missingBefore, 'alice').observedChange, undefined)
    assert.equal(group(missingBefore, 'alice').difference, undefined)
    assert.equal(group(missingBefore, 'alice').complete, false)
    assert.equal(missingBefore.grandTotals[0].complete, false)
    const missingAfter = reconcileLedger(
        window,
        [snapshot({ before: 0n, after: undefined, afterPosition: undefined })],
        [entry({ amount: 60n })]
    )
    assert.equal(group(missingAfter, 'alice').after, undefined)
    assert.equal(group(missingAfter, 'alice').confirmed, 0n)
    assert.equal(group(missingAfter, 'alice').unconfirmed, 60n)
})
test('keeps open obligations apart and settles them in parts', () => {
    const callOnly = reconcileLedger(
        window,
        [snapshot()],
        [
            entry({ id: 'owed-to', kind: 'obligation', amount: 25n, evidence: ['call'], receipt: undefined }),
            entry({ id: 'owed-by', kind: 'obligation', amount: -25n, evidence: ['call'], receipt: undefined })
        ]
    )
    assert.equal(group(callOnly, 'alice').outstanding, 0n)
    assert.equal(group(callOnly, 'alice').outstandingOwedToOwner, 25n)
    assert.equal(group(callOnly, 'alice').outstandingOwedByOwner, -25n)
    assert.deepEqual(
        group(callOnly, 'alice').openObligations.map((row) => row.id),
        ['owed-to', 'owed-by']
    )
    assert.equal(compareLedgers(reconcileLedger(window, [snapshot()], []), callOnly).differences.length, 1)
})
test('builds entries from a linked chain and settles by receipt', () => {
    const snapshots = [
        snapshot({ account: 'a', asset: 'JET', before: 100n, after: 40n }),
        snapshot({ account: 'b', asset: 'JET', owner: 'bob', before: 0n, after: 0n }),
        snapshot({ account: 'c', asset: 'JET', owner: 'carol', before: 0n, after: 60n }),
        snapshot({ account: 'a', asset: 'TON', before: 10n, after: 9n })
    ]
    const transactions = [
        {
            id: 'tx0',
            position: 11,
            callOnly: true,
            entries: [
                {
                    id: 'owed',
                    account: 'c',
                    asset: 'JET',
                    unit: 'nanotons',
                    owner: 'carol',
                    kind: 'obligation' as const,
                    amount: 100n
                }
            ]
        },
        {
            id: 'tx1',
            parentId: 'tx0',
            position: 12,
            entries: [
                {
                    id: 'send',
                    account: 'a',
                    asset: 'JET',
                    unit: 'nanotons',
                    owner: 'alice',
                    kind: 'instruction' as const,
                    amount: -100n
                }
            ]
        },
        {
            id: 'tx2',
            parentId: 'tx1',
            position: 13,
            entries: [
                {
                    id: 'b-in',
                    account: 'b',
                    asset: 'JET',
                    unit: 'nanotons',
                    owner: 'bob',
                    kind: 'credit' as const,
                    amount: 100n
                },
                {
                    id: 'b-out',
                    account: 'b',
                    asset: 'JET',
                    unit: 'nanotons',
                    owner: 'bob',
                    kind: 'instruction' as const,
                    amount: -100n
                }
            ]
        },
        {
            id: 'tx3',
            parentId: 'tx2',
            position: 14,
            entries: [
                {
                    id: 'c-credit',
                    account: 'c',
                    asset: 'JET',
                    unit: 'nanotons',
                    owner: 'carol',
                    kind: 'credit' as const,
                    amount: 60n,
                    settles: 'owed'
                },
                {
                    id: 'a-return',
                    account: 'a',
                    asset: 'JET',
                    unit: 'nanotons',
                    owner: 'alice',
                    kind: 'return' as const,
                    amount: 40n,
                    settles: 'owed'
                },
                {
                    id: 'a-fee',
                    account: 'a',
                    asset: 'TON',
                    unit: 'nanotons',
                    owner: 'alice',
                    kind: 'fee' as const,
                    amount: -1n
                }
            ]
        }
    ]
    const entries = entriesFromLinkedTransactions(transactions, snapshots)
    const ledger = reconcileLedger(window, snapshots, entries)
    assert.equal(group(ledger, 'alice', 'JET').difference, 0n)
    assert.equal(group(ledger, 'carol', 'JET').outstanding, 0n)
    assert.equal(group(ledger, 'carol', 'JET').difference, 0n)
    assert.equal(group(ledger, 'alice', 'TON').fee, -1n)
    assert.equal(group(ledger, 'alice', 'TON').credit, 0n)
    const withoutClosing = snapshots.filter((row) => row.account !== 'c')
    const incomplete = reconcileLedger(
        window,
        withoutClosing,
        entriesFromLinkedTransactions(transactions, withoutClosing)
    )
    assert.equal(group(incomplete, 'carol', 'JET').unconfirmed, 60n)
    assert.equal(group(incomplete, 'carol', 'JET').outstanding, 60n)
    const repeated = reconcileLedger(
        window,
        snapshots,
        entriesFromLinkedTransactions([...transactions, transactions[3]], snapshots)
    )
    assert.equal(group(repeated, 'carol', 'JET').confirmed, 60n)
})
test('detects credits on the wrong account, owner or asset', () => {
    const snapshots = [
        snapshot({ account: 'a1', before: 0n, after: 0n }),
        snapshot({ account: 'a2', before: 0n, after: 60n }),
        snapshot({ account: 'b', owner: 'bob', before: 0n, after: 0n })
    ]
    const correct = reconcileLedger(window, snapshots, [entry({ id: 'credit', account: 'a2', amount: 60n })])
    for (const wrong of [
        entry({ id: 'credit', account: 'a1', amount: 60n }),
        entry({ id: 'credit', account: 'a2', owner: 'bob', amount: 60n }),
        entry({ id: 'credit', account: 'a2', asset: 'JET', amount: 60n })
    ]) {
        assert.notEqual(
            compareLedgers(correct, reconcileLedger(window, snapshots, [wrong])).differences.length,
            0
        )
    }
    assert.throws(
        () =>
            entriesFromLinkedTransactions([{ id: 'tx', parentId: 'missing', position: 12, entries: [] }], []),
        /unknown parent/
    )
})
test('compares receipt and account moves that leave group totals unchanged', () => {
    const snapshots = [snapshot({ account: 'a1' }), snapshot({ account: 'a2' })]
    const receipt = compareLedgers(
        reconcileLedger(window, snapshots, [entry({ account: 'a1', amount: 60n })]),
        reconcileLedger(window, snapshots, [entry({ account: 'a1', amount: 60n, receipt: 'r2' })])
    )
    assert.deepEqual(
        receipt.differences[0].receiptDifferences.map((row) => [row.receipt, row.confirmed]),
        [
            ['r1', -60n],
            ['r2', 60n]
        ]
    )
    const unconfirmed = { evidence: ['call'] as LedgerEntry['evidence'], receipt: undefined }
    const moved = compareLedgers(
        reconcileLedger(window, snapshots, [entry({ account: 'a1', amount: 60n, ...unconfirmed })]),
        reconcileLedger(window, snapshots, [entry({ account: 'a2', amount: 60n, ...unconfirmed })])
    )
    assert.deepEqual(
        moved.differences[0].accountDifferences.map((row) => [row.account, row.unconfirmed]),
        [
            ['a1', -60n],
            ['a2', 60n]
        ]
    )
    const owed = compareLedgers(
        reconcileLedger(window, snapshots, [
            entry({ account: 'a1', kind: 'obligation', amount: 60n, ...unconfirmed })
        ]),
        reconcileLedger(window, snapshots, [
            entry({ account: 'a2', kind: 'obligation', amount: 60n, ...unconfirmed })
        ])
    )
    assert.deepEqual(
        owed.differences[0].accountDifferences.map((row) => [row.account, row.outstanding]),
        [
            ['a1', -60n],
            ['a2', 60n]
        ]
    )
})
test('rejects settling an obligation before it exists or when it is zero', () => {
    const owed = entry({
        id: 'owed',
        kind: 'obligation',
        amount: 60n,
        evidence: ['call'],
        receipt: undefined,
        position: 19
    })
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [snapshot({ after: 60n })],
                [owed, entry({ id: 'pay', amount: 60n, settles: 'owed', position: 11 })]
            ),
        /before it exists/
    )
    const samePosition = reconcileLedger(
        window,
        [snapshot({ after: 60n })],
        [{ ...owed, position: 15 }, entry({ id: 'pay', amount: 60n, settles: 'owed' })]
    )
    assert.equal(group(samePosition, 'alice').outstanding, 0n)
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [snapshot({ after: 60n })],
                [
                    entry({
                        id: 'owed',
                        kind: 'obligation',
                        amount: 0n,
                        evidence: ['call'],
                        receipt: undefined
                    }),
                    entry({ id: 'pay', amount: 60n, settles: 'owed' })
                ]
            ),
        /over-settles/
    )
})
test('counts a repeated linked transaction once when its entries are reordered', () => {
    const base = { account: 'a', asset: 'TON', unit: 'nanotons', owner: 'alice' }
    const entries = entriesFromLinkedTransactions(
        [
            {
                id: 'tx',
                position: 12,
                entries: [
                    { ...base, id: 'x', kind: 'credit' as const, amount: 60n },
                    { ...base, id: 'y', kind: 'fee' as const, amount: -1n }
                ]
            },
            {
                position: 12,
                id: 'tx',
                callOnly: false,
                entries: [
                    { ...base, id: 'y', kind: 'fee' as const, amount: -1n },
                    { ...base, id: 'x', kind: 'credit' as const, amount: 60n }
                ]
            }
        ],
        [snapshot({ after: 59n })]
    )
    assert.equal(entries.length, 2)
    assert.equal(group(reconcileLedger(window, [snapshot({ after: 59n })], entries), 'alice').confirmed, 59n)
})
test('trims identity fields so padded duplicates are one row', () => {
    const ledger = reconcileLedger(
        window,
        [snapshot({ account: ' a ', owner: ' alice ', after: 60n }), snapshot({ after: 60n })],
        [entry({ account: 'a ', owner: ' alice', amount: 60n })]
    )
    assert.equal(ledger.groups.length, 1)
    assert.equal(group(ledger, 'alice').confirmed, 60n)
    assert.equal(ledger.grandTotals[0].after, 60n)
    const linked = entriesFromLinkedTransactions(
        [
            { id: ' tx ', position: 12, entries: [] },
            {
                id: 'child',
                parentId: ' tx',
                position: 13,
                entries: [
                    {
                        id: ' x ',
                        account: ' a',
                        asset: 'TON ',
                        unit: ' nanotons',
                        owner: 'alice ',
                        kind: 'credit' as const,
                        amount: 60n
                    }
                ]
            }
        ],
        [snapshot({ after: 60n })]
    )
    assert.equal(linked[0].receipt, 'child')
    assert.deepEqual(linked[0].evidence, ['receipt', 'snapshot'])
})

test('reports amounts for groups present in only one ledger', () => {
    const bob = reconcileLedger(
        window,
        [snapshot({ account: 'b', owner: 'bob', after: 60n })],
        [entry({ account: 'b', owner: 'bob', amount: 60n })]
    )
    const carol = reconcileLedger(
        window,
        [snapshot({ account: 'b', owner: 'carol', after: 60n })],
        [entry({ account: 'b', owner: 'carol', amount: 60n })]
    )
    const changedOwner = compareLedgers(bob, carol).differences
    assert.equal(changedOwner.length, 2)
    const bobRow = changedOwner.find((row) => row.owner === 'bob')
    const carolRow = changedOwner.find((row) => row.owner === 'carol')
    assert.equal(bobRow?.credit, -60n)
    assert.equal(bobRow?.confirmed, -60n)
    assert.equal(bobRow?.unconfirmed, 0n)
    assert.equal(bobRow?.outstanding, 0n)
    assert.equal(carolRow?.credit, 60n)
    assert.equal(carolRow?.confirmed, 60n)
    assert.equal(carolRow?.unconfirmed, 0n)
    assert.equal(carolRow?.outstanding, 0n)
    assert.equal((bobRow?.credit ?? 0n) + (carolRow?.credit ?? 0n), 0n)
    for (const row of changedOwner) {
        assert.equal(row.before, undefined)
        assert.equal(row.after, undefined)
        assert.equal(row.observedChange, undefined)
        assert.equal(row.difference, undefined)
    }
    const jetton = reconcileLedger(
        window,
        [snapshot({ account: 'b', owner: 'bob', asset: 'JETTON', after: 60n })],
        [entry({ account: 'b', owner: 'bob', asset: 'JETTON', amount: 60n })]
    )
    const changedAsset = compareLedgers(bob, jetton).differences
    assert.equal(changedAsset.find((row) => row.asset === 'TON')?.credit, -60n)
    assert.equal(changedAsset.find((row) => row.asset === 'JETTON')?.credit, 60n)
    const empty = reconcileLedger(window, [], [])
    const incomplete = reconcileLedger(
        window,
        [snapshot({ account: 'b', owner: 'bob', before: undefined, beforePosition: undefined, after: 60n })],
        [entry({ account: 'b', owner: 'bob', amount: 60n, evidence: ['call'], receipt: undefined })]
    )
    const [row] = compareLedgers(empty, incomplete).differences
    assert.equal(row?.credit, 60n)
    assert.equal(row?.unconfirmed, 60n)
    assert.equal(row?.confirmed, 0n)
    assert.equal(row?.before, undefined)
    assert.equal(row?.after, undefined)
})

test('keeps an obligation from an executed transaction open until settled', () => {
    const snapshots = [
        snapshot({ account: 'a', owner: 'alice', before: 100n, after: 0n }),
        snapshot({ account: 'b', owner: 'bob', after: 60n })
    ]
    const linked = (
        id: string,
        account: string,
        owner: string,
        kind: 'instruction' | 'obligation' | 'credit',
        amount: bigint,
        settles?: string
    ) => ({ id, account, asset: 'TON', unit: 'nanotons', owner, kind, amount, settles })
    const created = {
        id: 'tx-create',
        position: 11,
        entries: [
            linked('send', 'a', 'alice', 'instruction', -100n),
            linked('owed', 'b', 'bob', 'obligation', 100n)
        ]
    }
    const paid = {
        id: 'tx-pay',
        parentId: 'tx-create',
        position: 16,
        entries: [linked('pay', 'b', 'bob', 'credit', 60n, 'owed')]
    }
    const entries = entriesFromLinkedTransactions([created, paid], snapshots)
    const obligation = entries.find((row) => row.id === 'owed')
    assert.deepEqual(obligation?.evidence, ['call'])
    assert.equal(obligation?.receipt, undefined)
    assert.equal(entries.find((row) => row.id === 'send')?.receipt, 'tx-create')
    const beforePayment = reconcileLedger(
        window,
        [snapshots[0], snapshot({ account: 'b', owner: 'bob', after: 0n })],
        entriesFromLinkedTransactions([created], snapshots)
    )
    assert.equal(group(beforePayment, 'bob').outstanding, 100n)
    assert.equal(group(beforePayment, 'bob').confirmed, 0n)
    const afterPayment = reconcileLedger(window, snapshots, entries)
    assert.equal(group(afterPayment, 'bob').outstanding, 40n)
    assert.equal(group(afterPayment, 'bob').difference, 0n)
    const repeated = entriesFromLinkedTransactions(
        [created, { ...created, entries: [...created.entries].reverse() }],
        snapshots
    )
    assert.equal(repeated.filter((row) => row.id === 'owed').length, 1)
})

test('requires the same owner to settle except for a return', () => {
    const owed = entry({
        id: 'owed',
        kind: 'obligation',
        account: 'c',
        owner: 'carol',
        amount: 60n,
        evidence: ['call'],
        receipt: undefined
    })
    const snapshots = [
        snapshot({ account: 'b', owner: 'bob', after: 60n }),
        snapshot({ account: 'c', owner: 'carol', after: 0n })
    ]
    assert.throws(
        () =>
            reconcileLedger(window, snapshots, [
                owed,
                entry({ id: 'pay', account: 'b', owner: 'bob', amount: 60n, settles: 'owed', position: 16 })
            ]),
        /for another owner/
    )
    assert.throws(
        () =>
            reconcileLedger(window, snapshots, [
                owed,
                entry({
                    id: 'fee-pay',
                    kind: 'fee',
                    account: 'b',
                    owner: 'bob',
                    amount: 60n,
                    settles: 'owed',
                    position: 16
                })
            ]),
        /for another owner/
    )
    const returned = reconcileLedger(
        window,
        [
            snapshot({ account: 'a', owner: 'alice', after: 40n }),
            snapshot({ account: 'b', owner: 'bob', after: 0n })
        ],
        [
            entry({
                id: 'owed-bob',
                kind: 'obligation',
                account: 'b',
                owner: 'bob',
                amount: 100n,
                evidence: ['call'],
                receipt: undefined
            }),
            entry({
                id: 'back',
                kind: 'return',
                account: 'a',
                owner: 'alice',
                amount: 40n,
                settles: 'owed-bob',
                position: 16
            })
        ]
    )
    assert.equal(group(returned, 'bob').outstanding, 60n)
})

test('rejects over-settlement and settlement in the wrong direction', () => {
    const owed = entry({
        id: 'owed',
        kind: 'obligation',
        account: 'b',
        owner: 'bob',
        amount: 100n,
        evidence: ['call'],
        receipt: undefined
    })
    const snapshots = [
        snapshot({ account: 'a', owner: 'alice', after: 0n }),
        snapshot({ account: 'b', owner: 'bob', after: 101n })
    ]
    assert.throws(
        () =>
            reconcileLedger(window, snapshots, [
                owed,
                entry({ id: 'pay', account: 'b', owner: 'bob', amount: 101n, settles: 'owed', position: 16 })
            ]),
        /over-settles/
    )
    assert.throws(
        () =>
            reconcileLedger(window, snapshots, [
                owed,
                entry({
                    id: 'pay-60',
                    account: 'b',
                    owner: 'bob',
                    amount: 60n,
                    settles: 'owed',
                    position: 16
                }),
                entry({
                    id: 'pay-50',
                    account: 'b',
                    owner: 'bob',
                    amount: 50n,
                    settles: 'owed',
                    position: 17
                })
            ]),
        /over-settles/
    )
    assert.throws(
        () =>
            reconcileLedger(window, snapshots, [
                owed,
                entry({
                    id: 'wrong-way',
                    account: 'b',
                    owner: 'bob',
                    amount: -60n,
                    settles: 'owed',
                    position: 16
                })
            ]),
        /direction does not match/
    )
    assert.throws(
        () =>
            reconcileLedger(window, snapshots, [
                owed,
                entry({
                    id: 'back-wrong-way',
                    kind: 'return',
                    account: 'a',
                    owner: 'alice',
                    amount: -40n,
                    settles: 'owed',
                    position: 16
                })
            ]),
        /direction does not match/
    )
})

test('handles neighbouring obligation and comparison cases', () => {
    const empty = reconcileLedger(window, [], [])
    const owed = reconcileLedger(
        window,
        [snapshot({ account: 'b', owner: 'bob', after: 0n })],
        [
            entry({
                id: 'owed',
                kind: 'obligation',
                account: 'b',
                owner: 'bob',
                amount: -25n,
                evidence: ['call'],
                receipt: undefined
            })
        ]
    )
    const [row] = compareLedgers(empty, owed).differences
    assert.equal(row?.obligation, -25n)
    assert.equal(row?.outstanding, -25n)
    assert.equal(row?.outstandingOwedByOwner, -25n)
    const linked = entriesFromLinkedTransactions(
        [
            {
                id: 'tx',
                position: 11,
                entries: [
                    {
                        id: 'owed-neg',
                        account: 'b',
                        asset: 'TON',
                        unit: 'nanotons',
                        owner: 'bob',
                        kind: 'obligation',
                        amount: -25n
                    }
                ]
            }
        ],
        []
    )
    assert.deepEqual(linked[0]?.evidence, ['call'])
    assert.equal(linked[0]?.receipt, undefined)
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [
                    snapshot({ account: 'a', owner: 'alice', after: -25n }),
                    snapshot({ account: 'b', owner: 'bob', after: 0n })
                ],
                [
                    entry({
                        id: 'owed-neg',
                        kind: 'obligation',
                        account: 'b',
                        owner: 'bob',
                        amount: -25n,
                        evidence: ['call'],
                        receipt: undefined
                    }),
                    entry({
                        id: 'pay-neg',
                        kind: 'instruction',
                        account: 'a',
                        owner: 'alice',
                        amount: -25n,
                        settles: 'owed-neg',
                        position: 16
                    })
                ]
            ),
        /for another owner/
    )
})
