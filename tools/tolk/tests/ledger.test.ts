import assert from 'node:assert/strict'
import test from 'node:test'
import {
    compareLedgers,
    entriesFromLinkedTransactions,
    reconcileLedger,
    settlementFromDelivery,
    type Ledger,
    type LedgerEntry,
    type LedgerEvidence,
    type LedgerLinkedTransaction,
    type LedgerSnapshot
} from '../src/ledger.ts'
import { deliveryInput, identify, linkDeliveries } from '../src/delivery-links.ts'
import {
    Address,
    beginCell,
    Dictionary,
    loadMessage,
    loadTransaction,
    storeMessage,
    storeTransaction
} from '@ton/core'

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
        kind: 'credit' as const,
        account: 'a',
        asset: 'TON',
        unit: 'nanotons',
        owner: 'alice',
        amount: 0n,
        evidence: ['receipt', 'snapshot'] as LedgerEvidence[],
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
    const confirming = entry({ amount: 60n, evidence: ['receipt', 'snapshot'] as LedgerEvidence[] })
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
                sender: 'a',
                recipient: 'c',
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
    const transactions: LedgerLinkedTransaction[] = [
        {
            id: 'tx0',
            position: 11,
            callOnly: true,
            entries: [
                {
                    id: 'owed',
                    sender: 'a',
                    recipient: 'c',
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
                    amount: -60n
                },
                {
                    id: 'b-return-debit',
                    account: 'b',
                    owner: 'bob',
                    asset: 'JET',
                    unit: 'nanotons',
                    kind: 'instruction',
                    amount: -40n,
                    senderTransaction: 'tx2',
                    recipientTransaction: 'tx3'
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
                    sender: 'b',
                    recipient: 'c',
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
                    sender: 'c',
                    recipient: 'a',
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
    assert.equal(group(ledger, 'bob', 'JET').difference, 0n)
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
    assert.throws(
        () =>
            entriesFromLinkedTransactions(
                transactions.map((t) =>
                    t.id === 'tx2'
                        ? {
                              ...t,
                              entries: t.entries.map((e) =>
                                  e.id === 'b-in' ? ({ ...e, recipientTransaction: 'tx1' } as any) : e
                              )
                          }
                        : t
                ),
                snapshots
            ),
        /recipient transaction/
    )
    assert.throws(
        () =>
            entriesFromLinkedTransactions(
                transactions.map((t) =>
                    t.id === 'tx1'
                        ? {
                              ...t,
                              entries: t.entries.map((e) =>
                                  e.id === 'send' ? ({ ...e, senderTransaction: 'tx2' } as any) : e
                              )
                          }
                        : t
                ),
                snapshots
            ),
        /sender transaction/
    )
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
        /not a credit|cannot settle/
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
        /cannot settle/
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
                sender: 'a',
                recipient: 'b',
                kind: 'obligation',
                account: 'b',
                owner: 'bob',
                amount: 100n,
                evidence: ['call'],
                receipt: undefined
            }),
            entry({
                id: 'back',
                sender: 'b',
                recipient: 'a',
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
        /not a return|direction/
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
        /not a return|direction/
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
        /cannot settle/
    )
})

test('fee and instruction entries cannot settle an obligation', () => {
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'b',
        owner: 'bob',
        amount: 100n,
        sender: 'a',
        recipient: 'b',
        evidence: []
    })
    for (const kind of ['fee', 'instruction'] as const) {
        assert.throws(
            () =>
                reconcileLedger(
                    window,
                    [],
                    [
                        due,
                        entry({ id: 'bad', kind, account: 'b', owner: 'bob', amount: 100n, settles: 'due' })
                    ]
                ),
            /cannot settle/
        )
    }
})
test('unrelated return is rejected and missing confirmation keeps obligation open', () => {
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'b',
        owner: 'bob',
        amount: 100n,
        sender: 'a',
        recipient: 'b',
        evidence: []
    })
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [],
                [
                    due,
                    entry({
                        id: 'ret',
                        kind: 'return',
                        account: 'x',
                        owner: 'x',
                        amount: 40n,
                        settles: 'due',
                        sender: 'b',
                        recipient: 'x'
                    })
                ]
            ),
        /not a return to the original sender/
    )
    const unconfirmed = entry({
        id: 'ret',
        kind: 'return',
        account: 'a',
        owner: 'alice',
        amount: 40n,
        settles: 'due',
        sender: 'b',
        recipient: 'a',
        evidence: []
    })
    const result = reconcileLedger(
        window,
        [snapshot({ account: 'b', owner: 'bob', after: 100n })],
        [due, unconfirmed]
    )
    assert.equal(result.groups.flatMap((g) => g.openObligations)[0]?.amount, 100n)
})
test('swapped receipts between accounts are reported by account and receipt', () => {
    const left = [
        entry({ id: 'l1', account: 'a', receipt: 'r1', amount: 10n }),
        entry({ id: 'l2', account: 'b', receipt: 'r2', amount: 10n })
    ]
    const right = [
        entry({ id: 'x1', account: 'a', receipt: 'r2', amount: 10n }),
        entry({ id: 'x2', account: 'b', receipt: 'r1', amount: 10n })
    ]
    const comparison = compareLedgers(reconcileLedger(window, [], left), reconcileLedger(window, [], right))
    assert.ok(comparison.differences.length > 0)
    assert.ok(comparison.differences[0]?.receiptDifferences.length)
})

