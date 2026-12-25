import { Buffer } from 'node:buffer'
import { hash, requireEvidence } from './data.ts'
import { vectors } from './vectors.ts'

export type Cell = 'original' | 'empty'
export type Save = Cell | 'none'
export type Input = {
    id: string
    profile: 'cp0-arith-v1' | 'cp0-call-fixture-v1'
    codeBocHex: string
    stack: string[]
    gas: number
    fuel: number
    c4: Cell
}
export type Frame = {
    pc: number
    end: number
    gas: number
    stack: string[]
    c4: Cell
    saved: Save
    op: string
    width: number
}
export type Halt = { gas: number; exit: number; stack: string[]; c4: Cell; committed: boolean }
export type Run = { steps: Frame[]; final: Halt }

export const cellHashes: Record<Cell, string> = {
    original: hash(Buffer.from('000201', 'hex')),
    empty: hash(Buffer.from('0000', 'hex'))
}

const call = 'b5ee9c72010101010024000044ed44018e1aed44018e12ed44ed40ed64ed40e304ed50c8c9ed54ed44d8ed44d8ed44'
export const inputs: Input[] = [
    ...vectors.map(({ id, request: q }) => ({
        id,
        profile: q.profile,
        codeBocHex: q.codeBocHex,
        stack: q.stack.map((v) => ('int' in v ? v.int : 'null')),
        gas: Number(q.gasLimit),
        fuel: q.fuel,
        c4: 'empty' as const
    })),
    ...['-1', '0'].map((value, i) => ({
        id: i ? 'Live' : 'Saved',
        profile: 'cp0-call-fixture-v1' as const,
        codeBocHex: call,
        stack: [value],
        gas: 10000,
        fuel: 32,
        c4: 'original' as const
    }))
]
export function code(input: Pick<Input, 'codeBocHex'>) {
    const bytes = Buffer.from(input.codeBocHex, 'hex')
    const body = bytes.subarray(13)
    requireEvidence(
        bytes.length >= 13 &&
            bytes.toString('hex') === input.codeBocHex &&
            bytes.subarray(0, 9).toString('hex') === 'b5ee9c720101010100' &&
            bytes[9] === body.length + 2 &&
            !bytes[10] &&
            !bytes[11] &&
            bytes[12] === 2 * body.length,
        'Expected an ordinary single root'
    )
    return { body, hash: hash(bytes.subarray(11)) }
}

export const cellId = (hash: string): Cell => {
    const key = hash.toLowerCase()
    if (key === cellHashes.original) return 'original'
    requireEvidence(key === cellHashes.empty, 'Unknown cell ' + hash)
    return 'empty'
}
export type Difference = { step: number; pc: number; field: string; expected: unknown; actual: unknown }
export function difference(reference: Run, actual: Run): Difference | undefined {
    const rows = [...reference.steps, reference.final],
        others = [...actual.steps, actual.final]
    for (const [i, row] of rows.entries()) {
        const observed = others[i]
        const pc = reference.steps[i]?.pc ?? reference.steps.at(-1)?.pc ?? 0
        for (const [key, value] of Object.entries(row)) {
            const got = observed?.[key as keyof typeof observed]
            if (JSON.stringify(got) !== JSON.stringify(value))
                return { step: i, pc, field: key, expected: value, actual: got ?? null }
        }
    }
    if (others.length !== rows.length)
        return {
            step: rows.length,
            pc: reference.steps.at(-1)?.pc ?? 0,
            field: 'length',
            expected: rows.length,
            actual: others.length
        }
}
