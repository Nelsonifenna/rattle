// Reconciliation of prepared ledger rows.
//
// Scope: the caller supplies balance snapshots and either prepared entries
// or linked transactions. entriesFromLinkedTransactions builds entries from
// those transactions, checks that each parent exists and is earlier, and
// requires a settlement to sit in the transaction that opened its
// obligation or a descendant of it. settlementFromDelivery derives a
// settlement row from an actual delivery link (rattle#35), so its amount,
// credited account and message references come from the linked message
// rather than a prepared row. A settlement carrying delivery references
// must name the same transfer as its obligation, credit the intended
// recipient or return to the original sender, and one delivered message
// can settle at most once. No transaction parsing happens here.
// Prepared rows are caller-verified facts: the caller must establish
// execution, asset/unit and the input cell (sender, recipient and
// message hash) for each row, or supply them on the linked
// transaction so they are checked here. A delivered settlement is
// native TON in nanotons only; other assets need independent evidence.
// An obligation may name a beneficiary distinct from the recipient of
// its opening message (an intermediary). Then sender/recipient/
// messageHash are the opening cell, beneficiary is the intended final
// recipient, and every settlement must carry the same openingSender/
// openingRecipient/openingMessageHash binding, so the opaque transfer
// id is never the only link. On the linked path that binding is
// checked against the saved opening input cell; on the prepared path
// the caller must establish it, as with the other prepared facts.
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

import type { linkDeliveries } from './delivery-links.js'

export type DeliveryLink = ReturnType<typeof linkDeliveries>[number]

export type LedgerEvidence = 'call' | 'notification' | 'receipt' | 'snapshot' | 'delivery' | 'execution'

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
    // Reference to the original transfer that created an obligation. A
    // settlement carrying delivery references must name the same transfer
    // as the obligation it settles, so an unrelated movement of the same
    // owner, asset and amount cannot discharge it.
    transfer?: string
    sender?: string
    recipient?: string
    messageHash?: string
    beneficiary?: string
    openingSender?: string
    openingRecipient?: string
    openingMessageHash?: string
    senderTransaction?: string
    outputIndex?: number
    recipientTransaction?: string
    position: number
}

export interface LedgerReceiptBreakdown {
    account: string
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
    entries: LedgerEntry[]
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
    entryDifferences: LedgerEntryDifference[]
    differences: LedgerDifference[]
    grandTotalsBefore: LedgerTotal[]
    grandTotalsAfter: LedgerTotal[]
}

export interface LedgerEntryDifference {
    id: string
    position: number
    fields: (keyof LedgerEntry)[]
    expected?: LedgerEntry
    actual?: LedgerEntry
}

const keyOf = (...parts: string[]) => JSON.stringify(parts)

const optionalText = (value: string | undefined): string | undefined => {
    const text = value?.trim()
    return text ? text : undefined
}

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