test('saved transaction delivery links bind the A B C settlement chain', () => {
    const addr = (n: number) => new Address(0, Buffer.alloc(32, n))
    const [a, b, c] = [addr(1), addr(2), addr(3)]
    const msg = (src: Address, dest: Address, coins: bigint, lt: number) => ({
        info: {
            type: 'internal',
            ihrDisabled: true,
            bounce: false,
            bounced: false,
            src,
            dest,
            value: { coins },
            ihrFee: 0n,
            forwardFee: 0n,
            createdLt: BigInt(lt),
            createdAt: lt
        },
        body: beginCell().endCell()
    })
    const original = msg(a, b, 100n, 1)
    const deliver = msg(b, c, 60n, 2)
    const returned = msg(c, a, 40n, 3)
    const tx = (dest: Address, lt: number, incoming: ReturnType<typeof msg>, out: ReturnType<typeof msg>[]) =>
        beginCell()
            .store(
                storeTransaction({
                    address: BigInt('0x' + dest.hash.toString('hex')),
                    lt: BigInt(lt),
                    prevTransactionHash: 0n,
                    prevTransactionLt: 0n,
                    now: lt,
                    outMessagesCount: out.length,
                    oldStatus: 'active',
                    endStatus: 'active',
                    inMessage: incoming,
                    outMessages: (() => {
                        const d = Dictionary.empty(Dictionary.Keys.Uint(15), {
                            serialize: (src: never, builder) =>
                                builder.storeRef(beginCell().store(storeMessage(src)).endCell()),
                            parse: (src: never) =>
                                loadMessage(
                                    (src as never as { loadRef: () => { beginParse: () => never } })
                                        .loadRef()
                                        .beginParse()
                                )
                        })
                        out.forEach((m, i) => d.set(i, m as never))
                        return d
                    })(),
                    totalFees: { coins: 0n },
                    stateUpdate: { oldHash: Buffer.alloc(32), newHash: Buffer.alloc(32) },
                    description: {
                        type: 'generic',
                        creditFirst: false,
                        computePhase: { type: 'skipped', reason: 'no-state' },
                        aborted: false,
                        destroyed: false
                    }
                } as never)
            )
            .endCell()
    const field = { path: 'x', before: '0', after: '1' }
    const makeRows = (
        deliverMsg: typeof deliver,
        returnedMsg: typeof returned,
        returnAddr: typeof a,
        returnEvent: string
    ) => [
        { event: 'b', role: 'request' as const, field, transaction: tx(b, 1, original, [deliverMsg]) },
        {
            event: 'c',
            role: 'notification' as const,
            field,
            transaction: tx(c, 2, deliverMsg, [returnedMsg])
        },
        {
            event: returnEvent,
            role: 'return' as const,
            field,
            transaction: tx(returnAddr, 3, returnedMsg, [])
        }
    ]
    const d = new Address(0, Buffer.alloc(32, 4))
    const [aAddr, bAddr, cAddr, dAddr] = [a, b, c, d].map((x) => x.toRawString())
    const transfer = beginCell()
        .store(storeMessage(original as never))
        .endCell()
        .hash()
        .toString('hex')
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: cAddr,
        owner: 'carol',
        amount: 100n,
        sender: aAddr,
        recipient: bAddr,
        beneficiary: cAddr,
        messageHash: transfer,
        openingSender: aAddr,
        openingRecipient: bAddr,
        openingMessageHash: transfer,
        position: 14,
        receipt: undefined,
        transfer,
        evidence: ['call']
    })
    const cSnap = snapshot({ account: cAddr, owner: 'carol', before: 0n, after: 60n })
    const aSnap = snapshot({ account: aAddr, owner: 'alice', before: 0n, after: 40n })
    const feeSnap = snapshot({ account: aAddr, owner: 'alice', asset: 'native', before: 1n, after: 0n })
    const fee = entry({
        id: 'fee',
        kind: 'fee',
        account: aAddr,
        owner: 'alice',
        amount: -1n,
        asset: 'native',
        position: 14,
        receipt: 'fee-receipt'
    })
    const snapshots = [cSnap, aSnap, feeSnap]
    const derive = (records: Parameters<typeof linkDeliveries>[0], creditSnapshot = cSnap) => {
        const opening = deliveryInput(records[0])
        if (opening.hash !== transfer) throw new Error('opening message does not match the request')
        assert.deepEqual([opening.src, opening.dest, opening.value], [aAddr, bAddr, '100'])
        const links = linkDeliveries(records)
        const deliverLink = links[0]
        const returnLink = links[links.length - 1]
        return {
            links,
            credit: settlementFromDelivery({
                id: 'credit',
                kind: 'credit' as const,
                settles: 'due',
                transfer,
                owner: 'carol',
                asset: 'TON',
                unit: 'nanotons',
                beneficiary: cAddr,
                openingSender: opening.src,
                openingRecipient: opening.dest,
                openingMessageHash: opening.hash,
                position: 15,
                link: deliverLink,
                snapshot: creditSnapshot
            })!,
            returned: settlementFromDelivery({
                id: 'return',
                kind: 'return',
                settles: 'due',
                transfer,
                owner: 'alice',
                asset: 'TON',
                unit: 'nanotons',
                beneficiary: cAddr,
                openingSender: opening.src,
                openingRecipient: opening.dest,
                openingMessageHash: opening.hash,
                position: 16,
                link: returnLink,
                snapshot: aSnap
            })!
        }
    }
    const records = makeRows(deliver, returned, a, 'a')
    const { credit, returned: ret } = derive(records)
    assert.equal(credit.account, cAddr)
    assert.equal(credit.sender, bAddr)
    assert.equal(credit.amount, 60n)
    assert.deepEqual(credit.evidence, ['delivery', 'execution', 'receipt', 'snapshot'])
    const open = (entries: Parameters<typeof reconcileLedger>[2]) =>
        reconcileLedger(window, snapshots, entries).groups.find((g) => g.owner === 'carol')?.outstanding
    assert.equal(open([due]), 100n)
    assert.equal(open([due, credit]), 40n)
    const full = reconcileLedger(window, snapshots, [due, credit, ret, fee])
    assert.equal(full.groups.find((g) => g.owner === 'carol')?.outstanding, 0n)
    for (const group of full.groups)
        for (const account of group.accounts) assert.equal(account.difference, 0n)
    assert.equal(full.groups.find((g) => g.asset === 'native')?.confirmed, -1n)
    // Omit C's closing snapshot: delivery and execution remain, balance
    // evidence does not, so 60 stays unconfirmed and outstanding.
    const noSnap = derive(
        records,
        snapshot({ account: cAddr, owner: 'carol', before: 0n, after: undefined, afterPosition: undefined })
    )
    assert.deepEqual(noSnap.credit.evidence, ['delivery', 'execution', 'receipt'])
    const omitted = reconcileLedger(
        window,
        [
            snapshot({
                account: cAddr,
                owner: 'carol',
                before: 0n,
                after: undefined,
                afterPosition: undefined
            }),
            aSnap,
            feeSnap
        ],
        [due, noSnap.credit, ret, fee]
    )
    assert.equal(omitted.groups.find((g) => g.owner === 'carol')?.unconfirmed, 60n)
    assert.equal(omitted.groups.find((g) => g.owner === 'carol')?.outstanding, 60n)
    // Restore it and repeat the same receipt: confirmed exactly once.
    const repeated = reconcileLedger(window, snapshots, [due, credit, credit, ret, fee])
    assert.equal(repeated.groups.find((g) => g.owner === 'carol')?.confirmed, 60n)
    assert.equal(repeated.groups.find((g) => g.owner === 'carol')?.outstanding, 0n)
    // Return destination changed to D in the message alone.
    const returnedToD = msg(c, d, 40n, 3)
    assert.throws(
        () => linkDeliveries(makeRows(deliver, returnedToD, a, 'a')),
        (error: unknown) => (error as { code?: string }).code === 'DELIVERY_ADDRESS'
    )
    // Also change the receiving transaction to D: the derived return is
    // credited to D and cannot be attributed to A.
    const toD = derive(makeRows(deliver, returnedToD, d, 'd'))
    assert.equal(toD.returned.account, dAddr)
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [...snapshots, snapshot({ account: dAddr, owner: 'alice', before: 0n, after: 40n })],
                [due, credit, toD.returned]
            ),
        /original sender/
    )
    // B to C message value changed from 60 to 1: only the supported
    // amount is accounted, leaving 59 open after the return.
    const deliverOne = msg(b, c, 1n, 2)
    const oneSnap = snapshot({ account: cAddr, owner: 'carol', before: 0n, after: 1n })
    const oneLinks = linkDeliveries(makeRows(deliverOne, returned, a, 'a'))
    const oneCredit = settlementFromDelivery({
        id: 'credit',
        kind: 'credit' as const,
        settles: 'due',
        transfer,
        owner: 'carol',
        asset: 'TON',
        unit: 'nanotons',
        beneficiary: cAddr,
        openingSender: aAddr,
        openingRecipient: bAddr,
        openingMessageHash: transfer,
        position: 15,
        link: oneLinks[0],
        snapshot: oneSnap
    })!
    assert.equal(oneCredit.amount, 1n)
    const oneReturn = settlementFromDelivery({
        id: 'back',
        kind: 'return',
        settles: 'due',
        owner: 'alice',
        asset: 'TON',
        unit: 'nanotons',
        transfer,
        beneficiary: cAddr,
        openingSender: aAddr,
        openingRecipient: bAddr,
        openingMessageHash: transfer,
        position: 16,
        snapshot: aSnap,
        link: oneLinks[1]
    })!
    assert.equal(oneCredit.recipientTransaction, oneReturn.senderTransaction)
    assert.throws(
        () => reconcileLedger(window, [oneSnap, aSnap, feeSnap], [due, oneCredit, ret, fee]),
        /return was not sent/
    )
    const oneLedger = reconcileLedger(window, [oneSnap, aSnap, feeSnap], [due, oneCredit, oneReturn, fee])
    assert.equal(oneLedger.groups.find((g) => g.owner === 'carol')?.confirmed, 1n)
    assert.equal(oneLedger.groups.find((g) => g.owner === 'carol')?.outstanding, 59n)
    const linked = records.map((record, i) => {
        const input = deliveryInput(record)
        const description = loadTransaction(record.transaction.beginParse()).description
        assert.equal(description.type, 'generic')
        return {
            id: identify(record).hash,
            parentId: i === 0 ? undefined : identify(records[i - 1]).hash,
            position: 14 + i,
            aborted: description.aborted,
            input: { sender: input.src, recipient: input.dest, messageHash: input.hash },
            entries: [[due, fee], [credit], [ret]][i]
        }
    })
    for (const [i, outstanding] of [100n, 40n, 0n].entries()) {
        const hops = linked.slice(0, i + 1)
        const direct = reconcileLedger(
            window,
            snapshots,
            hops.flatMap((tx) => tx.entries)
        )
        const observed = reconcileLedger(window, snapshots, entriesFromLinkedTransactions(hops, snapshots))
        assert.deepEqual(observed, direct)
        assert.equal(group(observed, 'carol').outstanding, outstanding)
    }
    const changedOpening = makeRows(deliver, returned, a, 'a')
    changedOpening[0].transaction = tx(b, 1, msg(d, b, 100n, 1), [deliver])
    assert.throws(() => derive(changedOpening), /opening message/)
    const other = deliveryInput(changedOpening[0])
    assert.throws(
        () =>
            entriesFromLinkedTransactions(
                [
                    {
                        ...linked[0],
                        input: { sender: other.src, recipient: other.dest, messageHash: other.hash }
                    },
                    ...linked.slice(1)
                ],
                snapshots
            ),
        /input cell/
    )
    for (const bad of [{ sender: 'd' }, { recipient: cAddr }, { messageHash: 'wrong' }])
        assert.throws(
            () =>
                entriesFromLinkedTransactions(
                    [{ ...linked[0], input: { ...linked[0].input, ...bad } }, linked[1], linked[2]],
                    snapshots
                ),
            /does not match the input cell/
        )
    assert.ok(
        !entriesFromLinkedTransactions([{ ...linked[0], aborted: true }, linked[1], linked[2]], snapshots)
            .find((e) => e.id === 'due')
            ?.evidence?.includes('execution')
    )
    assert.throws(
        () =>
            reconcileLedger(window, snapshots, [
                due,
                {
                    ...credit,
                    beneficiary: undefined,
                    openingSender: undefined,
                    openingRecipient: undefined,
                    openingMessageHash: undefined
                },
                ret,
                fee
            ]),
        /opening binding/
    )
    assert.throws(
        () => reconcileLedger(window, snapshots, [{ ...due, sender: 'd' }, credit, ret, fee]),
        /opening binding/
    )
    assert.throws(
        () => reconcileLedger(window, snapshots, [due, { ...credit, openingMessageHash: 'wrong' }, ret, fee]),
        /opening binding/
    )
    assert.throws(
        () => reconcileLedger(window, snapshots, [due, { ...credit, sender: 'd' }, ret, fee]),
        /intended recipient/
    )
    assert.throws(
        () => reconcileLedger(window, snapshots, [{ ...due, recipient: cAddr }, credit, ret, fee]),
        /opening binding|inconsistent/
    )
    assert.throws(
        () =>
            reconcileLedger(window, snapshots, [{ ...due, openingMessageHash: undefined }, credit, ret, fee]),
        /incomplete opening/
    )
    const opening2 = 'opening-a-c'
    const due2 = entry({
        id: 'due2',
        account: cAddr,
        owner: 'carol',
        kind: 'obligation',
        evidence: ['call'],
        amount: 60n,
        sender: aAddr,
        recipient: cAddr,
        beneficiary: cAddr,
        messageHash: opening2,
        openingSender: aAddr,
        openingRecipient: cAddr,
        openingMessageHash: opening2,
        transfer: opening2,
        position: 14
    })
    const credit2 = entry({
        id: 'credit2',
        account: cAddr,
        owner: 'carol',
        kind: 'credit',
        amount: 60n,
        settles: 'due2',
        sender: bAddr,
        recipient: cAddr,
        beneficiary: cAddr,
        messageHash: 'b-c-2',
        openingSender: aAddr,
        openingRecipient: cAddr,
        openingMessageHash: opening2,
        transfer: opening2,
        outputIndex: 0,
        senderTransaction: 'b-forward',
        recipientTransaction: 'c-credit',
        position: 16
    })
    const snaps2 = [snapshot({ account: cAddr, owner: 'carol', before: 0n, after: 60n })]
    assert.equal(reconcileLedger(window, snaps2, [due2, credit2]).grandTotals[0].outstanding, 0n)
    const linked2 = [
        {
            id: 'c-open',
            position: 14,
            aborted: false,
            input: { sender: aAddr, recipient: cAddr, messageHash: opening2 },
            entries: [due2]
        },
        {
            id: 'b-forward',
            parentId: 'c-open',
            position: 15,
            aborted: false,
            input: { sender: cAddr, recipient: bAddr, messageHash: 'c-b' },
            entries: []
        },
        {
            id: 'c-credit',
            parentId: 'b-forward',
            position: 16,
            aborted: false,
            input: { sender: bAddr, recipient: cAddr, messageHash: 'b-c-2' },
            entries: [credit2]
        }
    ]
    assert.equal(
        reconcileLedger(window, snaps2, entriesFromLinkedTransactions(linked2, snaps2)).grandTotals[0]
            .outstanding,
        0n
    )
    const wrong2 = [
        {
            ...linked2[0],
            entries: [{ ...due2, messageHash: transfer, openingMessageHash: transfer, transfer }]
        },
        linked2[1],
        { ...linked2[2], entries: [{ ...credit2, openingMessageHash: transfer, transfer }] }
    ]
    assert.throws(() => entriesFromLinkedTransactions(wrong2, snaps2), /does not match the input cell/)
    const ownerSnaps = [
        snapshot({ account: 'a', owner: 'alice', before: 0n, after: 40n }),
        snapshot({ account: 'c', owner: 'carol', before: 0n, after: 60n })
    ]
    const due3 = entry({
        id: 'due3',
        account: 'c',
        owner: 'carol',
        kind: 'obligation',
        evidence: ['call'],
        amount: 100n,
        sender: 'a',
        recipient: 'b',
        beneficiary: 'c',
        messageHash: 'open3',
        openingSender: 'a',
        openingRecipient: 'b',
        openingMessageHash: 'open3',
        transfer: 'open3',
        position: 14
    })
    const credit3 = entry({
        id: 'credit3',
        account: 'c',
        owner: 'carol',
        kind: 'credit',
        amount: 60n,
        settles: 'due3',
        sender: 'b',
        recipient: 'c',
        beneficiary: 'c',
        messageHash: 'b-c-3',
        openingSender: 'a',
        openingRecipient: 'b',
        openingMessageHash: 'open3',
        transfer: 'open3',
        outputIndex: 0,
        senderTransaction: 'tx-b',
        recipientTransaction: 'tx-c',
        position: 15
    })
    const back3 = entry({
        id: 'back3',
        account: 'a',
        owner: 'alice',
        kind: 'return',
        amount: 40n,
        settles: 'due3',
        sender: 'c',
        recipient: 'a',
        beneficiary: 'c',
        messageHash: 'c-a-3',
        openingSender: 'a',
        openingRecipient: 'b',
        openingMessageHash: 'open3',
        transfer: 'open3',
        outputIndex: 0,
        senderTransaction: 'tx-c',
        recipientTransaction: 'tx-a',
        position: 16
    })
    const outstandingOf = (rows: LedgerEntry[]) =>
        reconcileLedger(window, ownerSnaps, rows).groups.find((g) => g.owner === 'carol')!.outstanding
    assert.equal(outstandingOf([due3]), 100n)
    assert.equal(outstandingOf([due3, credit3]), 40n)
    assert.equal(outstandingOf([due3, credit3, back3]), 0n)
})

