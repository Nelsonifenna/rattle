// Reconciliation of prepared ledger rows.
//
// Scope: the caller supplies balance snapshots and either prepared entries
// or linked transactions. entriesFromLinkedTransactions builds entries from
// those transactions and checks that each parent exists and is earlier, but
// it does not verify that a child follows from its parent message. That
// message linking belongs to rattle#35. No transaction parsing happens here.
//
// Amounts are signed from the point of view of the named owner: a positive
// amount increases that owner's balance and a negative amount decreases it.
// Rows are grouped by asset, unit and owner. A receipt is never part of the
// group key, so an owner's observed balance is counted once however many
// receipts the owner has; the per receipt split is kept in `receipts`.
//
// An entry is confirmed only when it carries both receipt and snapshot
// evidence, a nonempty receipt reference, and an after snapshot exists for
// the same account, asset, unit and owner. Call or notification evidence on
// its own never confirms an entry and never discharges an obligation.
// Unconfirmed entries and outstanding obligations are reported separately
// and are never netted against confirmed amounts or against each other.
//
// `inTransit` is the signed outstanding obligation amount: positive when the
// amount is still owed to the owner, negative when it is still owed by the
// owner. It is an informational view of `outstanding`, not an extra amount,
// so it is not added into `confirmed`, `difference` or any total again.
//
// `difference` is confirmed minus the observed balance change. A nonzero
// difference is unexplained by confirmed entries, including a balance change
// with no entries at all.
//
// Grand totals are kept per asset and unit. Amounts in different assets or
// units are never added together. Identity fields are trimmed, so a
// padded duplicate is the same row, not a second balance. Comparing two
// ledgers reports per account and per receipt changes as well as group
// totals, so moving an amount between accounts or receipts is visible.

export type LedgerEvidence = 'call' | 'notification' | 'receipt' | 'snapshot'

export type LedgerEntryKind = 'instruction' | 'credit' | 'return' | 'fee' | 'obligation'

export interface LedgerWindow {
    // Observation positions. The before balances are observed at `from`, the
    // after balances at `to`, and entries must fall in (from, to].
    from: number
    to: number
}

export interface LedgerSnapshot {
    account: string
    asset: string
    unit: string
    owner: string
    // An omitted state is unknown, not zero: observed change and difference are
    // undefined and the group is incomplete until both states are supplied.
    before?: bigint
    after?: bigint
    beforePosition?: number
    afterPosition?: number
}

export interface LedgerEntry {
    id: string
    kind: LedgerEntryKind
    account: string
    asset: string
    unit: string
    owner: string
    amount: bigint
    evidence: LedgerEvidence[]
    receipt?: string
    settles?: string
    position: number
}

export interface LedgerReceiptBreakdown {
    // The empty string groups entries that carry no receipt reference.
    receipt: string
    instruction: bigint
    credit: bigint
    return: bigint
    fee: bigint
    obligation: bigint
    confirmed: bigint
    unconfirmed: bigint
    outstanding: bigint
    outstandingOwedToOwner: bigint
    outstandingOwedByOwner: bigint
    inTransit: bigint
}

export interface LedgerOpenObligation {
    id: string
    account: string
    asset: string
    unit: string
    owner: string
    receipt?: string
    amount: bigint
}

export interface LedgerAccountBreakdown {
    account: string
    before?: bigint
    after?: bigint
    observedChange?: bigint
    confirmed: bigint
    unconfirmed: bigint
    outstanding: bigint
    outstandingOwedToOwner: bigint
    outstandingOwedByOwner: bigint
    inTransit: bigint
    difference?: bigint
    complete: boolean
}

export interface LedgerGroup {
    asset: string
    unit: string
    owner: string
    before?: bigint
    after?: bigint
    observedChange?: bigint
    instruction: bigint
    credit: bigint
    return: bigint
    fee: bigint
    obligation: bigint
    confirmed: bigint
    unconfirmed: bigint
    outstanding: bigint
    outstandingOwedToOwner: bigint
    outstandingOwedByOwner: bigint
    inTransit: bigint
    difference?: bigint
    complete: boolean
    accounts: LedgerAccountBreakdown[]
    openObligations: LedgerOpenObligation[]
    receipts: LedgerReceiptBreakdown[]
}