function emptyBreakdown(account: string, receipt: string): LedgerReceiptBreakdown {
    return {
        account,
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
            settles: optionalText(raw.settles),
            transfer: optionalText(raw.transfer),
            sender: optionalText(raw.sender),
            recipient: optionalText(raw.recipient),
            messageHash: optionalText(raw.messageHash),
            beneficiary: optionalText(raw.beneficiary),
            openingSender: optionalText(raw.openingSender),
            openingRecipient: optionalText(raw.openingRecipient),
            openingMessageHash: optionalText(raw.openingMessageHash),
            senderTransaction: optionalText(raw.senderTransaction),
            recipientTransaction: optionalText(raw.recipientTransaction),
            receipt: optionalText(raw.receipt)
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
            (existing.transfer !== undefined &&
                entry.transfer !== undefined &&
                existing.transfer !== entry.transfer) ||
            (existing.sender !== undefined &&
                entry.sender !== undefined &&
                existing.sender !== entry.sender) ||
            (existing.recipient !== undefined &&
                entry.recipient !== undefined &&
                existing.recipient !== entry.recipient) ||
            (existing.messageHash !== undefined &&
                entry.messageHash !== undefined &&
                existing.messageHash !== entry.messageHash) ||
            (existing.senderTransaction !== undefined &&
                entry.senderTransaction !== undefined &&
                existing.senderTransaction !== entry.senderTransaction) ||
            (existing.outputIndex !== undefined &&
                entry.outputIndex !== undefined &&
                existing.outputIndex !== entry.outputIndex) ||
            (existing.recipientTransaction !== undefined &&
                entry.recipientTransaction !== undefined &&
                existing.recipientTransaction !== entry.recipientTransaction) ||
            (existing.receipt !== undefined && receipt !== '' && existing.receipt !== receipt)
        ) {
            throw new Error(`conflicting ledger entry ${entry.id}`)
        }
        existing.evidence = [...new Set([...existing.evidence, ...entry.evidence])]
        existing.receipt ??= receipt === '' ? undefined : receipt
        existing.transfer ??= entry.transfer
        existing.sender ??= entry.sender
        existing.recipient ??= entry.recipient
        existing.messageHash ??= entry.messageHash
        if (
            existing.openingMessageHash !== undefined &&
            entry.openingMessageHash !== undefined &&
            existing.openingMessageHash !== entry.openingMessageHash
        )
            throw new Error(`conflicting ledger entry ${entry.id}`)
        existing.openingMessageHash ??= entry.openingMessageHash
        if (
            existing.openingRecipient !== undefined &&
            entry.openingRecipient !== undefined &&
            existing.openingRecipient !== entry.openingRecipient
        )
            throw new Error(`conflicting ledger entry ${entry.id}`)
        existing.openingRecipient ??= entry.openingRecipient
        if (
            existing.openingSender !== undefined &&
            entry.openingSender !== undefined &&
            existing.openingSender !== entry.openingSender
        )
            throw new Error(`conflicting ledger entry ${entry.id}`)
        existing.openingSender ??= entry.openingSender
        if (
            existing.beneficiary !== undefined &&
            entry.beneficiary !== undefined &&
            existing.beneficiary !== entry.beneficiary
        )
            throw new Error(`conflicting ledger entry ${entry.id}`)
        existing.beneficiary ??= entry.beneficiary
        existing.senderTransaction ??= entry.senderTransaction
        existing.outputIndex ??= entry.outputIndex
        existing.recipientTransaction ??= entry.recipientTransaction
    }
    for (const entry of merged.values()) {
        const opening = [entry.openingSender, entry.openingRecipient, entry.openingMessageHash]
        if (
            (entry.beneficiary !== undefined || opening.some((v) => v !== undefined)) &&
            (!entry.sender || !entry.recipient || !entry.messageHash || opening.some((v) => v === undefined))
        )
            throw new Error(`ledger entry ${entry.id} has an incomplete opening binding`)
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
                    entry.evidence?.includes('receipt') &&
                    entry.evidence?.includes('snapshot') &&
                    afterSnapshots.has(keyOf(entry.account, entry.asset, entry.unit, entry.owner))
            )
            .map((entry) => entry.id)
    )
    const openObligations = openObligationAmounts(mergedEntries, confirmedIds)
    const breakdowns = new Map<string, Map<string, LedgerReceiptBreakdown>>()
    const debitOutputs = new Map<string, string>()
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
        let breakdown = byReceipt.get(`${entry.account}\0${receipt}`)
        if (!breakdown) {
            breakdown = emptyBreakdown(entry.account, receipt)
            byReceipt.set(`${entry.account}\0${receipt}`, breakdown)
        }
        group[entry.kind] += entry.amount
        breakdown[entry.kind] += entry.amount
        const confirmed =
            receipt !== '' &&
            entry.evidence?.includes('receipt') &&
            entry.evidence?.includes('snapshot') &&
            afterSnapshots.has(keyOf(entry.account, entry.asset, entry.unit, entry.owner))
        if (
            confirmed &&
            entry.amount < 0n &&
            entry.senderTransaction !== undefined &&
            entry.outputIndex !== undefined
        ) {
            const key = `${entry.senderTransaction}:${entry.outputIndex}`
            const other = debitOutputs.get(key)
            if (other !== undefined && other !== entry.id)
                throw new Error(`ledger entries ${other} and ${entry.id} claim the same sender output`)
            debitOutputs.set(key, entry.id)
        }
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
        entries: mergedEntries
            .map((entry) => ({ ...entry, evidence: [...entry.evidence].sort() }))
            .sort(entryOrder),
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

