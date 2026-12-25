import type { Property } from './properties.ts'
import type { RuleCheck } from './snapshot-rules.ts'
import type { SnapshotVersion } from './snapshot-versions.ts'
import type { CellPrediction } from './cell-diff.ts'
import type { Cell } from '@ton/core'

export const snapshotSchema = 1

export type Boc = { file: string; sha256: string; hash: string }
export type SnapshotCase = {
    id: string
    clock?: number
    account: {
        type: 'active'
        network: string
        address: string
        balance: string
        code: Boc
        data: Boc
        origin: { source: string; capturedAt: string; block?: string; lastTransaction?: string }
    }
    messages: { sender: string; destination: string; value: string; bounce: boolean; body: Boc }[]
    saved?: { file: string; sha256: string }
}
export type Emulator = { acton: string; clock: number; seed: string }
export type RequiredField = {
    path: string
    when: 'always' | 'sent'
    sources: ('model' | 'local' | 'saved')[]
}
export type Snapshot = {
    profile: 'ton-snapshot-v1'
    schema: typeof snapshotSchema
    emulator: Emulator
    model?: string
    rule?: string
    ruleCheck?: RuleCheck
    properties?: Property[]
    decoder?: string
    versions?: SnapshotVersion[]
    assumptions: string[]
    requiredFields?: RequiredField[]
    cases: SnapshotCase[]
}
export type LoadedCase = {
    spec: SnapshotCase
    code: Cell
    data: Cell
    bodies: Cell[]
    saved?: RawStep[]
}
export type RawStep = {
    lt: string
    raw_transaction: string
    shard_account_before: string
    shard_account: string
    actions: string | null
}
export type BoundarySend = {
    destination: string
    bounce: boolean
    mode: number
    nominal: string
    actual: string
    body: Cell
}
export type BoundaryStep = {
    pre: Cell
    post: Cell
    lt: string
    hash: string
    exit: number
    actions: { type: string; mode?: number }[]
    sends: BoundarySend[]
}
export type Fields = Record<string, string>
export type Decoder = {
    state(data: Cell): Fields
    request(body: Cell, message: SnapshotCase['messages'][number]): Fields
    send(send: BoundarySend): Fields
    args(state: Fields, request: Fields): string[]
    predict(
        stdout: string,
        state: Fields,
        request: Fields
    ): {
        state: Fields
        exit: number
        sends: Fields[]
        cells?: { post?: CellPrediction; bodies?: (CellPrediction | null)[] }
    }
}