test('a credit to the wrong account is rejected even when its sender is known', () => {
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'c',
        owner: 'carol',
        amount: 100n,
        sender: 'a',
        recipient: 'c',
        transfer: 't1',
        evidence: ['call']
    })
    const wrong = entry({
        id: 'credit',
        kind: 'credit' as const,
        account: 'd',
        owner: 'carol',
        amount: 60n,
        settles: 'due',
        transfer: 't1',
        sender: 'b',
        recipient: 'd',
        messageHash: 'm1',
        senderTransaction: 'tx-b',
        outputIndex: 0,
        recipientTransaction: 'tx-d',
        receipt: 'tx-d'
    })
    const ret = entry({
        id: 'return',
        kind: 'return',
        account: 'a',
        owner: 'alice',
        amount: 40n,
        settles: 'due',
        transfer: 't1',
        sender: 'c',
        recipient: 'a',
        messageHash: 'm2',
        senderTransaction: 'tx-c',
        outputIndex: 0,
        recipientTransaction: 'tx-a',
        receipt: 'tx-a'
    })
    const snaps = [
        snapshot({ account: 'c', owner: 'carol', before: 0n, after: 0n }),
        snapshot({ account: 'd', owner: 'carol', before: 0n, after: 60n }),
        snapshot({ account: 'a', owner: 'alice', before: 0n, after: 40n })
    ]
    assert.throws(() => reconcileLedger(window, snaps, [due, wrong, ret]), /intended recipient/)
    const { sender: _sender, ...noSender } = wrong
    assert.throws(() => reconcileLedger(window, snaps, [due, noSender, ret]), /intended recipient|incomplete/)
})

test('conflicting duplicate identities are rejected in either order and missing evidence merges', () => {
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'c',
        owner: 'carol',
        amount: 100n,
        sender: 'a',
        recipient: 'c',
        transfer: 't1',
        evidence: ['call']
    })
    const credit = entry({
        id: 'credit',
        kind: 'credit' as const,
        account: 'c',
        owner: 'carol',
        amount: 60n,
        settles: 'due',
        transfer: 't1',
        sender: 'b',
        recipient: 'c',
        messageHash: 'm1',
        senderTransaction: 'tx-b',
        outputIndex: 0,
        recipientTransaction: 'tx-c',
        receipt: 'tx-c'
    })
    const ret = entry({
        id: 'return',
        kind: 'return',
        account: 'a',
        owner: 'alice',
        amount: 40n,
        settles: 'due',
        transfer: 't1',
        sender: 'c',
        recipient: 'a',
        messageHash: 'm2',
        senderTransaction: 'tx-c',
        outputIndex: 0,
        recipientTransaction: 'tx-a',
        receipt: 'tx-a'
    })
    const wrong = { ...ret, sender: 'x' }
    const snaps = [
        snapshot({ account: 'c', owner: 'carol', before: 0n, after: 60n }),
        snapshot({ account: 'a', owner: 'alice', before: 0n, after: 40n })
    ]
    assert.throws(() => reconcileLedger(window, snaps, [due, credit, ret, wrong]), /conflicting/)
    assert.throws(() => reconcileLedger(window, snaps, [due, credit, wrong, ret]), /conflicting/)
    const bare = {
        ...ret,
        sender: undefined,
        messageHash: undefined,
        senderTransaction: undefined,
        outputIndex: undefined,
        recipientTransaction: undefined,
        receipt: undefined,
        evidence: ['call' as const]
    }
    for (const entries of [
        [due, credit, bare, ret],
        [due, credit, ret, bare]
    ]) {
        const ledger = reconcileLedger(window, snaps, entries)
        assert.equal(ledger.groups.find((g) => g.owner === 'carol')?.outstanding, 0n)
    }
})

test('one delivered message cannot serve as both credit and return', () => {
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'c',
        owner: 'carol',
        amount: 100n,
        sender: 'a',
        recipient: 'c',
        transfer: 't1',
        evidence: ['call']
    })
    const credit = entry({
        id: 'credit',
        kind: 'credit' as const,
        account: 'c',
        owner: 'carol',
        amount: 60n,
        settles: 'due',
        transfer: 't1',
        sender: 'b',
        recipient: 'c',
        messageHash: 'm1',
        senderTransaction: 'tx-b',
        outputIndex: 0,
        recipientTransaction: 'tx-c',
        receipt: 'tx-c'
    })
    const ret = entry({
        id: 'return',
        kind: 'return',
        account: 'a',
        owner: 'alice',
        amount: 40n,
        settles: 'due',
        transfer: 't1',
        sender: 'c',
        recipient: 'a',
        messageHash: 'm1',
        senderTransaction: 'tx-b',
        outputIndex: 0,
        recipientTransaction: 'tx-c',
        receipt: 'tx-c'
    })
    const snaps = [
        snapshot({ account: 'c', owner: 'carol', before: 0n, after: 60n }),
        snapshot({ account: 'a', owner: 'alice', before: 0n, after: 40n })
    ]
    assert.throws(() => reconcileLedger(window, snaps, [due, credit, ret]), /same delivered message/)
    const incomplete = {
        ...ret,
        messageHash: 'm2',
        senderTransaction: 'tx-c',
        recipientTransaction: undefined
    }
    assert.throws(() => reconcileLedger(window, snaps, [due, credit, incomplete]), /incomplete message-chain/)
})

test('an unrelated transaction with the same owner asset and amount cannot discharge an obligation', () => {
    const snaps = [snapshot({ account: 'c', owner: 'carol', before: 0n, after: 60n })]
    assert.throws(
        () =>
            entriesFromLinkedTransactions(
                [
                    {
                        id: 'root-1',
                        position: 11,
                        callOnly: true,
                        entries: [
                            {
                                id: 'due',
                                kind: 'obligation',
                                account: 'c',
                                owner: 'carol',
                                asset: 'TON',
                                unit: 'nanotons',
                                amount: 60n,
                                sender: 'a',
                                recipient: 'c'
                            }
                        ]
                    },
                    {
                        id: 'root-2',
                        position: 12,
                        entries: [
                            {
                                id: 'credit',
                                kind: 'credit' as const,
                                account: 'c',
                                owner: 'carol',
                                asset: 'TON',
                                unit: 'nanotons',
                                amount: 60n,
                                settles: 'due',
                                sender: 'b',
                                recipient: 'c'
                            }
                        ]
                    }
                ],
                snaps
            ),
        /not linked to obligation/
    )
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'c',
        owner: 'carol',
        amount: 60n,
        sender: 'a',
        recipient: 'c',
        transfer: 'original',
        evidence: ['call']
    })
    const unrelated = entry({
        id: 'credit',
        kind: 'credit' as const,
        account: 'c',
        owner: 'carol',
        amount: 60n,
        settles: 'due',
        transfer: 'other',
        sender: 'b',
        recipient: 'c',
        messageHash: 'm9',
        senderTransaction: 'tx-b',
        outputIndex: 0,
        recipientTransaction: 'tx-c',
        receipt: 'tx-c'
    })
    assert.throws(() => reconcileLedger(window, snaps, [due, unrelated]), /does not belong to the transfer/)
})