type EntryKey = Pick<LedgerEntry, 'position' | 'id'>

function entryOrder(a: EntryKey, b: EntryKey): number {
    return a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

const comparedEntryFields = [
    'kind',
    'account',
    'asset',
    'unit',
    'owner',
    'amount',
    'evidence',
    'receipt',
    'settles',
    'transfer',
    'sender',
    'recipient',
    'beneficiary',
    'openingSender',
    'openingRecipient',
    'openingMessageHash',
    'messageHash',
    'senderTransaction',
    'outputIndex',
    'recipientTransaction',
    'position'
] as const satisfies readonly (keyof LedgerEntry)[]

function compareEntries(left: LedgerEntry[], right: LedgerEntry[]) {
    const before = new Map(left.map((entry) => [entry.id, entry]))
    const after = new Map(right.map((entry) => [entry.id, entry]))
    const changes: LedgerEntryDifference[] = []
    const groups = new Set<string>()
    for (const id of new Set([...before.keys(), ...after.keys()])) {
        const expected = before.get(id)
        const actual = after.get(id)
        const fields: (keyof LedgerEntry)[] =
            expected && actual
                ? comparedEntryFields.filter((field) =>
                      field === 'evidence'
                          ? expected.evidence.length !== actual.evidence.length ||
                            expected.evidence.some((item, index) => item !== actual.evidence[index])
                          : expected[field] !== actual[field]
                  )
                : ['id']
        if (fields.length === 0) continue
        const position = Math.min(expected?.position ?? Infinity, actual?.position ?? Infinity)
        changes.push({ id, position, fields, expected, actual })
        for (const entry of [expected, actual]) {
            if (entry) groups.add(keyOf(entry.asset, entry.unit, entry.owner))
        }
    }
    changes.sort(entryOrder)
    return { changes, groups }
}

// Amounts are the second ledger minus the first, per asset, unit and owner.
export function compareLedgers(before: Ledger, after: Ledger): LedgerComparison {
    const beforeGroups = new Map(
        before.groups.map((group) => [keyOf(group.asset, group.unit, group.owner), group])
    )
    const afterGroups = new Map(
        after.groups.map((group) => [keyOf(group.asset, group.unit, group.owner), group])
    )
    const ids = new Set([...beforeGroups.keys(), ...afterGroups.keys()])
    const entries = compareEntries(before.entries, after.entries)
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
        let changed = entries.groups.has(id)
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
        entryDifferences: entries.changes,
        differences,
        grandTotalsBefore: before.grandTotals,
        grandTotalsAfter: after.grandTotals
    }
}