export interface LedgerTotal {
    asset: string
    unit: string
    before?: bigint
    after?: bigint
    observedChange?: bigint
    confirmed: bigint
    unconfirmed: bigint
    outstanding: bigint
    outstandingOwedToOwner: bigint
    outstandingOwedByOwner: bigint
    inTransit: bigint
    difference?: bigint
    complete: boolean
}

export interface Ledger {
    window: LedgerWindow
    groups: LedgerGroup[]
    grandTotals: LedgerTotal[]
}

export interface LedgerAccountDifference {
    account: string
    before?: bigint
    after?: bigint
    observedChange?: bigint
    confirmed: bigint
    unconfirmed: bigint
    outstanding: bigint
    outstandingOwedToOwner: bigint
    outstandingOwedByOwner: bigint
    inTransit: bigint
    difference?: bigint
    complete: boolean
}

export interface LedgerDifference {
    asset: string
    unit: string
    owner: string
    before?: bigint
    after?: bigint
    observedChange?: bigint
    instruction: bigint
    credit: bigint
    return: bigint
    fee: bigint
    obligation: bigint
    confirmed: bigint
    unconfirmed: bigint
    outstanding: bigint
    outstandingOwedToOwner: bigint
    outstandingOwedByOwner: bigint
    inTransit: bigint
    difference?: bigint
    complete: boolean
    accountDifferences: LedgerAccountDifference[]
    receiptDifferences: LedgerReceiptBreakdown[]
    openObligations: LedgerOpenObligation[]
}

export interface LedgerComparison {
    differences: LedgerDifference[]
    grandTotalsBefore: LedgerTotal[]
    grandTotalsAfter: LedgerTotal[]
}

const keyOf = (...parts: string[]) => JSON.stringify(parts)

function requireText(value: string, field: string): string {
    if (value.trim() === '') throw new Error(`ledger ${field} must not be empty`)
    return value.trim()
}

function requirePosition(value: number, field: string): number {
    if (!Number.isSafeInteger(value)) {
        throw new Error(`ledger ${field} position must be an integer`)
    }
    return value
}

function emptyBreakdown(receipt: string): LedgerReceiptBreakdown {
    return {
        receipt,
        instruction: 0n,
        credit: 0n,
        return: 0n,
        fee: 0n,
        obligation: 0n,
        confirmed: 0n,
        unconfirmed: 0n,
        outstanding: 0n,
        outstandingOwedToOwner: 0n,
        outstandingOwedByOwner: 0n,
        inTransit: 0n
    }
}

function emptyGroup(asset: string, unit: string, owner: string): LedgerGroup {
    return {
        asset,
        unit,
        owner,
        before: 0n,
        after: 0n,
        observedChange: 0n,
        instruction: 0n,
        credit: 0n,
        return: 0n,
        fee: 0n,
        obligation: 0n,
        confirmed: 0n,
        unconfirmed: 0n,
        outstanding: 0n,
        outstandingOwedToOwner: 0n,
        outstandingOwedByOwner: 0n,
        inTransit: 0n,
        difference: 0n,
        complete: false,
        accounts: [],
        openObligations: [],
        receipts: []
    }
}

