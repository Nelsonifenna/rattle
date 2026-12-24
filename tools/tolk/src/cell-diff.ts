import { Cell } from '@ton/core'
import { ToolError } from './types.ts'

export type Location = { bitOffset: number; bitWidth: number; refPath?: number[] }
export type CellField = { path: string; expected: Location; actual?: Location }
export type CellPrediction = { boc: string; compareCanonicalBytes?: boolean; fields?: CellField[] }
type Difference = {
    path: string
    kind: 'bits' | 'width' | 'reference' | 'type'
    bitOffset?: number
    width?: number
    refIndex?: number
    refPath: number[]
    expected: string
    actual: string
}

function first(a: Cell, b: Cell, refPath: number[] = []): Difference | undefined {
    if (a.equals(b)) return
    const location = {
        path: refPath.length ? '/refs/' + refPath.join('/') : '/',
        refPath,
        refIndex: refPath.at(-1)
    }
    if (a.type !== b.type)
        return { ...location, kind: 'type', expected: String(a.type), actual: String(b.type) }
    const common = Math.min(a.bits.length, b.bits.length)
    for (let i = 0; i < common; i++) {
        const bit = (cell: Cell) => (cell.bits.at(i) ? '1' : '0')
        if (a.bits.at(i) !== b.bits.at(i))
            return { ...location, kind: 'bits', bitOffset: i, width: 1, expected: bit(a), actual: bit(b) }
    }
    if (a.bits.length !== b.bits.length)
        return {
            ...location,
            kind: 'width',
            bitOffset: common,
            width: Math.abs(a.bits.length - b.bits.length),
            expected: String(a.bits.length),
            actual: String(b.bits.length)
        }
    const refs = Math.min(a.refs.length, b.refs.length)
    for (let i = 0; i < refs; i++) {
        const diff = first(a.refs[i], b.refs[i], [...refPath, i])
        if (diff) return diff
    }
    if (a.refs.length !== b.refs.length)
        return {
            ...location,
            kind: 'reference',
            refIndex: refs,
            expected: String(a.refs.length),
            actual: String(b.refs.length)
        }
    throw new ToolError(5, 'CELL_SHAPE', location.path)
}

function field(cell: Cell, { bitOffset, bitWidth, refPath = [] }: Location, allowMissing = false) {
    if (
        !Array.isArray(refPath) ||
        !refPath.every((i) => Number.isInteger(i) && i >= 0 && i < 4) ||
        !Number.isInteger(bitOffset) ||
        !Number.isInteger(bitWidth) ||
        bitOffset < 0 ||
        bitWidth < 0 ||
        bitOffset + bitWidth > 1023
    )
        throw new ToolError(5, 'CELL_LOCATION', 'Invalid field location')
    const location = {
        bitOffset,
        bitWidth,
        refPath,
        refIndex: refPath.at(-1),
        storage: refPath.length ? 'reference' : 'inline'
    }
    function missing(detail: string) {
        if (!allowMissing) throw new ToolError(5, 'CELL_LOCATION', detail)
        return { ...location, unsigned: null, missing: detail }
    }
    for (const i of refPath) {
        if (!cell.refs[i]) return missing('Missing reference ' + i)
        cell = cell.refs[i]
    }
    if (bitOffset + bitWidth > cell.bits.length) return missing('Field outside cell')
    let value = 0n
    for (let i = 0; i < bitWidth; i++) value = value * 2n + BigInt(cell.bits.at(bitOffset + i))
    return { ...location, unsigned: String(value) }
}

export function diffCells(input: {
    expected: Cell
    actual: Cell
    fields?: CellField[]
    expectedBoc?: Buffer
    actualBoc?: Buffer
}) {
    const { expected, actual, expectedBoc, actualBoc } = input
    const firstDifference = first(expected, actual)
    const fields = (input.fields ?? []).map((f) => {
        const left = field(expected, f.expected)
        const right = field(actual, f.actual ?? f.expected, !!firstDifference)
        return { path: f.path, expected: left, actual: right, matched: left.unsigned === right.unsigned }
    })
    let bytes: 'not-compared' | 'equal' | 'different' = 'not-compared'
    if (expectedBoc && actualBoc) {
        if (!root(expectedBoc).equals(expected) || !root(actualBoc).equals(actual))
            throw new ToolError(5, 'CELL_BOC', 'Bytes and cell disagree')
        bytes = expectedBoc.equals(actualBoc) ? 'equal' : 'different'
    }
    return {
        fields,
        representation: { status: firstDifference ? 'different' : 'equal', firstDifference },
        boc: { status: bytes }
    }
}

function root(bytes: Buffer) {
    try {
        const roots = Cell.fromBoc(bytes)
        if (roots.length === 1) return roots[0]
    } catch {
        // A malformed prediction cannot support a comparison
    }
    throw new ToolError(5, 'CELL_BOC', 'Expected one cell')
}

export function compareCell(prediction: CellPrediction, actual: Cell, path: string) {
    const bytes = Buffer.from(prediction.boc, 'base64')
    if (bytes.toString('base64') !== prediction.boc) throw new ToolError(5, 'CELL_BOC', path)
    const expected = root(bytes)
    const compare = prediction.compareCanonicalBytes
    return {
        path,
        expected: expected.hash().toString('hex'),
        actual: actual.hash().toString('hex'),
        byteSource: compare ? 'canonical reserialization' : undefined,
        ...diffCells({
            expected,
            actual,
            fields: prediction.fields,
            expectedBoc: compare ? bytes : undefined,
            actualBoc: compare ? actual.toBoc() : undefined
        })
    }
}
