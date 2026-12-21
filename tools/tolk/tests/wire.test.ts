import test from 'node:test'
import assert from 'node:assert/strict'
import { Address, beginCell, Cell } from '@ton/core'
import { decodeFields, decodeReply, encodeFields, encodeRequest } from '../src/wire.ts'
import { schemaDigest } from '../src/abi.ts'
import { json, sha } from '../src/proof.ts'
import type { Field } from '../src/types.ts'

const pins = json('fixtures/baseline.json'),
    schema = json('fixtures/counter.schema.json')
const digest = schemaDigest(schema)
const sender = Address.parseRaw('0:713d9c45040471909f3db15c2c5d63e3b628ea24d9f04a6a192a82bf1ecaeafa')
const self = Address.parseRaw('0:dc946813ee04d9a0aac53541e77b1876dc9a69add8b03c38b6010854149400d2')
function state(last: number, n: number) {
    return beginCell().storeAddress(sender).storeUint(last, 64).storeUint(n, 32).endCell()
}
const frames = json('fixtures/wire.json')
const read = (name: string) => Buffer.from(frames[name], 'hex')
test('Counter schema and frames match the recorded Acton hashes', () => {
    assert.equal(digest.toString('hex'), pins.schemaSha256)
    assert.deepEqual(
        ['accept.req', 'accept.res', 'stale.req', 'stale.res'].map((n) => sha(read(n))),
        pins.frames
    )
})
for (const [name, last, n, delta, exit] of [
    ['accept', 0, 0, 7, 0],
    ['stale', 1, 7, 7, 402],
    ['overflow', 0, 4294967295, 1, 403],
    ['malformed', 0, 0, 0, 400]
] as const) {
    test('Counter RTK1 ' + name, () => {
        const body = delta
            ? beginCell().storeUint(0x41444431, 32).storeUint(1, 64).storeUint(delta, 32).endCell()
            : beginCell().storeBit(1).endCell()
        const req = encodeRequest(digest, {
            kind: 1,
            self,
            sender,
            bounced: false,
            value: 100000000n,
            state: state(last, n),
            body
        })
        assert.deepEqual(req, read(name + '.req'))
        const reply = decodeReply(digest, read(name + '.res'))
        assert.equal(reply.exit, exit)
        assert(reply.next.equals(exit ? state(last, n) : state(1, 7)))
        assert.equal(reply.sends.length, 0)
    })
}
test('Reject damaged frame lengths, padding, decision, digest and counts', () => {
    const r = read('accept.res')
    for (const i of [0, 4, 8, 40, 44, 90, 91]) {
        const bad = Buffer.from(r)
        bad[i] ^= i === 40 ? 3 : 1
        assert.throws(() => decodeReply(digest, bad))
    }
    assert.throws(() => decodeReply(digest, r.subarray(0, -1)))
    assert.throws(() => decodeReply(digest, Buffer.concat([r, Buffer.alloc(1)])))
})
test('Keep all integer bits, reject out-of-range amounts and foreign workchains', () => {
    const fields: Field[] = [
        ['flag', 'bool'],
        ['a', 'address'],
        ['q', 'uint64']
    ]
    for (const q of ['9007199254740993', '18446744073709551615']) {
        const input = { flag: true, a: sender.toRawString(), q }
        assert.deepEqual(decodeFields(fields, encodeFields(fields, input)), input)
    }
    assert.throws(() =>
        encodeRequest(digest, {
            kind: 1,
            self,
            sender,
            bounced: false,
            value: 1n << 120n,
            state: state(0, 0),
            body: Cell.EMPTY
        })
    )
    assert.throws(() => encodeFields([['a', 'address']], { a: new Address(-1, sender.hash).toRawString() }))
})

test('A missing or killed process leaves the verdict inconclusive', async () => {
    const { chmodSync, mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { callOracle } = await import('../src/wire.ts')
    const dir = mkdtempSync(join(tmpdir(), 'invalid model '))
    try {
        const file = join(dir, 'oracle')
        const call = () =>
            callOracle(file, schema, {
                kind: 1,
                self,
                sender,
                bounced: false,
                value: 0n,
                state: state(0, 0),
                body: Cell.EMPTY
            })
        assert.throws(call, { exit: 5, code: 'ORACLE_PROCESS' })
        writeFileSync(file, '#!/bin/sh\nkill -TERM $$\n')
        chmodSync(file, 0o700)
        assert.throws(call, { exit: 5, code: 'ORACLE_EXIT' })
        writeFileSync(file, '#!/bin/sh\nhead -c 131072 /dev/zero\n')
        assert.throws(call, { exit: 5, code: 'WIRE_LENGTH' })
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})