function mergeSnapshots(window: LedgerWindow, snapshots: LedgerSnapshot[]): LedgerSnapshot[] {
    const merged = new Map<string, LedgerSnapshot>()
    for (const raw of snapshots) {
        const snapshot = {
            ...raw,
            account: requireText(raw.account, 'snapshot account'),
            asset: requireText(raw.asset, 'snapshot asset'),
            unit: requireText(raw.unit, 'snapshot unit'),
            owner: requireText(raw.owner, 'snapshot owner')
        }
        if (snapshot.before === undefined && snapshot.after === undefined) {
            throw new Error('ledger snapshot must carry a before or after balance')
        }
        if (snapshot.before !== undefined) {
            if (snapshot.beforePosition === undefined) {
                throw new Error('ledger snapshot before balance needs a position')
            }
            requirePosition(snapshot.beforePosition, 'snapshot before')
            if (snapshot.beforePosition !== window.from) {
                throw new Error('ledger snapshot before position is outside the window')
            }
        } else if (snapshot.beforePosition !== undefined) {
            throw new Error('ledger snapshot before position has no balance')
        }
        if (snapshot.after !== undefined) {
            if (snapshot.afterPosition === undefined) {
                throw new Error('ledger snapshot after balance needs a position')
            }
            requirePosition(snapshot.afterPosition, 'snapshot after')
            if (snapshot.afterPosition !== window.to) {
                throw new Error('ledger snapshot after position is outside the window')
            }
        } else if (snapshot.afterPosition !== undefined) {
            throw new Error('ledger snapshot after position has no balance')
        }
        const id = keyOf(snapshot.account, snapshot.asset, snapshot.unit, snapshot.owner)
        const existing = merged.get(id)
        if (!existing) {
            merged.set(id, { ...snapshot })
            continue
        }
        // The same snapshot supplied twice is counted once. A second record for
        // the same account, asset, unit and owner may fill in the missing state,
        // but a conflicting balance or position is rejected.
        for (const field of ['before', 'after'] as const) {
            if (
                existing[field] !== undefined &&
                snapshot[field] !== undefined &&
                existing[field] !== snapshot[field]
            ) {
                throw new Error(`conflicting ledger snapshot ${field} balance`)
            }
            existing[field] ??= snapshot[field]
        }
        for (const field of ['beforePosition', 'afterPosition'] as const) {
            if (
                existing[field] !== undefined &&
                snapshot[field] !== undefined &&
                existing[field] !== snapshot[field]
            ) {
                throw new Error(`conflicting ledger snapshot ${field}`)
            }
            existing[field] ??= snapshot[field]
        }
    }
    return [...merged.values()]
}

function mergeEntries(window: LedgerWindow, entries: LedgerEntry[]): LedgerEntry[] {
    const merged = new Map<string, LedgerEntry>()
    for (const raw of entries) {
        const entry = {
            ...raw,
            id: requireText(raw.id, 'entry id'),
            account: requireText(raw.account, 'entry account'),
            asset: requireText(raw.asset, 'entry asset'),
            unit: requireText(raw.unit, 'entry unit'),
            owner: requireText(raw.owner, 'entry owner'),
            settles: raw.settles === undefined ? undefined : raw.settles.trim()
        }
        requirePosition(entry.position, 'entry')
        if (entry.position <= window.from || entry.position > window.to) {
            throw new Error(`ledger entry ${entry.id} is outside the window`)
        }
        const receipt = entry.receipt?.trim() ?? ''
        const existing = merged.get(entry.id)
        if (!existing) {
            merged.set(entry.id, {
                ...entry,
                evidence: [...new Set(entry.evidence)],
                receipt: receipt === '' ? undefined : receipt
            })
            continue
        }
        // Later evidence for a known id merges into the same entry, in either
        // order, so the amount is still counted once. Any conflicting identity
        // field is rejected instead of silently keeping the first record.
        if (
            existing.kind !== entry.kind ||
            existing.account !== entry.account ||
            existing.asset !== entry.asset ||
            existing.unit !== entry.unit ||
            existing.owner !== entry.owner ||
            existing.amount !== entry.amount ||
            existing.position !== entry.position ||
            existing.settles !== entry.settles ||
            (existing.receipt !== undefined && receipt !== '' && existing.receipt !== receipt)
        ) {
            throw new Error(`conflicting ledger entry ${entry.id}`)
        }
        existing.evidence = [...new Set([...existing.evidence, ...entry.evidence])]
        existing.receipt ??= receipt === '' ? undefined : receipt
    }
    return [...merged.values()]
}

