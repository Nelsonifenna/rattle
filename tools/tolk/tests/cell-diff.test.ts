import test from 'node:test'
import assert from 'node:assert/strict'
import { beginCell } from '@ton/core'
import { diffCells, compareCell } from '../src/cell-diff.ts'

const bits = (n: number, width: number) => beginCell().storeUint(n, width).endCell()
const range = (bitOffset: number, bitWidth: number, refPath: number[] = []) => ({
    bitOffset,
    bitWidth,
    refPath
})

test('00101 and 101 represent the same number in different widths', () => {
    const result = diffCells({
        expected: bits(5, 5),
        actual: bits(5, 3),
        fields: [{ path: '/value', expected: range(0, 5), actual: range(0, 3) }]
    })
    assert.equal(result.fields[0].matched, true)
    assert.equal(result.fields[0].expected.unsigned, '5')
    assert.equal(result.fields[0].expected.bitWidth, 5)
    assert.equal(result.fields[0].actual.bitWidth, 3)
    assert.equal(result.representation.firstDifference?.bitOffset, 0)
})

test('A longer variable integer moves the next field by one byte', () => {
    const cell = (coins: bigint) => beginCell().storeCoins(coins).storeUint(6, 3).endCell()
    const result = diffCells({
        expected: cell(255n),
        actual: cell(256n),
        fields: [
            { path: '/coins', expected: range(4, 8), actual: range(4, 16) },
            { path: '/tag', expected: range(12, 3), actual: range(20, 3) }
        ]
    })
    assert.equal(result.fields[0].matched, false)
    const tag = result.fields[1]
    assert.equal(tag.matched, true)
    assert.equal(tag.actual.unsigned, '6')
    assert.equal(tag.actual.bitOffset - tag.expected.bitOffset, 8)
    assert.equal(result.representation.firstDifference?.bitOffset, 2)
})

test('Keep the inline and referenced locations and follow the first changed reference', () => {
    const body = bits(22, 5)
    const inline = beginCell().storeBit(false).storeSlice(body.beginParse()).endCell()
    const referenced = beginCell().storeBit(true).storeRef(body).endCell()
    const diff = diffCells({
        expected: inline,
        actual: referenced,
        fields: [{ path: '/body', expected: range(1, 5), actual: range(0, 5, [0]) }]
    })
    assert.equal(diff.fields[0].matched, true)
    assert.equal(diff.fields[0].expected.storage, 'inline')
    assert.equal(diff.fields[0].actual.storage, 'reference')
    assert.equal(diff.fields[0].actual.refIndex, 0)
    assert.equal(diff.representation.firstDifference?.bitOffset, 0)
    const a = bits(1, 2),
        b = bits(0, 2)
    const pair = (swap: boolean) =>
        beginCell()
            .storeRef(body)
            .storeRef(
                beginCell()
                    .storeRef(swap ? b : a)
                    .storeRef(swap ? a : b)
            )
            .endCell()
    const first = diffCells({ expected: pair(false), actual: pair(true) }).representation.firstDifference
    assert.deepEqual(first?.refPath, [1, 0])
    assert.equal(first?.bitOffset, 1)
    assert.equal(first?.refIndex, 0)
    const extra = beginCell().storeRef(body).endCell()
    assert.equal(
        diffCells({ expected: extra, actual: beginCell().endCell() }).representation.firstDifference?.kind,
        'reference'
    )
    assert.equal(
        diffCells({ expected: bits(0, 1), actual: bits(0, 3) }).representation.firstDifference?.width,
        2
    )
})

test('Separate equivalent cells from differently encoded BoCs', () => {
    const cell = bits(123, 12)
    const boc = cell.toBoc({ idx: true, crc32: false }).toString('base64')
    const result = compareCell({ boc, compareCanonicalBytes: true }, cell, '/post')
    assert.equal(result.representation.status, 'equal')
    assert.equal(result.boc.status, 'different')
    assert.equal(compareCell({ boc }, cell, '/post').boc.status, 'not-compared')
    assert.throws(() => compareCell({ boc: 'x' }, cell, '/post'))
    assert.throws(() => compareCell({ boc, fields: [{ path: '/x', expected: range(12, 2) }] }, cell, '/post'))
    assert.throws(() =>
        diffCells({ expected: cell, actual: cell, expectedBoc: bits(0, 1).toBoc(), actualBoc: cell.toBoc() })
    )
})

test('A missing observed field preserves the width or reference mismatch', () => {
    const expected = bits(0, 8),
        actual = bits(0, 4)
    const fields = [{ path: '/id', expected: range(0, 8) }]
    const short = diffCells({ expected, actual, fields })
    assert.equal(short.representation.firstDifference?.kind, 'width')
    assert.equal(short.fields[0].actual.unsigned, null)
    assert.equal(short.fields[0].matched, false)
    const ref = diffCells({
        expected: beginCell().storeRef(expected).endCell(),
        actual: beginCell().endCell(),
        fields: [{ path: '/id', expected: range(0, 8, [0]) }]
    })
    assert.equal(ref.representation.firstDifference?.kind, 'reference')
    assert.equal(ref.fields[0].actual.unsigned, null)
    assert.throws(() => diffCells({ expected: actual, actual: expected, fields }), /Field outside cell/)
    assert.throws(
        () => diffCells({ expected, actual, fields: [{ path: '/id', expected: range(0, 8, [0]) }] }),
        /Missing reference/
    )
    assert.throws(
        () => diffCells({ expected, actual, fields: [{ ...fields[0], actual: range(0, 4, [4]) }] }),
        /Invalid field location/
    )
})
