import assert from 'node:assert/strict'
import test from 'node:test'
import { Failure } from '../lib/data.ts'
import { decode, request, fits } from '../lib/profile.ts'
import { vectors } from '../lib/vectors.ts'

const boc = (code = '') => {
    const bytes = Buffer.from(code, 'hex')
    return (
        'b5ee9c720101010100' +
        (bytes.length + 2).toString(16).padStart(2, '0') +
        '0000' +
        (bytes.length * 2).toString(16).padStart(2, '0') +
        code
    )
}
const base = {
    schema: 'tvm.request.v1',
    case: 'unit',
    profile: 'cp0-arith-v1',
    globalVersion: 19,
    codeBocHex: boc('a0'),
    stack: [],
    gasLimit: '1',
    fuel: 1,
    environment: 'oracle60-v1'
}
const fails = (fn: () => unknown, code: string) =>
    assert.throws(fn, (e: unknown) => e instanceof Failure && e.code === code)

test('decodes every supplied vector', () => {
    for (const v of vectors) assert.ok(request(JSON.stringify(v.request)).decoded)
})
test('accepts the complete signed initial integer range', () => {
    const limit = 1n << 256n
    for (const n of [-limit, -limit + 1n, -1n, 0n, 1n, limit - 2n, limit - 1n]) {
        assert.equal(fits(n), true)
        assert.doesNotThrow(() => request(JSON.stringify({ ...base, stack: [{ int: String(n) }] })))
    }
    for (const n of [-limit - 1n, limit]) assert.equal(fits(n), false)
    fails(() => request(JSON.stringify({ ...base, stack: [{ int: String(limit) }] })), 'INVALID_REQUEST')
    fails(
        () => request(JSON.stringify({ ...base, stack: [{ int: String(-limit - 1n) }] })),
        'INVALID_REQUEST'
    )
})
test('checks fuel and gas boundaries', () => {
    for (const fuel of [1, 1000000]) assert.doesNotThrow(() => request(JSON.stringify({ ...base, fuel })))
    for (const fuel of [0, 1000001])
        fails(() => request(JSON.stringify({ ...base, fuel })), 'INVALID_REQUEST')
    assert.doesNotThrow(() => request(JSON.stringify({ ...base, gasLimit: String((1n << 63n) - 1n) })))
    fails(() => request(JSON.stringify({ ...base, gasLimit: String(1n << 63n) })), 'INVALID_REQUEST')
})
test('reports bit offsets widths and signed immediate operands', () => {
    assert.deepEqual(
        decode(boc('7f80ff')).map(({ id, offset, width, operand }) => ({ id, offset, width, operand })),
        [
            { id: 'PUSHINT_4', offset: 0, width: 8, operand: -1 },
            { id: 'PUSHINT_8', offset: 8, width: 16, operand: -1 }
        ]
    )
    assert.deepEqual(
        decode(boc('20a984')).map((x) => [x.id, x.offset, x.width]),
        [
            ['DUP', 0, 8],
            ['MULDIV', 8, 16]
        ]
    )
})
test('rejects unsupported page and opcode after a valid prefix', () => {
    fails(() => decode(boc('a0'), 1), 'UNSUPPORTED_PROFILE')
    fails(() => decode(boc('a0ff')), 'UNSUPPORTED_PROFILE')
    for (const code of ['80', 'a080', 'a0a9', 'a0b7', 'a083', 'd33f', 'bc', 'f2e192'])
        fails(() => decode(boc(code)), 'UNSUPPORTED_PROFILE')
})
test('rejects malformed and unsupported BoC shapes', () => {
    for (const value of ['', '00', boc('a0').toUpperCase(), boc('a0').slice(0, -2)])
        fails(() => decode(value), 'INVALID_REQUEST')
    const valid = boc('a0')
    fails(() => decode(valid.slice(0, 8) + '00' + valid.slice(10)), 'UNSUPPORTED_PROFILE')
    fails(() => decode(valid.slice(0, 22) + '01' + valid.slice(24)), 'UNSUPPORTED_PROFILE')
})
test('requires canonical UTF8 JSON and unique keys', () => {
    const text = JSON.stringify(base)
    fails(() => request('{"schema":"tvm.request.v1",' + text.slice(1)), 'INVALID_REQUEST')
    for (const n of ['1.0', '1e0'])
        fails(() => request(text.replace('"fuel":1', '"fuel":' + n)), 'INVALID_REQUEST')
    for (const stack of [
        [{ int: '-0' }],
        [{ nan: true }],
        [{ int: '1', null: true }],
        Array(33).fill({ null: true })
    ])
        fails(() => request(JSON.stringify({ ...base, stack })), 'INVALID_REQUEST')
    fails(() => request(JSON.stringify({ ...base, unexpected: 1 })), 'INVALID_REQUEST')
    fails(() => request(Buffer.from([0xff])), 'INVALID_REQUEST')
    assert.doesNotThrow(() => request(JSON.stringify(base)))
})