export function reconcileLedger(
    window: LedgerWindow,
    snapshots: LedgerSnapshot[],
    entries: LedgerEntry[]
): Ledger {
    requirePosition(window.from, 'window from')
    requirePosition(window.to, 'window to')
    if (window.from >= window.to) {
        throw new Error('ledger window is inverted or empty')
    }
    const mergedSnapshots = mergeSnapshots(window, snapshots)
    const mergedEntries = mergeEntries(window, entries)
    const groups = new Map<string, LedgerGroup>()
    const groupFor = (asset: string, unit: string, owner: string) => {
        const id = keyOf(asset, unit, owner)
        let group = groups.get(id)
        if (!group) {
            group = emptyGroup(asset, unit, owner)
            groups.set(id, group)
        }
        return group
    }
    // Every observed asset, unit and owner gets a row, even when no entry
    // explains the balance change. Balances from several accounts belonging
    // to the same owner are summed into that owner's single row.
    const accountRows = new Map<string, LedgerAccountBreakdown>()
    const accountFor = (account: string, asset: string, unit: string, owner: string) => {
        const id = keyOf(account, asset, unit, owner)
        let row = accountRows.get(id)
        if (!row) {
            row = {
                account,
                confirmed: 0n,
                unconfirmed: 0n,
                outstanding: 0n,
                outstandingOwedToOwner: 0n,
                outstandingOwedByOwner: 0n,
                inTransit: 0n,
                complete: false
            }
            accountRows.set(id, row)
        }
        return row
    }
    for (const snapshot of mergedSnapshots) {
        groupFor(snapshot.asset, snapshot.unit, snapshot.owner)
        const row = accountFor(snapshot.account, snapshot.asset, snapshot.unit, snapshot.owner)
        row.before = snapshot.before
        row.after = snapshot.after
    }
    const afterSnapshots = new Set(
        mergedSnapshots
            .filter((snapshot) => snapshot.after !== undefined)
            .map((snapshot) => keyOf(snapshot.account, snapshot.asset, snapshot.unit, snapshot.owner))
    )
    const confirmedIds = new Set(
        mergedEntries
            .filter(
                (entry) =>
                    entry.receipt !== undefined &&
                    entry.receipt !== '' &&
                    entry.evidence.includes('receipt') &&
                    entry.evidence.includes('snapshot') &&
                    afterSnapshots.has(keyOf(entry.account, entry.asset, entry.unit, entry.owner))
            )
            .map((entry) => entry.id)
    )
    const openObligations = openObligationAmounts(mergedEntries, confirmedIds)
    const breakdowns = new Map<string, Map<string, LedgerReceiptBreakdown>>()
    for (const entry of mergedEntries) {
        const group = groupFor(entry.asset, entry.unit, entry.owner)
        if (entry.settles !== undefined) {
            requireText(entry.settles, `ledger entry ${entry.id} settles`)
            if (entry.kind === 'obligation')
                throw new Error(`ledger obligation ${entry.id} cannot settle another obligation`)
            if (entry.settles === entry.id) throw new Error(`ledger entry ${entry.id} cannot settle itself`)
        }
        const receipt = entry.receipt ?? ''
        let byReceipt = breakdowns.get(keyOf(entry.asset, entry.unit, entry.owner))
        if (!byReceipt) {
            byReceipt = new Map()
            breakdowns.set(keyOf(entry.asset, entry.unit, entry.owner), byReceipt)
        }
        let breakdown = byReceipt.get(receipt)
        if (!breakdown) {
            breakdown = emptyBreakdown(receipt)
            byReceipt.set(receipt, breakdown)
        }
        group[entry.kind] += entry.amount
        breakdown[entry.kind] += entry.amount
        const confirmed =
            receipt !== '' &&
            entry.evidence.includes('receipt') &&
            entry.evidence.includes('snapshot') &&
            afterSnapshots.has(keyOf(entry.account, entry.asset, entry.unit, entry.owner))
        const accountRow = accountFor(entry.account, entry.asset, entry.unit, entry.owner)
        if (confirmed) {
            group.confirmed += entry.amount
            breakdown.confirmed += entry.amount
            accountRow.confirmed += entry.amount
        } else if (entry.kind === 'obligation') {
            const open = openObligations.get(entry.id) ?? entry.amount
            group.outstanding += open
            group.inTransit += open
            breakdown.outstanding += open
            breakdown.inTransit += open
            accountRow.outstanding += open
            accountRow.inTransit += open
            if (open > 0n) {
                group.outstandingOwedToOwner += open
                breakdown.outstandingOwedToOwner += open
                accountRow.outstandingOwedToOwner += open
            }
            if (open < 0n) {
                group.outstandingOwedByOwner += open
                breakdown.outstandingOwedByOwner += open
                accountRow.outstandingOwedByOwner += open
            }
            if (open !== 0n)
                group.openObligations.push({
                    id: entry.id,
                    account: entry.account,
                    asset: entry.asset,
                    unit: entry.unit,
                    owner: entry.owner,
                    receipt: entry.receipt,
                    amount: open
                })
        } else {
            group.unconfirmed += entry.amount
            breakdown.unconfirmed += entry.amount
            accountRow.unconfirmed += entry.amount
        }
    }
    const sortedGroups = [...groups.values()].sort(
        (a, b) =>
            a.asset.localeCompare(b.asset) || a.unit.localeCompare(b.unit) || a.owner.localeCompare(b.owner)
    )
    const accountsByGroup = new Map<string, LedgerAccountBreakdown[]>()
    for (const [id, row] of accountRows) {
        const groupId = JSON.stringify(JSON.parse(id).slice(1))
        const grouped = accountsByGroup.get(groupId) ?? []
        grouped.push(row)
        accountsByGroup.set(groupId, grouped)
    }
    for (const grouped of accountsByGroup.values()) grouped.sort((a, b) => a.account.localeCompare(b.account))
    for (const group of sortedGroups) {
        group.accounts = accountsByGroup.get(keyOf(group.asset, group.unit, group.owner)) ?? []
        for (const row of group.accounts) {
            row.observedChange =
                row.before !== undefined && row.after !== undefined ? row.after - row.before : undefined
            row.difference = row.observedChange === undefined ? undefined : row.confirmed - row.observedChange
            row.complete = row.observedChange !== undefined
        }
        group.before = group.accounts.every((row) => row.before !== undefined)
            ? group.accounts.reduce((sum, row) => sum + (row.before as bigint), 0n)
            : undefined
        group.after = group.accounts.every((row) => row.after !== undefined)
            ? group.accounts.reduce((sum, row) => sum + (row.after as bigint), 0n)
            : undefined
        group.observedChange =
            group.before !== undefined && group.after !== undefined ? group.after - group.before : undefined
        group.difference =
            group.observedChange === undefined ? undefined : group.confirmed - group.observedChange
        group.complete = group.accounts.every((row) => row.complete)
        group.receipts = [
            ...(breakdowns.get(keyOf(group.asset, group.unit, group.owner))?.values() ?? [])
        ].sort((a, b) => a.receipt.localeCompare(b.receipt))
    }
    const totals = new Map<string, LedgerTotal>()
    for (const group of sortedGroups) {
        const id = keyOf(group.asset, group.unit)
        let total = totals.get(id)
        if (!total) {
            total = {
                asset: group.asset,
                unit: group.unit,
                before: 0n,
                after: 0n,
                observedChange: 0n,
                confirmed: 0n,
                unconfirmed: 0n,
                outstanding: 0n,
                outstandingOwedToOwner: 0n,
                outstandingOwedByOwner: 0n,
                inTransit: 0n,
                difference: 0n,
                complete: true
            }
            totals.set(id, total)
        }
        total.confirmed += group.confirmed
        total.unconfirmed += group.unconfirmed
        total.outstanding += group.outstanding
        total.outstandingOwedToOwner += group.outstandingOwedToOwner
        total.outstandingOwedByOwner += group.outstandingOwedByOwner
        total.inTransit += group.inTransit
    }
    const groupsByTotal = new Map<string, LedgerGroup[]>()
    for (const group of sortedGroups) {
        const id = keyOf(group.asset, group.unit)
        const grouped = groupsByTotal.get(id) ?? []
        grouped.push(group)
        groupsByTotal.set(id, grouped)
    }
    for (const total of totals.values()) {
        const totalGroups = groupsByTotal.get(keyOf(total.asset, total.unit)) ?? []
        total.before = totalGroups.every((group) => group.before !== undefined)
            ? totalGroups.reduce((sum, group) => sum + (group.before as bigint), 0n)
            : undefined
        total.after = totalGroups.every((group) => group.after !== undefined)
            ? totalGroups.reduce((sum, group) => sum + (group.after as bigint), 0n)
            : undefined
        total.observedChange =
            total.before !== undefined && total.after !== undefined ? total.after - total.before : undefined
        total.difference =
            total.observedChange === undefined ? undefined : total.confirmed - total.observedChange
        total.complete = totalGroups.every((group) => group.complete)
    }
    return {
        window: { ...window },
        groups: sortedGroups,
        grandTotals: [...totals.values()].sort(
            (a, b) => a.asset.localeCompare(b.asset) || a.unit.localeCompare(b.unit)
        )
    }
}