function openObligationAmounts(
    entries: LedgerEntry[],
    confirmedIds: ReadonlySet<string>
): Map<string, bigint> {
    // One delivered message can settle at most once: two distinct entries
    // naming the same message, sender output or recipient transaction are
    // the same delivery claimed twice (for example a credit to C reused
    // as the return to A), never two movements.
    const deliveries = new Map<string, string>()
    for (const entry of entries) {
        // A confirmed obligation already counts its delivery, so a credit
        // or return naming the same delivery would count it twice. An
        // open obligation does not count yet, and its settlement is the
        // one confirmed row for that delivery.
        const countsDelivery =
            entry.kind === 'credit' ||
            entry.kind === 'return' ||
            (entry.kind === 'obligation' && confirmedIds.has(entry.id))
        if (!countsDelivery) continue
        const outputIdentity =
            entry.senderTransaction !== undefined && entry.outputIndex !== undefined
                ? `${entry.kind !== 'return' && entry.amount < 0n ? 'debit-output' : 'output'}:${entry.senderTransaction}:${entry.outputIndex}`
                : undefined
        const identities =
            entry.kind !== 'return' && entry.amount < 0n
                ? [outputIdentity]
                : [entry.messageHash ? `hash:${entry.messageHash}` : undefined, outputIdentity]
        for (const identity of identities) {
            if (identity === undefined) continue
            const other = deliveries.get(identity)
            if (other !== undefined && other !== entry.id)
                throw new Error(`ledger entries ${other} and ${entry.id} claim the same delivered message`)
            deliveries.set(identity, entry.id)
        }
    }
    const byId = new Map(entries.map((entry) => [entry.id, entry]))
    const open = new Map<string, bigint>()
    for (const entry of entries)
        if (entry.kind === 'obligation' && !confirmedIds.has(entry.id)) open.set(entry.id, entry.amount)
    for (const entry of entries) {
        if (entry.settles === undefined) continue
        const target = byId.get(entry.settles)
        if (!target || target.kind !== 'obligation')
            throw new Error(`ledger entry ${entry.id} settles unknown obligation ${entry.settles}`)
        if (entry.kind !== 'credit' && entry.kind !== 'return')
            throw new Error(
                `ledger entry ${entry.id} of kind ${entry.kind} cannot settle obligation ${target.id}`
            )
        if (
            (target.openingSender !== undefined &&
                target.sender !== undefined &&
                target.openingSender !== target.sender) ||
            (target.openingRecipient !== undefined &&
                target.recipient !== undefined &&
                target.openingRecipient !== target.recipient) ||
            (target.openingMessageHash !== undefined &&
                target.messageHash !== undefined &&
                target.openingMessageHash !== target.messageHash)
        )
            throw new Error(`ledger obligation ${target.id} has an inconsistent opening binding`)
        const intendedRecipient = target.beneficiary ?? target.recipient ?? target.account
        const openingSender = target.openingSender ?? target.sender
        const openingRecipient = target.openingRecipient ?? target.recipient
        const openingMessageHash = target.openingMessageHash ?? target.messageHash
        const bindingRequired =
            target.beneficiary !== undefined ||
            target.openingSender !== undefined ||
            target.openingRecipient !== undefined ||
            target.openingMessageHash !== undefined
        if (
            (bindingRequired &&
                (entry.openingSender !== openingSender ||
                    entry.openingRecipient !== openingRecipient ||
                    entry.openingMessageHash !== openingMessageHash)) ||
            (entry.openingSender !== undefined &&
                openingSender !== undefined &&
                entry.openingSender !== openingSender) ||
            (entry.openingRecipient !== undefined &&
                openingRecipient !== undefined &&
                entry.openingRecipient !== openingRecipient) ||
            (entry.openingMessageHash !== undefined &&
                openingMessageHash !== undefined &&
                entry.openingMessageHash !== openingMessageHash)
        )
            throw new Error(
                `ledger entry ${entry.id} does not carry the opening binding of obligation ${target.id}`
            )
        // The credited account must be the intended recipient (credit) or
        // the original sender (return) in every path; supplying a sender
        // must never weaken the account check.
        if (
            entry.kind === 'credit' &&
            (entry.account !== intendedRecipient ||
                (target.beneficiary !== undefined &&
                    target.beneficiary !== openingRecipient &&
                    entry.sender !== openingRecipient) ||
                (entry.recipient !== undefined && entry.recipient !== entry.account))
        )
            throw new Error(
                `ledger entry ${entry.id} is not a credit to the intended recipient of obligation ${target.id}`
            )
        if (
            entry.kind === 'return' &&
            (target.sender === undefined ||
                entry.account !== target.sender ||
                (entry.recipient !== undefined && entry.recipient !== target.sender) ||
                entry.sender === target.sender ||
                entry.sender !== intendedRecipient)
        )
            throw new Error(
                `ledger entry ${entry.id} is not a return to the original sender of obligation ${target.id}`
            )
        const hasDelivery =
            entry.messageHash !== undefined ||
            entry.senderTransaction !== undefined ||
            entry.outputIndex !== undefined ||
            entry.recipientTransaction !== undefined
        if (
            hasDelivery &&
            (entry.messageHash === undefined ||
                entry.messageHash === '' ||
                entry.senderTransaction === undefined ||
                entry.senderTransaction === '' ||
                entry.outputIndex === undefined ||
                !Number.isInteger(entry.outputIndex) ||
                entry.outputIndex < 0 ||
                entry.recipientTransaction === undefined ||
                entry.recipientTransaction === '' ||
                entry.sender === undefined ||
                entry.recipient === undefined ||
                entry.recipient !== entry.account ||
                entry.transfer === undefined ||
                entry.transfer === '')
        )
            throw new Error(
                `ledger entry ${entry.id} has incomplete message-chain evidence for obligation ${target.id}`
            )
        if (
            (target.transfer !== undefined || entry.transfer !== undefined) &&
            target.transfer !== entry.transfer
        )
            throw new Error(
                `ledger entry ${entry.id} does not belong to the transfer that created obligation ${target.id}`
            )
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
        // A direct transfer names its sender and message on the
        // obligation itself, whether the row was prepared or derived
        // from a delivery. A credit naming a different sender or
        // message is a different movement, however well receipted.
        // Multi hop obligations name a beneficiary and carry the
        // opening binding instead, because an intermediate sender
        // legitimately settles those.
        const forwarded =
            entry.openingSender === target.sender &&
            entry.openingMessageHash !== undefined &&
            entry.messageHash !== undefined &&
            entry.messageHash !== entry.openingMessageHash &&
            entry.senderTransaction !== undefined &&
            entry.recipientTransaction !== undefined
        const receiptBound =
            entry.sender !== target.sender &&
            entry.receipt?.trim() !== '' &&
            entries.some(
                (other) =>
                    other.id !== entry.id &&
                    ((entry.transfer !== undefined && other.transfer === entry.transfer) ||
                        other.settles === target.id) &&
                    other.sender === (entry.recipient ?? target.recipient) &&
                    other.recipient === target.sender
            )
        const directMismatch =
            entry.kind === 'credit' &&
            target.beneficiary === undefined &&
            target.openingSender === undefined &&
            target.openingRecipient === undefined &&
            target.openingMessageHash === undefined &&
            (entry.recipient ?? target.recipient) === target.recipient &&
            !forwarded &&
            !receiptBound &&
            ((target.sender !== undefined && entry.sender !== target.sender) ||
                (target.messageHash !== undefined && entry.messageHash !== target.messageHash) ||
                (target.senderTransaction !== undefined &&
                    entry.senderTransaction !== target.senderTransaction) ||
                (target.outputIndex !== undefined && entry.outputIndex !== target.outputIndex) ||
                (target.recipientTransaction !== undefined &&
                    entry.recipientTransaction !== target.recipientTransaction) ||
                (target.recipientTransaction !== undefined &&
                    entry.receipt !== undefined &&
                    entry.receipt !== target.recipientTransaction))
        if (directMismatch)
            throw new Error(
                `ledger entry ${entry.id} has incomplete message-chain evidence and does not match the sender or message of obligation ${target.id}`
            )
        if (!confirmedIds.has(entry.id)) continue
        const remaining = (open.get(target.id) as bigint) - entry.amount
        if ((target.amount > 0n && remaining < 0n) || (target.amount < 0n && remaining > 0n))
            throw new Error(`ledger entry ${entry.id} over-settles obligation ${target.id}`)
        open.set(target.id, remaining)
    }
    const settlementsByObligation = new Map<string, LedgerEntry[]>()
    for (const entry of entries) {
        if (entry.settles === undefined) continue
        const group = settlementsByObligation.get(entry.settles) ?? []
        group.push(entry)
        settlementsByObligation.set(entry.settles, group)
    }
    for (const target of entries.filter((e) => e.kind === 'obligation')) {
        const credits = (settlementsByObligation.get(target.id) ?? []).filter(
            (e) => e.kind === 'credit' && e.recipientTransaction
        )
        for (const e of (settlementsByObligation.get(target.id) ?? []).filter(
            (x) => x.kind === 'return' && x.senderTransaction
        ))
            if (credits.length && !credits.some((c) => c.recipientTransaction === e.senderTransaction))
                throw new Error(
                    `ledger entry ${e.id} return was not sent by the transaction that received its credit`
                )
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
        ...new Set(
            [...(left?.receipts ?? []), ...(right?.receipts ?? [])].map((row) =>
                JSON.stringify([row.account, row.receipt])
            )
        )
    ].sort()
    const rows: LedgerReceiptBreakdown[] = []
    for (const key of receipts) {
        const [account, receipt] = JSON.parse(key) as [string, string]
        const a = left?.receipts.find((row) => row.account === account && row.receipt === receipt)
        const b = right?.receipts.find((row) => row.account === account && row.receipt === receipt)
        const row = emptyBreakdown(account, receipt)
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
    transfer?: string
    sender?: string
    recipient?: string
    messageHash?: string
    beneficiary?: string
    openingSender?: string
    openingRecipient?: string
    openingMessageHash?: string
    senderTransaction?: string
    outputIndex?: number
    recipientTransaction?: string
    receipt?: string
    evidence?: LedgerEvidence[]
}
export interface LedgerLinkedTransaction {
    id: string
    parentId?: string
    position: number
    callOnly?: boolean
    aborted?: boolean
    input?: {
        sender?: string
        recipient?: string
        messageHash?: string
        amount?: bigint
        outputIndex?: number
    }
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
            input:
                raw.input === undefined
                    ? undefined
                    : {
                          sender: optionalText(raw.input.sender),
                          recipient: optionalText(raw.input.recipient),
                          messageHash: optionalText(raw.input.messageHash),
                          amount: raw.input.amount,
                          outputIndex: raw.input.outputIndex
                      },
            entries: raw.entries.map((entry) => ({
                ...entry,
                id: requireText(entry.id, 'entry id'),
                account: requireText(entry.account, 'entry account'),
                asset: requireText(entry.asset, 'entry asset'),
                unit: requireText(entry.unit, 'entry unit'),
                owner: requireText(entry.owner, 'entry owner'),
                settles: optionalText(entry.settles),
                transfer: optionalText(entry.transfer),
                sender: optionalText(entry.sender),
                recipient: optionalText(entry.recipient),
                messageHash: optionalText(entry.messageHash),
                beneficiary: optionalText(entry.beneficiary),
                openingSender: optionalText(entry.openingSender),
                openingRecipient: optionalText(entry.openingRecipient),
                openingMessageHash: optionalText(entry.openingMessageHash),
                senderTransaction: optionalText(entry.senderTransaction),
                recipientTransaction: optionalText(entry.recipientTransaction),
                receipt: optionalText(entry.receipt)
            }))
        }
        requirePosition(transaction.position, 'ledger transaction ' + transaction.id + ' position')
        for (const entry of transaction.entries) {
            if (transaction.input !== undefined && entry.kind !== 'fee') {
                const input = transaction.input
                // An outgoing debit or the obligation it creates is sent
                // by this transaction, so its sender is the input
                // recipient and its recipient and message are the next
                // hop, never the input cell. Any other sender is still
                // checked against the input cell in full.
                const outgoing =
                    (entry.kind === 'instruction' || entry.kind === 'obligation') &&
                    input.recipient !== undefined &&
                    entry.sender === input.recipient &&
                    (entry.recipient ?? entry.account) !== input.recipient &&
                    (entry.kind === 'instruction'
                        ? entry.account === input.recipient
                        : entry.account === input.recipient ||
                          entry.account === (entry.recipient ?? entry.account))
                if (
                    !outgoing &&
                    ((input.sender !== undefined && entry.sender !== input.sender) ||
                        (input.recipient !== undefined &&
                            (entry.recipient ?? entry.account) !== input.recipient) ||
                        (input.messageHash !== undefined && entry.messageHash !== input.messageHash) ||
                        (entry.kind === 'obligation' &&
                            ((input.sender !== undefined &&
                                entry.openingSender !== undefined &&
                                entry.openingSender !== input.sender) ||
                                (input.recipient !== undefined &&
                                    entry.openingRecipient !== undefined &&
                                    entry.openingRecipient !== input.recipient) ||
                                (input.messageHash !== undefined &&
                                    entry.openingMessageHash !== undefined &&
                                    entry.openingMessageHash !== input.messageHash))))
                )
                    throw new Error(
                        `ledger entry ${entry.id} does not match the input cell of transaction ${transaction.id}`
                    )
            }
        }
        const fingerprint = JSON.stringify([
            transaction.id,
            transaction.parentId ?? null,
            transaction.position,
            transaction.callOnly === true,
            transaction.aborted === true,
            transaction.input?.sender,
            transaction.input?.recipient,
            transaction.input?.amount?.toString(),
            transaction.input?.outputIndex,
            transaction.input?.messageHash,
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
                        entry.settles ?? null,
                        entry.transfer ?? null,
                        entry.sender ?? null,
                        entry.recipient ?? null,
                        entry.messageHash ?? null,
                        entry.beneficiary ?? null,
                        entry.openingSender ?? null,
                        entry.openingRecipient ?? null,
                        entry.openingMessageHash ?? null,
                        entry.senderTransaction ?? null,
                        entry.outputIndex ?? null,
                        entry.recipientTransaction ?? null,
                        entry.receipt ?? null,
                        [...(entry.evidence ?? [])].sort().join()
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
    const entryTransaction = new Map<string, LedgerLinkedTransaction>()
    for (const transaction of unique)
        for (const entry of transaction.entries) entryTransaction.set(entry.id.trim(), transaction)
    for (const transaction of unique) {
        for (const entry of transaction.entries) {
            if (entry.settles !== undefined) {
                const target = entryTransaction.get(entry.settles.trim())
                let connected = false
                let current: LedgerLinkedTransaction | undefined = transaction
                while (current !== undefined) {
                    if (target !== undefined && current.id === target.id) connected = true
                    current = current.parentId === undefined ? undefined : byId.get(current.parentId.trim())
                }
                if (!connected)
                    throw new Error(`ledger entry ${entry.id} is not linked to obligation ${entry.settles}`)
            }
            const account = transaction.input?.recipient
            const outgoing =
                entry.sender === account &&
                entry.messageHash !== transaction.input?.messageHash &&
                (entry.kind === 'obligation' || entry.amount < 0n)
            const child =
                entry.recipientTransaction !== undefined
                    ? byId.get(entry.recipientTransaction.trim())
                    : unique.find(
                          (candidate) =>
                              candidate.parentId?.trim() === transaction.id &&
                              candidate.input?.messageHash === entry.messageHash
                      )
            const namedDebit =
                outgoing &&
                entry.amount < 0n &&
                (entry.recipientTransaction !== undefined ||
                    unique.some((candidate) => candidate.parentId?.trim() === transaction.id))
            if (
                namedDebit &&
                (entry.recipientTransaction === undefined ||
                    (entry.senderTransaction === undefined && entry.recipientTransaction !== undefined) ||
                    (entry.senderTransaction !== undefined &&
                        entry.senderTransaction.trim() !== transaction.id) ||
                    (entry.outputIndex === undefined && entry.recipientTransaction !== undefined) ||
                    !child ||
                    child.parentId?.trim() !== transaction.id ||
                    child.input?.sender !== entry.sender ||
                    child.input?.recipient !== entry.recipient ||
                    child.input?.messageHash !== entry.messageHash ||
                    child.input?.amount !== -entry.amount ||
                    child.input?.outputIndex !== entry.outputIndex)
            )
                throw new Error(`ledger entry ${entry.id} does not match the named child transaction input`)
            if (
                entry.recipientTransaction !== undefined &&
                entry.kind !== 'instruction' &&
                (outgoing
                    ? child?.parentId?.trim() !== transaction.id
                    : entry.recipientTransaction.trim() !== transaction.id)
            )
                throw new Error(
                    `ledger entry ${entry.id} recipient transaction does not match its transaction`
                )
            if (entry.senderTransaction !== undefined) {
                const parent = byId.get(transaction.parentId ?? '')
                const expectedSenderTransaction =
                    outgoing || entry.kind === 'instruction' ? transaction.id : parent?.id
                if (
                    expectedSenderTransaction === undefined ||
                    entry.senderTransaction.trim() !== expectedSenderTransaction
                ) {
                    throw new Error(
                        'ledger entry ' + entry.id + ' sender transaction is not its parent transaction'
                    )
                }
            }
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
        transaction.entries.map((entry) => {
            // Call, notification or snapshot evidence on its own is a
            // claim, not a receipt. Sitting in an executed transaction
            // does not promote it, and a receipt reference carried by
            // such a row confirms nothing.
            const explicitNoReceipt =
                entry.evidence !== undefined &&
                entry.evidence.length > 0 &&
                !(entry.evidence.includes('receipt') && (entry.receipt?.trim() ?? '') !== '') &&
                (entry.evidence.includes('receipt') ||
                    (entry.receipt?.trim() ?? '') === '' ||
                    entry.evidence.every(
                        (kind) =>
                            kind === 'call' ||
                            kind === 'notification' ||
                            kind === 'execution' ||
                            kind === 'snapshot'
                    )) &&
                entry.receipt !== transaction.id &&
                entry.recipientTransaction !== transaction.id &&
                !(entry.senderTransaction !== undefined && entry.recipientTransaction !== undefined)
            const unconfirmed =
                transaction.callOnly ||
                transaction.aborted ||
                entry.kind === 'obligation' ||
                explicitNoReceipt
            return {
                ...entry,
                position: transaction.position,
                receipt: unconfirmed ? undefined : (entry.receipt ?? transaction.id),
                evidence: explicitNoReceipt
                    ? [...(entry.evidence ?? [])]
                    : unconfirmed
                      ? ([...new Set([...(entry.evidence ?? []), 'call'])] as LedgerEvidence[])
                      : afterSnapshots.has(keyOf(entry.account, entry.asset, entry.unit, entry.owner))
                        ? ([
                              ...new Set([...(entry.evidence ?? []), 'receipt', 'snapshot'])
                          ] as LedgerEvidence[])
                        : ([...new Set([...(entry.evidence ?? []), 'receipt'])] as LedgerEvidence[])
            }
        })
    )
}

export interface DeliveredSettlement {
    aborted?: boolean
    id: string
    kind: 'credit' | 'return'
    settles: string
    transfer: string
    owner: string
    asset: string
    unit: string
    position: number
    link: DeliveryLink
    snapshot?: LedgerSnapshot
    beneficiary?: string
    openingSender?: string
    openingRecipient?: string
    openingMessageHash?: string
}

// Derive a settlement row from an actual delivery link instead of copying
// hashes into a prepared row. Amount, credited account, sender, message
// hash, sender transaction, output index and recipient transaction all
// come from the link, so a message redirected to another account, or
// carrying a different value, produces a row for that account and value
// and cannot close the original obligation. Delivery, execution and
// balance evidence stay distinct: 'delivery' for the linked message,
// 'execution' and 'receipt' only when a recipient transaction executed
// it, and 'snapshot' only with a matching after snapshot.
export function settlementFromDelivery(input: DeliveredSettlement): LedgerEntry | undefined {
    if (input.aborted || input.link.aborted) {
        return undefined
    }
    const { link } = input
    if (input.asset.trim() !== 'TON' || input.unit.trim() !== 'nanotons')
        throw new Error(
            `ledger settlement ${input.id} is not native TON in nanotons; other assets need independent evidence`
        )
    const value = BigInt(link.message.value)
    if (value <= 0n) throw new Error(`ledger settlement ${input.id} has no delivered value`)
    const recipient = link.recipient
    const executed = recipient !== undefined && link.delivery === 'confirmed' && !link.aborted
    const snapshot = input.snapshot
    const hasSnapshot =
        executed &&
        snapshot !== undefined &&
        snapshot.after !== undefined &&
        snapshot.account.trim() === link.message.dest &&
        snapshot.asset.trim() === input.asset.trim() &&
        snapshot.unit.trim() === input.unit.trim() &&
        snapshot.owner.trim() === input.owner.trim()
    return {
        id: input.id,
        kind: input.kind,
        account: link.message.dest,
        owner: input.owner,
        asset: input.asset,
        unit: input.unit,
        amount: value,
        position: input.position,
        settles: input.settles,
        transfer: input.transfer,
        sender: link.message.src,
        recipient: link.message.dest,
        messageHash: link.message.hash,
        beneficiary: input.beneficiary,
        openingSender: input.openingSender,
        openingRecipient: input.openingRecipient,
        openingMessageHash: input.openingMessageHash,
        senderTransaction: link.sender.hash,
        outputIndex: link.index,
        recipientTransaction: recipient?.hash,
        receipt: executed ? recipient.hash : undefined,
        evidence: [
            'delivery',
            ...(executed ? (['execution', 'receipt'] as LedgerEvidence[]) : []),
            ...(hasSnapshot ? (['snapshot'] as LedgerEvidence[]) : [])
        ]
    }
}