test('padded references do not duplicate a delivered credit', () => {
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'a',
        amount: 100n,
        sender: 'a',
        recipient: 'b',
        transfer: 't1',
        evidence: ['call'],
        receipt: undefined
    })
    const credit = entry({
        id: 'credit',
        kind: 'credit' as const,
        account: 'b',
        amount: 60n,
        sender: 'a',
        recipient: 'b',
        settles: 'due',
        transfer: 't1',
        outputIndex: 0,
        messageHash: 'h1',
        senderTransaction: 'tx-a',
        recipientTransaction: 'tx-b',
        receipt: 'r-credit',
        evidence: ['delivery', 'execution', 'receipt', 'snapshot']
    })
    const padded = {
        ...credit,
        sender: ' a ',
        recipient: ' b ',
        settles: ' due ',
        transfer: ' t1 ',
        messageHash: ' h1 ',
        senderTransaction: ' tx-a ',
        recipientTransaction: ' tx-b ',
        receipt: ' r-credit '
    }
    const ledger = reconcileLedger(
        window,
        [
            snapshot({ account: 'a', before: 100n, after: 100n }),
            snapshot({ account: 'b', before: 0n, after: 60n })
        ],
        [due, credit, padded]
    )
    assert.equal(group(ledger, 'alice').confirmed, 60n)
    assert.equal(group(ledger, 'alice').openObligations[0]?.amount, 40n)
})

test('a return cannot close an obligation that omits its recipient', () => {
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'a',
        amount: 100n,
        sender: 'a',
        evidence: ['call'],
        receipt: undefined
    })
    for (const sender of ['c', 'd']) {
        const returned = entry({
            id: `return-${sender}`,
            kind: 'return',
            account: 'a',
            amount: 59n,
            sender,
            recipient: 'a',
            settles: 'due',
            receipt: `r-${sender}`,
            evidence: ['delivery', 'execution', 'receipt', 'snapshot']
        })
        assert.throws(
            () =>
                reconcileLedger(
                    window,
                    [snapshot({ account: 'a', before: 100n, after: 100n })],
                    [due, returned]
                ),
            /does not match|return/
        )
    }
})

test('repeated transactions reject conflicting receipts in either order', () => {
    const row = entry({ id: 'credit', kind: 'credit' as const, account: 'b', amount: 60n, receipt: 'r1' })
    const first = { id: 'tx-b', position: 15, entries: [row] }
    const conflicting = { id: ' tx-b ', position: 15, entries: [{ ...row, receipt: ' r2 ' }] }
    assert.throws(
        () => entriesFromLinkedTransactions([first, conflicting], []),
        /conflicting|repeated|duplicate/
    )
    assert.throws(
        () => entriesFromLinkedTransactions([conflicting, first], []),
        /conflicting|repeated|duplicate/
    )
    assert.equal(
        entriesFromLinkedTransactions(
            [first, { id: ' tx-b ', position: 15, entries: [{ ...row, receipt: ' r1 ' }] }],
            []
        ).length,
        1
    )
})

test('an aborted linked transaction confirms nothing, unlike a successful one', () => {
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'a',
        amount: 100n,
        sender: 'a',
        recipient: 'b',
        transfer: 't1',
        evidence: ['call'],
        receipt: undefined
    })
    const row = entry({
        id: 'credit',
        kind: 'credit' as const,
        account: 'b',
        amount: 60n,
        sender: 'a',
        recipient: 'b',
        settles: 'due',
        transfer: 't1',
        messageHash: 'h1',
        outputIndex: 0,
        senderTransaction: 'tx-a',
        recipientTransaction: 'tx-b',
        receipt: 'r-credit',
        evidence: ['delivery', 'execution']
    })
    const snaps = [
        snapshot({ account: 'a', before: 100n, after: 100n }),
        snapshot({ account: 'b', before: 0n, after: 60n })
    ]
    const aborted = entriesFromLinkedTransactions(
        [
            { id: 'tx-a', position: 14, entries: [due] },
            { id: 'tx-b', parentId: 'tx-a', position: 15, aborted: true, entries: [row] }
        ],
        snaps
    )
    assert.equal(aborted[0].receipt, undefined)
    assert.equal(group(reconcileLedger(window, snaps, aborted), 'alice').confirmed, 0n)
    const successful = entriesFromLinkedTransactions(
        [
            { id: 'tx-a', position: 14, entries: [due] },
            { id: 'tx-b', parentId: 'tx-a', position: 15, aborted: false, entries: [row] }
        ],
        snaps
    )
    assert.equal(group(reconcileLedger(window, snaps, successful), 'alice').confirmed, 60n)
})

test('a prepared obligation is bound to the input cell that started it', () => {
    const due = entry({
        id: 'due',
        kind: 'obligation',
        account: 'a',
        amount: 100n,
        sender: 'a',
        recipient: 'b',
        messageHash: 'h1',
        evidence: ['call'],
        receipt: undefined
    })
    assert.equal(
        entriesFromLinkedTransactions(
            [
                {
                    id: 'tx-b',
                    position: 15,
                    input: { sender: ' a ', recipient: ' b ', messageHash: ' h1 ' },
                    entries: [due]
                }
            ],
            []
        ).length,
        1
    )
    assert.throws(
        () =>
            entriesFromLinkedTransactions(
                [
                    {
                        id: 'tx-b',
                        position: 15,
                        input: { sender: 'd', recipient: 'b', messageHash: 'h1' },
                        entries: [due]
                    }
                ],
                []
            ),
        /input cell/
    )
    assert.throws(
        () =>
            entriesFromLinkedTransactions(
                [
                    {
                        id: 'tx-b',
                        position: 15,
                        input: { sender: 'a', recipient: 'b', messageHash: 'other' },
                        entries: [due]
                    }
                ],
                []
            ),
        /input cell/
    )
})

test('a delivered settlement is native TON in nanotons only', () => {
    const base = {
        id: 'credit',
        owner: 'alice',
        settles: 'due',
        transfer: 't1',
        kind: 'credit' as const,
        position: 15,
        link: {} as never
    }
    assert.throws(() => settlementFromDelivery({ ...base, asset: 'jetton', unit: 'nanotons' })!, /native TON/)
    assert.throws(() => settlementFromDelivery({ ...base, asset: 'TON', unit: 'coins' })!, /native TON/)
    assert.throws(() => settlementFromDelivery({ ...base, asset: ' TON ', unit: ' nanotons ' })!)
})

test('only a return from the beneficiary closes the remaining obligation', () => {
    const snaps = [
        snapshot({ account: 'a', owner: 'a', before: 0n, after: 40n }),
        snapshot({ account: 'c', owner: 'c', before: 0n, after: 60n })
    ]
    const due = entry({
        id: 'due-x',
        account: 'c',
        owner: 'c',
        kind: 'obligation',
        amount: 100n,
        sender: 'a',
        recipient: undefined,
        settles: undefined,
        transfer: 't-x',
        receipt: undefined,
        evidence: ['call']
    })
    const credit = entry({
        id: 'credit-x',
        account: 'c',
        owner: 'c',
        amount: 60n,
        sender: 'b',
        recipient: 'c',
        settles: 'due-x',
        transfer: 't-x',
        messageHash: 'm-x',
        outputIndex: 0,
        senderTransaction: 'tx-b',
        recipientTransaction: 'tx-c',
        receipt: 'r-x',
        evidence: ['delivery', 'execution', 'receipt', 'snapshot']
    })
    const padded = {
        ...credit,
        id: 'credit-x2',
        messageHash: ' m-x ',
        senderTransaction: ' tx-b ',
        receipt: ' r-x '
    }
    assert.throws(() => reconcileLedger(window, snaps, [due, credit, padded]), /same delivered message/)
    for (const sender of ['d', undefined]) {
        const back = entry({
            kind: 'return',
            id: `back-${sender ?? 'none'}`,
            account: 'a',
            amount: 40n,
            sender,
            recipient: 'a',
            settles: 'due-x',
            transfer: 't-x',
            evidence: ['delivery', 'execution', 'receipt', 'snapshot']
        })
        assert.throws(() => reconcileLedger(window, snaps, [due, credit, back]))
    }
    const backC = entry({
        kind: 'return',
        id: 'back-c',
        account: 'a',
        owner: 'a',
        amount: 40n,
        sender: 'c',
        recipient: 'a',
        settles: 'due-x',
        transfer: 't-x',
        evidence: ['delivery', 'execution', 'receipt', 'snapshot']
    })
    assert.equal(group(reconcileLedger(window, snaps, [due]), 'c').outstanding, 100n)
    assert.equal(group(reconcileLedger(window, snaps, [due, credit]), 'c').outstanding, 40n)
    assert.equal(group(reconcileLedger(window, snaps, [due, credit, backC]), 'c').outstanding, 0n)
    assert.equal(group(reconcileLedger(window, snaps, [due, credit, backC]), 'c').openObligations.length, 0)
    const failed = {
        ...credit,
        settles: undefined,
        transfer: undefined,
        senderTransaction: undefined,
        recipientTransaction: undefined,
        evidence: ['delivery'] as typeof credit.evidence
    }
    const converted = entriesFromLinkedTransactions(
        [
            { id: 'tx-b', position: 0, entries: [due] },
            { id: 'tx-c', position: 1, aborted: true, entries: [failed] }
        ],
        snaps
    )
    assert.equal(converted[0]?.receipt, undefined)
    assert.equal(converted.find((x) => x.id === 'credit-x')?.receipt, undefined)
})