const comparedFields = [
    'before',
    'after',
    'observedChange',
    'instruction',
    'credit',
    'return',
    'fee',
    'obligation',
    'confirmed',
    'unconfirmed',
    'outstanding',
    'outstandingOwedToOwner',
    'outstandingOwedByOwner',
    'inTransit',
    'difference'
] as const

// Differences are the second ledger minus the first, per asset, unit and
// owner. A group is reported when any compared amount differs, so a change
// of owner is visible even when the overall totals do not move.
export function compareLedgers(before: Ledger, after: Ledger): LedgerComparison {
    const beforeGroups = new Map(
        before.groups.map((group) => [keyOf(group.asset, group.unit, group.owner), group])
    )
    const afterGroups = new Map(
        after.groups.map((group) => [keyOf(group.asset, group.unit, group.owner), group])
    )
    const ids = new Set([...beforeGroups.keys(), ...afterGroups.keys()])
    const differences: LedgerDifference[] = []
    for (const id of ids) {
        const left = beforeGroups.get(id)
        const right = afterGroups.get(id)
        const sample = right ?? left
        if (!sample) continue
        const difference = {
            asset: sample.asset,
            unit: sample.unit,
            owner: sample.owner
        } as LedgerDifference
        let changed = false
        for (const field of comparedFields) {
            const leftValue = left?.[field]
            const rightValue = right?.[field]
            ;(difference as unknown as Record<string, bigint | undefined>)[field] =
                ['before', 'after', 'observedChange', 'difference'].includes(field) &&
                (leftValue === undefined || rightValue === undefined)
                    ? undefined
                    : (rightValue ?? 0n) - (leftValue ?? 0n)
            if (leftValue !== rightValue) changed = true
        }
        difference.complete = right?.complete ?? false
        if ((left?.complete ?? false) !== difference.complete) changed = true
        difference.accountDifferences = accountDifferences(left, right)
        if (difference.accountDifferences.length > 0) changed = true
        difference.receiptDifferences = receiptDifferences(left, right)
        if (difference.receiptDifferences.length > 0) changed = true
        difference.openObligations = right?.openObligations ?? []
        if (openObligationKey(left) !== openObligationKey(right)) changed = true
        if (changed) differences.push(difference)
    }
    differences.sort(
        (a, b) =>
            a.asset.localeCompare(b.asset) || a.unit.localeCompare(b.unit) || a.owner.localeCompare(b.owner)
    )
    return {
        differences,
        grandTotalsBefore: before.grandTotals,
        grandTotalsAfter: after.grandTotals
    }
}

