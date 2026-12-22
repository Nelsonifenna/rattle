import type { Address, Cell, Transaction } from '@ton/core'

type Exit = 1 | 2 | 3 | 4 | 5

export function isApplicationExit(code: unknown): code is number {
    return typeof code === 'number' && Number.isInteger(code) && code >= 256 && code <= 65535
}

export class ToolError extends Error {
    exit: Exit
    code: string
    details: Record<string, unknown>
    constructor(exit: Exit, code: string, message: string, details: Record<string, unknown> = {}) {
        super(message)
        this.exit = exit
        this.code = code
        this.details = details
    }
}
export type Scalar = 'uint8' | 'uint16' | 'uint32' | 'uint64' | 'address' | 'bool'
export type Field = [string, Scalar]
export type Message = [string, string, Field[]]
export type Contract = {
    name: string
    storage: [string, Field[]]
    inputs: Message[]
    outputs: Message[]
    getters: [string, number, 'int' | 'bool'][]
    errors: number[]
}
export type Schema = { contracts: Contract[]; profile: 'ton-internal-v1'; schema: 1 }
export type Values = Record<string, string | boolean>
type Role = { treasury: string; contract?: never } | { contract: string; treasury?: never }
type Root = {
    from: string
    to: string
    type?: string
    args?: (string | boolean)[]
    bodyBoc64?: string
    valueNano?: string
    bounce?: boolean
}
export type Case = {
    id: string
    test: string
    deploy: string[]
    initial: Record<string, Values>
    roots: Root[]
}
export type Manifest = {
    schema: 1
    profile: 'ton-internal-v1'
    manifest: string
    model: string
    roles: Record<string, Role>
    cases: Case[]
    routes: { from: string; to: string; type: string; bounce: 'only256' | 'none' }[]
    limits: { transactionsPerCase: number; traceBytesPerCase: number }
}
export type Request = {
    kind: number
    self: Address
    sender: Address
    bounced: boolean
    value: bigint
    state: Cell
    body: Cell
}
export type Send = { dest: Address; mode: number; bounce: boolean; value: bigint; body: Cell }
export type Reply = { decision: number; exit: number; next: Cell; sends: Send[] }
export type Observation = {
    traceIndex: number
    lt: string
    parent: string | null
    children: string[]
    raw: Transaction
    pre: Cell | null
    post: Cell
    code: Cell
    actions: Send[]
    treasury: boolean
    wallet?: string
}