test('compareLedgers reports changed entry fields and their first position with equal totals', () => {
    const first = entry({
        id: 'payment-a',
        amount: 60n,
        position: 13,
        evidence: ['receipt', 'snapshot'] as LedgerEvidence[],
        receipt: 'receipt-a',
        transfer: 'transfer-a',
        sender: 'sender-a',
        recipient: 'recipient-a',
        messageHash: 'message-a',
        senderTransaction: 'sender-tx-a',
        outputIndex: 0,
        recipientTransaction: 'recipient-tx-a'
    })
    const second = entry({
        id: 'payment-b',
        amount: 40n,
        position: 17,
        evidence: ['receipt', 'snapshot'] as LedgerEvidence[],
        receipt: 'receipt-b',
        transfer: 'transfer-b',
        sender: 'sender-b',
        recipient: 'recipient-b',
        messageHash: 'message-b',
        senderTransaction: 'sender-tx-b',
        outputIndex: 1,
        recipientTransaction: 'recipient-tx-b'
    })
    const base = reconcileLedger(window, [snapshot({ after: 100n })], [first, second])
    const values: Array<[keyof LedgerEntry, unknown]> = [
        ['kind', 'return'],
        ['account', 'b'],
        ['asset', 'JET'],
        ['unit', 'atoms'],
        ['owner', 'bob'],
        ['amount', 61n],
        ['evidence', ['call']],
        ['receipt', undefined],
        ['settles', 'due-a'],
        ['transfer', undefined],
        ['sender', undefined],
        ['recipient', undefined],
        ['beneficiary', 'changed-beneficiary'],
        ['openingSender', 'changed-sender'],
        ['openingRecipient', 'changed-recipient'],
        ['openingMessageHash', 'changed-input'],
        ['messageHash', undefined],
        ['senderTransaction', undefined],
        ['outputIndex', undefined],
        ['recipientTransaction', undefined],
        ['position', 14]
    ]
    for (const [field, value] of values) {
        const changedFirst = { ...first, [field]: value } as LedgerEntry
        const changed = { ...base, entries: [changedFirst, second] }
        const comparison = compareLedgers(base, changed)
        assert.deepEqual(changed.grandTotals, base.grandTotals)
        assert.deepEqual(
            comparison.entryDifferences.map((difference) => [
                difference.id,
                difference.position,
                difference.fields
            ]),
            [['payment-a', 13, [field]]]
        )
        assert.ok(comparison.differences.length > 0)
    }

    const swapped = {
        ...base,
        entries: [
            { ...first, transfer: second.transfer },
            { ...second, transfer: first.transfer }
        ]
    }
    const changedAt = compareLedgers(base, swapped)
    assert.deepEqual(swapped.grandTotals, base.grandTotals)
    assert.deepEqual(
        changedAt.entryDifferences.map((difference) => [
            difference.id,
            difference.position,
            difference.fields
        ]),
        [
            ['payment-a', 13, ['transfer']],
            ['payment-b', 17, ['transfer']]
        ]
    )
})

test('entry comparison reports missing IDs and keeps equal-position ordering deterministic', () => {
    const first = entry({ id: 'e\u0301', amount: 10n, position: 15, receipt: 'one' })
    const second = entry({ id: '\u00e9', amount: 20n, position: 15, receipt: 'two' })
    const balances = [snapshot({ after: 30n })]
    const before = reconcileLedger(window, balances, [second, first])
    const reordered = reconcileLedger(window, balances, [first, second])
    assert.deepEqual(
        reordered.entries.map((row) => row.id),
        [first.id, second.id]
    )
    assert.deepEqual(compareLedgers(before, reordered).entryDifferences, [])

    const renamed = {
        ...before,
        entries: before.entries.map((row) => (row.id === first.id ? { ...row, id: 'renamed' } : row))
    }
    const changes = compareLedgers(before, renamed).entryDifferences
    assert.deepEqual(
        changes.map((change) => [change.id, change.position, change.fields]),
        [
            [first.id, 15, ['id']],
            ['renamed', 15, ['id']]
        ]
    )
    assert.equal(changes[0].actual, undefined)
    assert.equal(changes[1].expected, undefined)
})

test('the same delivered credit cited again without settles is refused', () => {
    const delivery = {
        sender: 'B',
        recipient: 'C',
        messageHash: 'hash-bc-60',
        senderTransaction: 'tx-b',
        recipientTransaction: 'tx-c',
        outputIndex: 0
    }
    const obligation = entry({
        id: 'obl-bc',
        kind: 'obligation',
        account: 'C',
        owner: 'C',
        amount: 60n,
        sender: 'B',
        recipient: 'C',
        messageHash: 'hash-bc-60'
    })
    const settling = entry({
        id: 'credit-bc-1',
        kind: 'credit',
        account: 'C',
        owner: 'C',
        amount: 60n,
        settles: 'obl-bc',
        ...delivery
    })
    const again = entry({
        id: 'credit-bc-2',
        kind: 'credit',
        account: 'C',
        owner: 'C',
        amount: 60n,
        ...delivery
    })
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [snapshot({ account: 'C', owner: 'C', before: 0n, after: 60n })],
                [obligation, settling, again]
            ),
        /claim the same delivered message/
    )
})

test('the same delivered credit cited before its settlement is refused', () => {
    const delivery = {
        sender: 'B',
        recipient: 'C',
        messageHash: 'hash-bc-60',
        senderTransaction: 'tx-b',
        recipientTransaction: 'tx-c',
        outputIndex: 0
    }
    const obligation = entry({
        id: 'obl-bc',
        kind: 'obligation',
        account: 'C',
        owner: 'C',
        amount: 60n,
        sender: 'B',
        recipient: 'C',
        messageHash: 'hash-bc-60'
    })
    const first = entry({
        id: 'credit-bc-1',
        kind: 'credit',
        account: 'C',
        owner: 'C',
        amount: 60n,
        ...delivery
    })
    const settling = entry({
        id: 'credit-bc-2',
        kind: 'credit',
        account: 'C',
        owner: 'C',
        amount: 60n,
        settles: 'obl-bc',
        ...delivery
    })
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [snapshot({ account: 'C', owner: 'C', before: 0n, after: 60n })],
                [obligation, first, settling]
            ),
        /claim the same delivered message/
    )
})

test('the same delivered credit cited twice without settles is refused', () => {
    const delivery = {
        sender: 'B',
        recipient: 'C',
        messageHash: 'hash-bc-60',
        senderTransaction: 'tx-b',
        recipientTransaction: 'tx-c',
        outputIndex: 0
    }
    const first = entry({
        id: 'credit-bc-1',
        kind: 'credit',
        account: 'C',
        owner: 'C',
        amount: 60n,
        ...delivery
    })
    const again = entry({
        id: 'credit-bc-2',
        kind: 'credit',
        account: 'C',
        owner: 'C',
        amount: 60n,
        ...delivery
    })
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [snapshot({ account: 'C', owner: 'C', before: 0n, after: 60n })],
                [first, again]
            ),
        /claim the same delivered message/
    )
})

test('two different delivered credits both confirm', () => {
    const first = entry({
        id: 'credit-bc-1',
        kind: 'credit',
        account: 'C',
        owner: 'C',
        amount: 60n,
        sender: 'B',
        recipient: 'C',
        messageHash: 'hash-bc-60',
        senderTransaction: 'tx-b',
        recipientTransaction: 'tx-c',
        outputIndex: 0
    })
    const second = entry({
        id: 'credit-bc-2',
        kind: 'credit',
        account: 'C',
        owner: 'C',
        amount: 40n,
        sender: 'B',
        recipient: 'C',
        messageHash: 'hash-bc-40',
        senderTransaction: 'tx-b2',
        recipientTransaction: 'tx-c2',
        outputIndex: 0
    })
    const result = reconcileLedger(
        window,
        [snapshot({ account: 'C', owner: 'C', before: 0n, after: 100n })],
        [first, second]
    )
    assert.equal(result.groups.find((g) => g.owner === 'C')?.confirmed, 100n)
})

test('a delivery from another sender does not close an obligation', () => {
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [snapshot({ account: 'B', owner: 'B', before: 0n, after: 100n })],
                [
                    entry({
                        id: 'obl-ab',
                        kind: 'obligation',
                        evidence: ['delivery'],
                        account: 'B',
                        owner: 'B',
                        amount: 100n,
                        sender: 'A',
                        recipient: 'B',
                        messageHash: 'hash-ab',
                        senderTransaction: 'tx-a',
                        transfer: 'transfer-ab'
                    }),
                    entry({
                        id: 'credit-db',
                        kind: 'credit',
                        account: 'B',
                        owner: 'B',
                        amount: 100n,
                        settles: 'obl-ab',
                        sender: 'D',
                        recipient: 'B',
                        messageHash: 'hash-db',
                        senderTransaction: 'tx-d',
                        outputIndex: 0,
                        recipientTransaction: 'tx-b',
                        transfer: 'transfer-ab'
                    })
                ]
            ),
        /does not match the sender or message/
    )
})

test('a delivery from another sender does not close an obligation without a message hash', () => {
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [snapshot({ account: 'B', owner: 'B', before: 0n, after: 100n })],
                [
                    entry({
                        id: 'obl-ab',
                        kind: 'obligation',
                        evidence: ['delivery'],
                        account: 'B',
                        owner: 'B',
                        amount: 100n,
                        sender: 'A',
                        recipient: 'B',
                        transfer: 'transfer-ab'
                    }),
                    entry({
                        id: 'credit-db',
                        kind: 'credit',
                        account: 'B',
                        owner: 'B',
                        amount: 100n,
                        settles: 'obl-ab',
                        sender: 'D',
                        recipient: 'B',
                        messageHash: 'hash-db',
                        senderTransaction: 'tx-d',
                        outputIndex: 0,
                        recipientTransaction: 'tx-b',
                        transfer: 'transfer-ab'
                    })
                ]
            ),
        /does not match the sender or message/
    )
})