function openObligationAmounts(
    entries: LedgerEntry[],
    confirmedIds: ReadonlySet<string>
): Map<string, bigint> {
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    const open = new Map<string, bigint>()
    for (const entry of entries)
        if (entry.kind === 'obligation' && !confirmedIds.has(entry.id)) open.set(entry.id, entry.amount)
    for (const entry of entries) {
        if (entry.settles === undefined || !confirmedIds.has(entry.id)) continue
        const target = byId.get(entry.settles)
        if (!target || target.kind !== 'obligation')
            throw new Error(`ledger entry ${entry.id} settles unknown obligation ${entry.settles}`)
        if (entry.position < target.position)
            throw new Error(
                'ledger entry ' + entry.id + ' settles obligation ' + target.id + ' before it exists'
            )
        if (target.amount === 0n)
            throw new Error('ledger entry ' + entry.id + ' over-settles obligation ' + target.id)
        if (confirmedIds.has(target.id))
            throw new Error(`ledger entry ${entry.id} settles confirmed obligation ${target.id}`)
        if (entry.kind !== 'return' && target.owner !== entry.owner)
            throw new Error(`ledger entry ${entry.id} settles obligation ${target.id} for another owner`)
        if (target.asset !== entry.asset || target.unit !== entry.unit)
            throw new Error(
                `ledger entry ${entry.id} settlement asset or unit does not match obligation ${target.id}`
            )
        if ((target.amount > 0n && entry.amount <= 0n) || (target.amount < 0n && entry.amount >= 0n))
            throw new Error(
                `ledger entry ${entry.id} settlement direction does not match obligation ${target.id}`
            )
        const remaining = (open.get(target.id) as bigint) - entry.amount
        if ((target.amount > 0n && remaining < 0n) || (target.amount < 0n && remaining > 0n))
            throw new Error(`ledger entry ${entry.id} over-settles obligation ${target.id}`)
        open.set(target.id, remaining)
    }
    return open
}

