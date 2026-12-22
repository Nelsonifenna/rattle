import assert from 'node:assert/strict'
import { Address, beginCell, Cell } from '@ton/core'
import { spawnSync } from 'node:child_process'
import { closeSync, openSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { callOracle, encodeRequest } from '../../src/wire.ts'
import { base, json } from '../../src/proof.ts'

export function exerciseOracle(single: string, pair: string, work: string) {
    const sender = new Address(0, Buffer.alloc(32, 1)),
        self = new Address(0, Buffer.alloc(32, 2)),
        dest = new Address(0, Buffer.alloc(32, 3))
    const digest = (n: string) =>
        Buffer.from(json(join(base, 'examples', n, 'verification/toolchain.lock.json')).interface, 'hex')
    const schema = (n: string) => json(join(base, 'examples', n, 'verification/generated/schema.json'))
    const data = (last: bigint, n: number) =>
        beginCell().storeAddress(sender).storeUint(last, 64).storeUint(n, 32).endCell()
    function add(q: bigint, delta: number) {
        return beginCell().storeUint(0x41444431, 32).storeUint(q, 64).storeUint(delta, 32).endCell()
    }
    const req = {
        kind: 1,
        self,
        sender,
        bounced: false,
        value: 100000000n,
        state: data(0n, 0),
        body: add(1n, 7)
    }
    const results: Record<'T02' | 'T03' | 'T04' | 'T06' | 'T08', unknown[]> = {
        T02: [],
        T03: [],
        T04: [],
        T06: [],
        T08: []
    }
    const max = (1n << 64n) - 1n
    for (const [last, n, q, d, caller, exit] of [
        [0n, 0, 1n, 0, sender, 403],
        [0n, 4294967294, 1n, 1, sender, 0],
        [0n, 4294967294, 1n, 2, sender, 403],
        [2n, 0, 1n, 1, dest, 401],
        [2n, 0, 2n, 1, sender, 402],
        [max, 0, 0n, 1, sender, 402],
        [0n, 0, max, 1, sender, 0],
        [0n, 0, 9007199254740993n, 2, sender, 0]
    ] as const) {
        const state = data(last, n)
        const r = callOracle(single, schema('single'), { ...req, state, body: add(q, d), sender: caller })
        results[results.T02.length < 3 ? 'T02' : 'T03'].push({
            last: String(last),
            n,
            q: String(q),
            delta: d,
            authorized: caller === sender,
            exit: r.exit,
            sends: r.sends.length
        })
        assert.equal(r.exit, exit)
        assert(r.next.equals(exit ? state : data(q, n + d)))
        assert.equal(r.sends.length, 0)
    }
    for (const bits of [0, 1, 127, 128, 129, 1023]) {
        const body = beginCell().storeUint(0, bits).endCell()
        const exit = callOracle(single, schema('single'), { ...req, body }).exit
        assert.equal(exit, bits ? 400 : 0)
        results.T04.push({ bits, exit })
    }
    assert.throws(() =>
        encodeRequest(digest('single'), { ...req, body: beginCell().storeRef(Cell.EMPTY).endCell() })
    )
    const relay = (issued: bigint, failed: boolean) =>
        beginCell()
            .storeAddress(sender)
            .storeUint(issued, 64)
            .storeAddress(dest)
            .storeUint(3, 32)
            .storeBit(failed)
            .endCell()
    const forward = beginCell()
        .storeUint(0x46574431, 32)
        .storeUint(7, 64)
        .storeUint(3, 32)
        .storeAddress(dest)
        .endCell()
    const invalid = beginCell()
        .storeUint(0x46574431, 32)
        .storeUint(7, 64)
        .storeUint(3, 32)
        .storeAddress(new Address(-1, dest.hash))
        .endCell()
    assert.equal(invalid.bits.length, 395)
    for (const [body, path] of [
        [invalid, '/body/dest'],
        [beginCell().storeRef(Cell.EMPTY).endCell(), '/body']
    ] as const)
        assert.throws(
            () => callOracle(pair, schema('pair'), { ...req, kind: 2, state: relay(7n, false), body }),
            { exit: 2, code: 'UNSUPPORTED', details: { path } }
        )
    results.T04.push({ unsupported: ['/body/dest', '/body'], exit: 2 })
    for (const caller of [sender, dest]) {
        const r = callOracle(pair, schema('pair'), {
            ...req,
            kind: 2,
            sender: caller,
            state: relay(7n, false),
            body: forward
        })
        results.T06.push({ exit: r.exit, sends: r.sends.length })
        assert(r.next.equals(relay(7n, false)))
        assert.equal(r.exit, caller === sender ? 402 : 401)
        assert(!r.sends.length)
    }
    for (const [q, d, caller, issued, failed, want] of [
        [6n, 3, dest, 7n, false, false],
        [7n, 3, self, 7n, false, false],
        [7n, 3, dest, 7n, true, true],
        [0n, 3, dest, 0n, false, false],
        [7n, 2, dest, 7n, false, false],
        [7n, 3, dest, 7n, false, true]
    ] as const) {
        const body = beginCell().storeUint(0xffffffff, 32).storeSlice(add(q, d).beginParse()).endCell()
        const r = callOracle(pair, schema('pair'), {
            ...req,
            kind: 2,
            sender: caller,
            bounced: true,
            state: relay(issued, failed),
            body
        })
        results.T08.push({
            q: String(q),
            issued: String(issued),
            delta: d,
            foreign: caller !== dest,
            failed,
            want,
            exit: r.exit
        })
        assert.equal(r.exit, 0)
        assert(r.next.equals(relay(issued, want)))
        assert(!r.sends.length)
    }
    function run(bytes: Buffer) {
        const name = join(work, 'frame')
        writeFileSync(name, bytes)
        const fd = openSync(name, 'r')
        try {
            return spawnSync(single, [], { timeout: 10000, stdio: [fd, 'pipe', 'pipe'] })
        } finally {
            closeSync(fd)
        }
    }
    const frames = json(join(base, 'fixtures/wire.json'))
    for (const name of ['accept', 'stale', 'malformed', 'overflow']) {
        const input = Buffer.from(frames[name + '.req'], 'hex'),
            positive = run(input)
        assert.equal(positive.status, 0)
        assert.deepEqual(positive.stdout, Buffer.from(frames[name + '.res'], 'hex'))
        for (const i of [0, 4, 8, 42, 75, 108, 109, 125, 172]) {
            const bad = Buffer.from(input)
            bad[i] ^= i === 108 ? 2 : 1
            assert.equal(run(bad).status, 1)
        }
        assert.equal(run(input.subarray(0, -1)).status, 1)
        assert.equal(run(Buffer.concat([input, Buffer.alloc(1)])).status, 1)
    }
    return results
}