test('a settlement naming a different message hash is refused', () => {
    assert.throws(
        () =>
            reconcileLedger(
                window,
                [snapshot({ account: 'B', owner: 'B', before: 0n, after: 100n })],
                [
                    entry({
                        id: 'obl-ab',
                        kind: 'obligation',
                        evidence: ['delivery'],
                        account: 'B',
                        owner: 'B',
                        amount: 100n,
                        sender: 'A',
                        recipient: 'B',
                        messageHash: 'hash-ab',
                        senderTransaction: 'tx-a',
                        transfer: 'transfer-ab'
                    }),
                    entry({
                        id: 'credit-ab',
                        kind: 'credit',
                        account: 'B',
                        owner: 'B',
                        amount: 100n,
                        settles: 'obl-ab',
                        sender: 'A',
                        recipient: 'B',
                        messageHash: 'hash-other',
                        senderTransaction: 'tx-a',
                        outputIndex: 0,
                        recipientTransaction: 'tx-b',
                        transfer: 'transfer-ab'
                    })
                ]
            ),
        /incomplete delivery evidence|does not match the sender or message/
    )
})

test('a delivery from the named sender and message still closes an obligation', () => {
    const result = reconcileLedger(
        window,
        [snapshot({ account: 'B', owner: 'B', before: 0n, after: 100n })],
        [
            entry({
                id: 'obl-ab',
                kind: 'obligation',
                evidence: ['delivery'],
                account: 'B',
                owner: 'B',
                amount: 100n,
                sender: 'A',
                recipient: 'B',
                messageHash: 'hash-ab',
                senderTransaction: 'tx-a',
                transfer: 'transfer-ab'
            }),
            entry({
                id: 'credit-ab',
                kind: 'credit',
                account: 'B',
                owner: 'B',
                amount: 100n,
                settles: 'obl-ab',
                sender: 'A',
                recipient: 'B',
                messageHash: 'hash-ab',
                senderTransaction: 'tx-a',
                outputIndex: 0,
                recipientTransaction: 'tx-b',
                transfer: 'transfer-ab'
            })
        ]
    )
    assert.equal(result.groups.find((g) => g.owner === 'B')?.confirmed, 100n)
    assert.equal(result.groups.find((g) => g.owner === 'B')?.outstanding, 0n)
})

test('a confirmed obligation and a credit cannot claim the same delivery', () => {
    const delivery = {
        sender: 'A',
        recipient: 'B',
        messageHash: 'hash-ab-100',
        senderTransaction: 'tx-a',
        outputIndex: 0,
        recipientTransaction: 'tx-b',
        receipt: 'tx-b'
    }
    const obligation = entry({
        id: 'obl-ab',
        kind: 'obligation',
        account: 'B',
        owner: 'B',
        amount: 100n,
        transfer: 'transfer-ab',
        ...delivery
    })
    const credit = entry({
        id: 'credit-ab',
        kind: 'credit',
        account: 'B',
        owner: 'B',
        amount: 100n,
        ...delivery
    })
    const snaps = [snapshot({ account: 'B', owner: 'B', before: 0n, after: 200n })]
    assert.throws(
        () => reconcileLedger(window, snaps, [obligation, credit]),
        /claim the same delivered message/
    )
    assert.throws(
        () => reconcileLedger(window, snaps, [credit, obligation]),
        /claim the same delivered message/
    )
    const single = reconcileLedger(
        window,
        [snapshot({ account: 'B', owner: 'B', before: 0n, after: 100n })],
        [obligation]
    )
    assert.equal(group(single, 'B').confirmed, 100n)
    assert.equal(group(single, 'B').outstanding, 0n)
    const open = { ...obligation, evidence: ['call'] as LedgerEntry['evidence'], receipt: undefined }
    const settled = reconcileLedger(
        window,
        [snapshot({ account: 'B', owner: 'B', before: 0n, after: 100n })],
        [open, { ...credit, settles: 'obl-ab', transfer: 'transfer-ab' }]
    )
    assert.equal(group(settled, 'B').confirmed, 100n)
    assert.equal(group(settled, 'B').outstanding, 0n)
})

test('a different message does not close a prepared direct transfer', () => {
    const obligation = entry({
        id: 'obl-ab',
        kind: 'obligation',
        account: 'A',
        owner: 'alice',
        amount: 100n,
        sender: 'A',
        recipient: 'B',
        messageHash: 'hash-ab',
        transfer: 'transfer-ab',
        evidence: ['call'],
        receipt: undefined
    })
    const credit = entry({
        id: 'credit-ab',
        kind: 'credit',
        account: 'B',
        owner: 'alice',
        amount: 100n,
        settles: 'obl-ab',
        sender: 'A',
        recipient: 'B',
        messageHash: 'hash-other',
        senderTransaction: 'tx-a',
        outputIndex: 0,
        recipientTransaction: 'tx-b',
        transfer: 'transfer-ab',
        receipt: 'tx-b'
    })
    const snaps = [snapshot({ account: 'B', owner: 'alice', before: 0n, after: 100n })]
    assert.throws(
        () => reconcileLedger(window, snaps, [obligation, credit]),
        /does not match the sender or message/
    )
    const matching = reconcileLedger(window, snaps, [obligation, { ...credit, messageHash: 'hash-ab' }])
    assert.equal(group(matching, 'alice').confirmed, 100n)
    assert.equal(group(matching, 'alice').outstanding, 0n)
    const confirmed = reconcileLedger(window, snaps, [
        {
            ...obligation,
            account: 'B',
            evidence: ['receipt', 'snapshot'] as LedgerEvidence[],
            receipt: 'tx-b'
        }
    ])
    assert.equal(group(confirmed, 'alice').confirmed, 100n)
    assert.equal(group(confirmed, 'alice').outstanding, 0n)
})

test('an outgoing debit in a linked transaction is not checked against its input cell', () => {
    const snaps = [
        snapshot({ account: 'B', owner: 'bob', before: 0n, after: 30n }),
        snapshot({ account: 'C', owner: 'carol', before: 0n, after: 0n })
    ]
    const debit = {
        id: 'debit-bc',
        kind: 'instruction' as const,
        account: 'B',
        owner: 'bob',
        asset: 'TON',
        unit: 'nanotons',
        amount: -70n,
        sender: 'B',
        recipient: 'C',
        messageHash: 'hash-bc'
    }
    const transactions: LedgerLinkedTransaction[] = [
        {
            id: 'tx-b',
            position: 15,
            input: { sender: 'A', recipient: 'B', messageHash: 'hash-ab' },
            entries: [
                {
                    id: 'credit-ab',
                    kind: 'credit',
                    account: 'B',
                    owner: 'bob',
                    asset: 'TON',
                    unit: 'nanotons',
                    amount: 100n,
                    sender: 'A',
                    recipient: 'B',
                    messageHash: 'hash-ab'
                },
                debit,
                {
                    id: 'obl-bc',
                    kind: 'obligation',
                    account: 'C',
                    owner: 'carol',
                    asset: 'TON',
                    unit: 'nanotons',
                    amount: 70n,
                    sender: 'B',
                    recipient: 'C',
                    messageHash: 'hash-bc',
                    evidence: ['call']
                }
            ]
        }
    ]
    const ledger = reconcileLedger(window, snaps, entriesFromLinkedTransactions(transactions, snaps))
    assert.equal(group(ledger, 'bob').confirmed, 30n)
    assert.equal(group(ledger, 'bob').difference, 0n)
    assert.equal(group(ledger, 'carol').outstanding, 70n)
    const wrongSender = [
        { ...transactions[0], entries: [{ ...debit, sender: 'D' }] }
    ] as LedgerLinkedTransaction[]
    assert.throws(() => entriesFromLinkedTransactions(wrongSender, snaps), /does not match the input cell/)
})

test('call and notification evidence in a linked transaction never becomes a receipt', () => {
    const snaps = [
        snapshot({ account: 'B', owner: 'bob', before: 0n, after: 100n }),
        snapshot({ account: 'C', owner: 'carol', before: 0n, after: 100n }),
        snapshot({ account: 'D', owner: 'dave', before: 0n, after: 100n }),
        snapshot({ account: 'E', owner: 'erin', before: 0n, after: 100n })
    ]
    const row = (id: string, account: string, owner: string, evidence?: LedgerEntry['evidence']) => ({
        id,
        kind: 'credit' as const,
        account,
        owner,
        asset: 'TON',
        unit: 'nanotons',
        amount: 100n,
        receipt: 'claimed-receipt',
        evidence
    })
    const entries = entriesFromLinkedTransactions(
        [
            {
                id: 'tx-weak',
                position: 15,
                entries: [
                    row('call-row', 'B', 'bob', ['call']),
                    row('notification-row', 'C', 'carol', ['notification']),
                    row('both-row', 'D', 'dave', ['call', 'notification']),
                    row('receipt-row', 'E', 'erin', ['receipt'])
                ]
            }
        ],
        snaps
    )
    for (const id of ['call-row', 'notification-row', 'both-row']) {
        const found = entries.find((item) => item.id === id)
        assert.equal(found?.receipt, undefined)
        assert.equal(found?.evidence?.includes('receipt'), false)
    }
    const ledger = reconcileLedger(window, snaps, entries)
    assert.equal(group(ledger, 'bob').confirmed, 0n)
    assert.equal(group(ledger, 'bob').unconfirmed, 100n)
    assert.equal(group(ledger, 'carol').confirmed, 0n)
    assert.equal(group(ledger, 'dave').confirmed, 0n)
    assert.equal(group(ledger, 'erin').confirmed, 100n)
})