function delta(left: bigint | undefined, right: bigint | undefined): bigint | undefined {
    return left === undefined || right === undefined ? undefined : right - left
}
function accountDifferences(
    left: LedgerGroup | undefined,
    right: LedgerGroup | undefined
): LedgerAccountDifference[] {
    const accounts = [
        ...new Set([...(left?.accounts ?? []), ...(right?.accounts ?? [])].map((row) => row.account))
    ].sort()
    const rows: LedgerAccountDifference[] = []
    for (const account of accounts) {
        const a = left?.accounts.find((row) => row.account === account)
        const b = right?.accounts.find((row) => row.account === account)
        const row = {
            account,
            before: delta(a?.before, b?.before),
            after: delta(a?.after, b?.after),
            observedChange: delta(a?.observedChange, b?.observedChange),
            confirmed: (b?.confirmed ?? 0n) - (a?.confirmed ?? 0n),
            unconfirmed: (b?.unconfirmed ?? 0n) - (a?.unconfirmed ?? 0n),
            outstanding: (b?.outstanding ?? 0n) - (a?.outstanding ?? 0n),
            outstandingOwedToOwner: (b?.outstandingOwedToOwner ?? 0n) - (a?.outstandingOwedToOwner ?? 0n),
            outstandingOwedByOwner: (b?.outstandingOwedByOwner ?? 0n) - (a?.outstandingOwedByOwner ?? 0n),
            inTransit: (b?.inTransit ?? 0n) - (a?.inTransit ?? 0n),
            difference: delta(a?.difference, b?.difference),
            complete: b?.complete ?? false
        }
        if (
            a?.before !== b?.before ||
            a?.after !== b?.after ||
            a?.observedChange !== b?.observedChange ||
            row.confirmed !== 0n ||
            row.unconfirmed !== 0n ||
            row.outstanding !== 0n ||
            row.outstandingOwedToOwner !== 0n ||
            row.outstandingOwedByOwner !== 0n ||
            row.inTransit !== 0n ||
            a?.difference !== b?.difference ||
            (a?.complete ?? false) !== row.complete
        )
            rows.push(row)
    }
    return rows
}
const receiptFields = [
    'instruction',
    'credit',
    'return',
    'fee',
    'obligation',
    'confirmed',
    'unconfirmed',
    'outstanding',
    'outstandingOwedToOwner',
    'outstandingOwedByOwner',
    'inTransit'
] as const
function receiptDifferences(
    left: LedgerGroup | undefined,
    right: LedgerGroup | undefined
): LedgerReceiptBreakdown[] {
    const receipts = [
        ...new Set([...(left?.receipts ?? []), ...(right?.receipts ?? [])].map((row) => row.receipt))
    ].sort()
    const rows: LedgerReceiptBreakdown[] = []
    for (const receipt of receipts) {
        const a = left?.receipts.find((row) => row.receipt === receipt)
        const b = right?.receipts.find((row) => row.receipt === receipt)
        const row = emptyBreakdown(receipt)
        let changed = false
        for (const field of receiptFields) {
            row[field] = (b?.[field] ?? 0n) - (a?.[field] ?? 0n)
            if (row[field] !== 0n) changed = true
        }
        if (changed) rows.push(row)
    }
    return rows
}
function openObligationKey(group: LedgerGroup | undefined): string {
    return (group?.openObligations ?? [])
        .map((row) => JSON.stringify([row.id, row.account, row.receipt ?? '', row.amount.toString()]))
        .sort()
        .join('|')
}

export interface LedgerLinkedEntry {
    id: string
    account: string
    asset: string
    unit: string
    owner: string
    kind: LedgerEntryKind
    amount: bigint
    settles?: string
}
export interface LedgerLinkedTransaction {
    id: string
    parentId?: string
    position: number
    callOnly?: boolean
    entries: LedgerLinkedEntry[]
}

export function entriesFromLinkedTransactions(
    transactions: LedgerLinkedTransaction[],
    snapshots: LedgerSnapshot[]
): LedgerEntry[] {
    const byId = new Map<string, LedgerLinkedTransaction>()
    const seen = new Map<string, string>()
    const unique: LedgerLinkedTransaction[] = []
    for (const raw of transactions) {
        const transaction: LedgerLinkedTransaction = {
            ...raw,
            id: requireText(raw.id, 'ledger transaction id'),
            parentId:
                raw.parentId === undefined
                    ? undefined
                    : requireText(raw.parentId, 'ledger transaction parent id'),
            entries: raw.entries.map((entry) => ({
                ...entry,
                id: requireText(entry.id, 'entry id'),
                account: requireText(entry.account, 'entry account'),
                asset: requireText(entry.asset, 'entry asset'),
                unit: requireText(entry.unit, 'entry unit'),
                owner: requireText(entry.owner, 'entry owner'),
                settles: entry.settles === undefined ? undefined : requireText(entry.settles, 'entry settles')
            }))
        }
        requirePosition(transaction.position, 'ledger transaction ' + transaction.id + ' position')
        const fingerprint = JSON.stringify([
            transaction.id,
            transaction.parentId ?? null,
            transaction.position,
            transaction.callOnly ?? false,
            transaction.entries
                .map((entry) =>
                    JSON.stringify([
                        entry.id,
                        entry.account,
                        entry.asset,
                        entry.unit,
                        entry.owner,
                        entry.kind,
                        entry.amount.toString(),
                        entry.settles ?? null
                    ])
                )
                .sort()
        ])
        if (seen.has(transaction.id)) {
            if (seen.get(transaction.id) !== fingerprint)
                throw new Error(`conflicting ledger transaction ${transaction.id}`)
            continue
        }
        seen.set(transaction.id, fingerprint)
        byId.set(transaction.id, transaction)
        unique.push(transaction)
    }

    for (const transaction of unique) {
        const visited = new Set<string>()
        let current: LedgerLinkedTransaction | undefined = transaction
        while (current?.parentId !== undefined) {
            if (visited.has(current.id)) throw new Error(`ledger transaction cycle at ${current.id}`)
            visited.add(current.id)
            const parent = byId.get(current.parentId)
            if (!parent)
                throw new Error(`ledger transaction ${current.id} has unknown parent ${current.parentId}`)
            if (parent.position >= current.position)
                throw new Error(`ledger transaction ${current.id} parent is not earlier`)
            current = parent
        }
    }
    const afterSnapshots = new Set(
        snapshots
            .filter((snapshot) => snapshot.after !== undefined)
            .map((snapshot) =>
                keyOf(
                    snapshot.account.trim(),
                    snapshot.asset.trim(),
                    snapshot.unit.trim(),
                    snapshot.owner.trim()
                )
            )
    )
    return unique.flatMap((transaction) =>
        transaction.entries.map((entry) => ({
            ...entry,
            position: transaction.position,
            receipt: transaction.callOnly || entry.kind === 'obligation' ? undefined : transaction.id,
            evidence:
                transaction.callOnly || entry.kind === 'obligation'
                    ? (['call'] as LedgerEvidence[])
                    : afterSnapshots.has(keyOf(entry.account, entry.asset, entry.unit, entry.owner))
                      ? (['receipt', 'snapshot'] as LedgerEvidence[])
                      : (['receipt'] as LedgerEvidence[])
        }))
    )
}