test('a sender output is debited once, in either row order', () => {
    const credit = entry({
        id: 'credit-ab',
        account: 'B',
        owner: 'B',
        amount: 100n,
        sender: 'A',
        recipient: 'B'
    })
    const debit = entry({
        id: 'debit-bc',
        account: 'B',
        owner: 'B',
        amount: -60n,
        sender: 'B',
        recipient: 'C',
        senderTransaction: 'tx-b',
        outputIndex: 0
    })
    const copy = { ...debit, id: 'debit-bc-copy' }
    for (const rows of [
        [credit, debit, copy],
        [copy, debit, credit]
    ]) {
        assert.throws(
            () =>
                reconcileLedger(
                    window,
                    [snapshot({ account: 'B', owner: 'B', before: 0n, after: 80n })],
                    rows
                ),
            /same sender output|same delivered message/
        )
    }
    const replay = reconcileLedger(
        window,
        [snapshot({ account: 'B', owner: 'B', before: 0n, after: 40n })],
        [credit, debit, { ...debit }]
    )
    assert.equal(group(replay, 'B').difference, 0n)
    const other = reconcileLedger(
        window,
        [snapshot({ account: 'B', owner: 'B', before: 0n, after: 20n })],
        [credit, debit, { ...debit, id: 'debit-bd', amount: -20n, recipient: 'D', outputIndex: 1 }]
    )
    assert.equal(group(other, 'B').difference, 0n)
})

function directSettlement(obligation: object, credit: object, extra: ReturnType<typeof entry>[] = []) {
    return reconcileLedger(
        window,
        [snapshot({ account: 'B', owner: 'B', before: 0n, after: 100n })],
        [
            entry({
                id: 'obl-ab',
                kind: 'obligation',
                account: 'B',
                owner: 'B',
                amount: 100n,
                sender: 'A',
                recipient: 'B',
                transfer: 'transfer-ab',
                evidence: ['delivery'],
                ...obligation
            }),
            entry({
                id: 'credit-ab',
                account: 'B',
                owner: 'B',
                amount: 100n,
                sender: 'A',
                recipient: 'B',
                transfer: 'transfer-ab',
                settles: 'obl-ab',
                ...credit
            }),
            ...extra
        ]
    )
}

test('a known direct sender is checked without a hash for every evidence kind', () => {
    for (const evidence of [['call'], ['notification'], ['execution'], ['delivery'], undefined] as const) {
        assert.throws(
            () => directSettlement({ evidence }, { sender: 'D' }),
            /does not match|is not|incomplete/,
            String(evidence)
        )
    }
    assert.throws(
        () =>
            directSettlement(
                { evidence: ['call'], messageHash: 'hash-ab' },
                {
                    sender: 'D',
                    messageHash: 'hash-db',
                    openingSender: 'A',
                    openingRecipient: 'B',
                    openingMessageHash: 'hash-ab'
                }
            ),
        /does not match|is not|incomplete/
    )
    assert.equal(group(directSettlement({}, {}), 'B').outstanding, 0n)
})

test('a direct delivery matches every named transaction reference', () => {
    const named = {
        messageHash: 'hash-ab',
        senderTransaction: 'tx-a',
        outputIndex: 0,
        recipientTransaction: 'tx-b'
    }
    const exact = { ...named, receipt: 'tx-b' }
    assert.equal(group(directSettlement(named, exact), 'B').outstanding, 0n)
    const wrong: object[] = [
        { senderTransaction: 'tx-x' },
        { outputIndex: 1 },
        { recipientTransaction: 'tx-x', receipt: 'tx-x' },
        { recipientTransaction: 'tx-b', receipt: 'tx-x' },
        { messageHash: 'hash-x' },
        { senderTransaction: undefined },
        { outputIndex: undefined },
        { recipientTransaction: undefined },
        { messageHash: undefined },
        { sender: 'B', recipient: 'A' },
        { senderTransaction: 'tx-x', outputIndex: 1, recipientTransaction: 'tx-x', receipt: 'tx-x' }
    ]
    for (const change of wrong)
        assert.throws(
            () => directSettlement(named, { ...exact, ...change }),
            /does not match|is not|incomplete/
        )
    assert.throws(
        () =>
            directSettlement(
                { ...named, messageHash: undefined },
                { ...exact, messageHash: undefined, outputIndex: 1 }
            ),
        /does not match|is not|incomplete/
    )
})

test('a multi-hop beneficiary obligation keeps its opening binding', () => {
    const result = reconcileLedger(
        window,
        [snapshot({ account: 'C', owner: 'C', before: 0n, after: 100n })],
        [
            entry({
                id: 'obl-ab',
                kind: 'obligation',
                account: 'C',
                owner: 'C',
                amount: 100n,
                sender: 'A',
                recipient: 'C',
                beneficiary: 'C',
                transfer: 'transfer-ab',
                evidence: ['delivery'],
                messageHash: 'hash-ab',
                openingSender: 'A',
                openingRecipient: 'C',
                openingMessageHash: 'hash-ab'
            }),
            entry({
                id: 'credit-ab',
                account: 'C',
                owner: 'C',
                amount: 100n,
                sender: 'B',
                recipient: 'C',
                transfer: 'transfer-ab',
                settles: 'obl-ab',
                messageHash: 'hash-bc',
                openingSender: 'A',
                openingRecipient: 'C',
                openingMessageHash: 'hash-ab',
                senderTransaction: 'tx-b',
                outputIndex: 0,
                recipientTransaction: 'tx-c',
                receipt: 'tx-c'
            })
        ]
    )
    assert.equal(group(result, 'C').outstanding, 0n)
})

function linkedDebit(debit: object, child: object) {
    return entriesFromLinkedTransactions(
        [
            { id: 'tx-a', position: 0, entries: [] },
            {
                id: 'tx-b',
                position: 1,
                parentId: 'tx-a',
                input: { sender: 'A', recipient: 'B', messageHash: 'hash-ab', amount: 100n },
                entries: [
                    entry({
                        id: 'debit-bc',
                        kind: 'instruction',
                        account: 'B',
                        owner: 'B',
                        amount: -60n,
                        sender: 'B',
                        recipient: 'C',
                        messageHash: 'hash-bc',
                        senderTransaction: 'tx-b',
                        outputIndex: 0,
                        recipientTransaction: 'tx-c',
                        receipt: 'tx-b',
                        ...debit
                    })
                ]
            },
            {
                id: 'tx-c',
                position: 2,
                parentId: 'tx-b',
                input: { sender: 'B', recipient: 'C', messageHash: 'hash-bc', amount: 60n, outputIndex: 0 },
                entries: [],
                ...child
            }
        ],
        []
    )
}

test('an outgoing debit matches the named child transaction input', () => {
    assert.equal(linkedDebit({}, {})[0].amount, -60n)
    const debitChanges: object[] = [
        { senderTransaction: 'tx-x' },
        { senderTransaction: undefined },
        { outputIndex: 1 },
        { outputIndex: undefined },
        { recipientTransaction: 'tx-x' },
        { recipientTransaction: undefined },
        { sender: 'A' },
        { recipient: 'D' },
        { messageHash: 'hash-x' },
        { messageHash: undefined },
        { amount: -61n }
    ]
    for (const change of debitChanges)
        assert.throws(
            () => linkedDebit(change, {}),
            /does not match|child|is not|incomplete|missing|parent|input|unknown/
        )
    const input = { sender: 'B', recipient: 'C', messageHash: 'hash-bc', amount: 60n, outputIndex: 0 }
    const childChanges: object[] = [
        { parentId: 'tx-x' },
        { parentId: undefined },
        { input: undefined },
        { input: { ...input, sender: 'A' } },
        { input: { ...input, recipient: 'D' } },
        { input: { ...input, messageHash: 'hash-x' } },
        { input: { ...input, amount: 61n } },
        { input: { sender: 'B', recipient: 'C', messageHash: 'hash-bc', outputIndex: 0 } },
        { input: { ...input, outputIndex: 1 } },
        { input: { sender: 'B', recipient: 'C', messageHash: 'hash-bc', amount: 60n } }
    ]
    for (const change of childChanges)
        assert.throws(
            () => linkedDebit({}, change),
            /does not match|child|is not|incomplete|missing|parent|input|unknown/
        )
})

function linkedObligation(change: object) {
    return entriesFromLinkedTransactions(
        [
            { id: 'tx-a', position: 0, entries: [] },
            {
                id: 'tx-b',
                position: 1,
                parentId: 'tx-a',
                input: { sender: 'A', recipient: 'B', messageHash: 'hash-ab', amount: 100n },
                entries: [
                    entry({
                        id: 'obl-bc',
                        kind: 'obligation',
                        account: 'B',
                        amount: 70n,
                        sender: 'B',
                        recipient: 'C',
                        messageHash: 'hash-bc',
                        evidence: ['call'],
                        receipt: undefined,
                        ...change
                    })
                ]
            },
            {
                id: 'tx-c',
                position: 2,
                parentId: 'tx-b',
                input: { sender: 'B', recipient: 'C', messageHash: 'hash-bc', amount: 70n, outputIndex: 0 },
                entries: []
            }
        ],
        []
    )
}

test('an outgoing obligation names the sending and child transactions', () => {
    assert.equal(linkedObligation({ senderTransaction: 'tx-b' })[0].senderTransaction, 'tx-b')
    assert.equal(linkedObligation({ recipientTransaction: 'tx-c' })[0].recipientTransaction, 'tx-c')
    assert.equal(linkedObligation({ senderTransaction: 'tx-b', recipientTransaction: 'tx-c' }).length, 1)
    assert.throws(() => linkedObligation({ senderTransaction: 'tx-a' }), /does not match|is not|incomplete/)
    assert.throws(
        () => linkedObligation({ recipientTransaction: 'tx-b' }),
        /does not match|is not|incomplete/
    )
    const incoming = entriesFromLinkedTransactions(
        [
            { id: 'tx-a', position: 0, entries: [] },
            {
                id: 'tx-b',
                position: 1,
                parentId: 'tx-a',
                input: { sender: 'A', recipient: 'B', messageHash: 'hash-ab', amount: 100n },
                entries: [
                    entry({
                        id: 'obl-ab',
                        kind: 'obligation',
                        account: 'B',
                        owner: 'B',
                        amount: 100n,
                        sender: 'A',
                        recipient: 'B',
                        messageHash: 'hash-ab',
                        senderTransaction: 'tx-a',
                        recipientTransaction: 'tx-b'
                    })
                ]
            }
        ],
        []
    )
    assert.equal(incoming[0].senderTransaction, 'tx-a')
})

function linkedEvidence(evidence: readonly LedgerEvidence[] | undefined, receipt: string | undefined) {
    return entriesFromLinkedTransactions(
        [
            { id: 'tx-a', position: 0, entries: [] },
            {
                id: 'tx-b',
                position: 1,
                parentId: 'tx-a',
                input: { sender: 'A', recipient: 'B', messageHash: 'hash-ab', amount: 100n },
                entries: [
                    entry({
                        id: 'credit-ab',
                        kind: 'credit',
                        amount: 60n,
                        sender: 'A',
                        recipient: 'B',
                        messageHash: 'hash-ab',
                        ...(evidence ? { evidence: [...evidence] } : { evidence: undefined }),
                        receipt
                    })
                ]
            }
        ],
        []
    )[0]
}

test('explicit evidence without a receipt stays pending on conversion', () => {
    const weak = [
        ['call'],
        ['notification'],
        ['execution'],
        ['delivery'],
        ['call', 'execution'],
        ['notification', 'execution'],
        ['delivery', 'execution'],
        ['receipt'],
        ['snapshot'],
        ['receipt', 'snapshot'],
        ['execution', 'snapshot']
    ] as const
    for (const evidence of weak) {
        const converted = linkedEvidence(evidence, undefined)
        assert.equal(converted.receipt, undefined, evidence.join(','))
        assert.deepEqual(converted.evidence, evidence)
    }
    const later = linkedEvidence(['execution', 'receipt'], 'tx-b')
    assert.equal(later.receipt, 'tx-b')
    assert.equal(linkedEvidence(['receipt'], 'tx-b').receipt, 'tx-b')
    const implicit = linkedEvidence(undefined, undefined)
    assert.equal(implicit.receipt, 'tx-b')
    assert.ok(implicit.evidence?.includes('receipt'))
})

test('an aborted link never settles from delivery', () => {
    const link = {
        message: {
            hash: 'hash-ab',
            src: 'A',
            dest: 'B',
            createdLt: '1',
            bounce: false,
            bounced: false,
            body: '',
            value: '100'
        },
        sender: { event: 'tx-a', lt: '1', hash: 'tx-a' },
        index: 0,
        recipient: { event: 'tx-b', lt: '2', hash: 'tx-b' },
        returned: false,
        delivery: 'confirmed' as const,
        aborted: true
    }
    const base = {
        id: 'credit-ab',
        kind: 'credit' as const,
        settles: 'obl-ab',
        transfer: 'transfer-ab',
        owner: 'B',
        asset: 'TON',
        unit: 'nanotons',
        account: 'B',
        position: 15,
        link: link as never
    }
    assert.equal(settlementFromDelivery({ ...base, aborted: false }), undefined)
    assert.equal(settlementFromDelivery({ ...base, aborted: true }), undefined)
    assert.equal(settlementFromDelivery(base), undefined)
    const live = settlementFromDelivery({ ...base, link: { ...link, aborted: false } as never })
    assert.equal(live?.amount, 100n)
})

test('an incoming obligation keeps the parent transaction binding', () => {
    const incoming = entriesFromLinkedTransactions(
        [
            { id: 'tx-a', position: 0, entries: [] },
            {
                id: 'tx-b',
                position: 1,
                parentId: 'tx-a',
                input: { sender: 'A', recipient: 'B', messageHash: 'hash-ab', amount: 100n },
                entries: [
                    entry({
                        id: 'obl-ab',
                        kind: 'credit',
                        account: 'B',
                        owner: 'B',
                        amount: 100n,
                        sender: 'A',
                        recipient: 'B',
                        messageHash: 'hash-ab',
                        senderTransaction: 'tx-a',
                        recipientTransaction: 'tx-b'
                    })
                ]
            }
        ],
        []
    )
    assert.equal(incoming[0].senderTransaction, 'tx-a')
})

test('supplied weak evidence stays pending despite a claimed receipt', () => {
    for (const evidence of [
        ['execution'],
        ['call'],
        ['notification'],
        ['execution', 'call'],
        ['snapshot'],
        ['receipt'],
        ['receipt', 'snapshot']
    ]) {
        const receipt = evidence.includes('receipt') ? '   ' : 'claimed-receipt'
        assert.equal(linkedEvidence(evidence as LedgerEvidence[], receipt).receipt, undefined)
    }
    assert.equal(linkedEvidence(['receipt', 'snapshot'], 'real').receipt, 'real')
})
test('60 JET stays outstanding until a later receipt counts it once', () => {
    const due = entry({
        id: 'due-jet',
        kind: 'obligation',
        account: 'b',
        owner: 'bob',
        amount: 60n,
        asset: 'JET',
        unit: 'jettons',
        sender: 'a',
        recipient: 'b',
        evidence: [],
        receipt: undefined
    })
    const weak = entry({
        id: 'credit-jet',
        account: 'b',
        owner: 'bob',
        amount: 60n,
        asset: 'JET',
        unit: 'jettons',
        sender: 'a',
        recipient: 'b',
        settles: 'due-jet',
        evidence: ['execution'],
        receipt: 'claimed-receipt'
    })
    const fee = entry({
        id: 'fee',
        kind: 'fee',
        account: 'b',
        owner: 'bob',
        amount: -1n,
        sender: 'b',
        recipient: 'b'
    })
    const snaps = (jet: bigint) => [
        snapshot({ account: 'b', owner: 'bob', after: jet, asset: 'JET', unit: 'jettons' }),
        snapshot({ account: 'b', owner: 'bob', after: -1n })
    ]
    const pending = group(reconcileLedger(window, snaps(0n), [due, weak, fee]), 'bob', 'JET', 'jettons')
    assert.equal(pending.difference, 0n)
    assert.equal(pending.outstanding, 60n)
    const later = { ...weak, evidence: ['receipt', 'snapshot'] as LedgerEvidence[], receipt: 'real-receipt' }
    const settled = group(
        reconcileLedger(window, snaps(60n), [due, later, later, fee]),
        'bob',
        'JET',
        'jettons'
    )
    assert.equal(settled.difference, 0n)
    assert.equal(settled.outstanding, 0n)
})
test('undefined recipient and unrelated instruction do not bind direct credit', () => {
    assert.throws(() => directSettlement({}, { recipient: undefined, sender: 'D' }))
    const unrelated = entry({
        id: 'unrelated',
        kind: 'instruction',
        account: 'B',
        owner: 'bob',
        amount: -100n,
        sender: 'B',
        recipient: 'A',
        evidence: ['call'],
        receipt: undefined
    })
    assert.throws(() => directSettlement({}, { recipient: 'B', sender: 'D' }, [unrelated]))
    assert.equal(group(directSettlement({}, { recipient: 'B', sender: 'A' }), 'B').outstanding, 0n)
})
test('outgoing debit runs through the child check', () => {
    assert.throws(() =>
        linkedDebit(
            {
                kind: 'instruction',
                messageHash: 'hash-x',
                senderTransaction: undefined,
                outputIndex: undefined,
                recipientTransaction: undefined,
                receipt: undefined
            },
            {}
        )
    )
    assert.equal(
        linkedDebit(
            {
                kind: 'instruction',
                messageHash: 'hash-ab',
                senderTransaction: undefined,
                outputIndex: undefined,
                recipientTransaction: undefined,
                receipt: undefined
            },
            {}
        )[0]?.amount,
        -60n
    )
})
test('replay conflicts in input amount or output index are rejected', () => {
    const row = entry({
        id: 'row-c',
        account: 'c',
        owner: 'carol',
        amount: 60n,
        sender: 'b',
        recipient: 'c',
        messageHash: 'hash-bc'
    })
    const base = {
        id: 'tx-c',
        position: 15,
        input: { sender: 'b', recipient: 'c', amount: 60n, messageHash: 'hash-bc', outputIndex: 0 },
        entries: [row]
    }
    for (const changed of [{ amount: 61n }, { outputIndex: 1 }]) {
        const replay = { ...base, input: { ...base.input, ...changed } }
        assert.throws(() => entriesFromLinkedTransactions([base, replay], []))
        assert.throws(() => entriesFromLinkedTransactions([replay, base], []))
    }
    assert.equal(entriesFromLinkedTransactions([base, base], []).length, 1)
})
test('two distinct credits from one recipient transaction confirm', () => {
    const due = entry({
        id: 'due-200',
        transfer: 't-200',
        kind: 'obligation',
        account: 'b',
        owner: 'bob',
        amount: 200n,
        sender: 'a',
        recipient: 'b',
        evidence: [],
        receipt: undefined
    })
    const first = entry({
        id: 'credit-1',
        transfer: 't-200',
        account: 'b',
        owner: 'bob',
        amount: 100n,
        sender: 'a',
        recipient: 'b',
        settles: 'due-200',
        messageHash: 'hash-1',
        senderTransaction: 'tx-a',
        outputIndex: 0,
        recipientTransaction: 'tx-b',
        receipt: 'receipt-b'
    })
    const second = entry({
        id: 'credit-2',
        transfer: 't-200',
        account: 'b',
        owner: 'bob',
        amount: 100n,
        sender: 'a',
        recipient: 'b',
        settles: 'due-200',
        messageHash: 'hash-2',
        senderTransaction: 'tx-a',
        outputIndex: 1,
        recipientTransaction: 'tx-b',
        receipt: 'receipt-b'
    })
    for (const credits of [
        [first, second],
        [second, first]
    ]) {
        const result = group(
            reconcileLedger(
                window,
                [snapshot({ account: 'b', owner: 'bob', after: 200n })],
                [due, ...credits]
            ),
            'bob'
        )
        assert.equal(result.difference, 0n)
        assert.equal(result.outstanding, 0n)
    }
})
