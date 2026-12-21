import { schemaDigest } from './abi.ts'
import { mkdtempSync, writeFileSync, openSync, closeSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Address, beginCell, Cell } from '@ton/core'
import { ToolError } from './types.ts'
import type { Contract, Schema, Field, Reply, Request, Values } from './types.ts'

const HEADER = Buffer.from('RTK1')
const MAX = 65536
function fail(code: string, message: string): never {
    throw new ToolError(5, code, message)
}
function writer() {
    const parts: Buffer[] = []
    return { put: (b: Buffer) => parts.push(b), result: () => Buffer.concat(parts) }
}
function u(n: bigint, bytes: number): Buffer {
    if (n < 0n || n >= 1n << BigInt(bytes * 8)) fail('WIRE_RANGE', 'integer out of range')
    const b = Buffer.alloc(bytes)
    let v = n
    for (let i = bytes - 1; i >= 0; i--) {
        b[i] = Number(v & 255n)
        v >>= 8n
    }
    return b
}
function addr(a: Address): Buffer {
    if (a.workChain !== 0) fail('WIRE_ADDRESS', 'only workchain zero addresses are supported')
    return Buffer.concat([Buffer.from([0]), a.hash])
}
function bits(c: Cell): Buffer {
    if (c.refs.length) fail('WIRE_BITS', 'bits value cannot contain references')
    const n = c.bits.length
    if (n > 1023) fail('WIRE_BITS', 'bit string exceeds 1023 bits')
    const data = Buffer.alloc(Math.ceil(n / 8))
    for (let i = 0; i < n; i++) if (c.bits.at(i)) data[i >> 3] |= 1 << (7 - (i & 7))
    return Buffer.concat([u(BigInt(n), 2), data])
}
function frame(payload: Buffer): Buffer {
    if (payload.length > MAX) fail('WIRE_LENGTH', 'payload too large')
    return Buffer.concat([HEADER, u(BigInt(payload.length), 4), payload])
}
class Reader {
    i = 0
    b: Buffer
    constructor(b: Buffer) {
        this.b = b
    }
    take(n: number): Buffer {
        if (n < 0 || this.i + n > this.b.length) fail('WIRE_TRUNCATED', 'truncated frame')
        const x = this.b.subarray(this.i, this.i + n)
        this.i += n
        return x
    }
    num(n: number): bigint {
        let v = 0n
        for (const x of this.take(n)) v = (v << 8n) | BigInt(x)
        return v
    }
    address(): Address {
        const wc = this.num(1)
        if (wc !== 0n) fail('WIRE_ADDRESS', 'invalid workchain')
        return new Address(0, this.take(32))
    }
    cell(): Cell {
        const n = Number(this.num(2))
        if (n > 1023) fail('WIRE_BITS', 'bit length exceeds 1023')
        const x = this.take(Math.ceil(n / 8))
        if (n % 8 && x[x.length - 1] & ((1 << (8 - (n % 8))) - 1)) fail('WIRE_PADDING', 'nonzero padding')
        const b = beginCell()
        for (let j = 0; j < n; j++) b.storeBit((x[j >> 3] >> (7 - (j & 7))) & 1)
        return b.endCell()
    }
    done() {
        if (this.i !== this.b.length) fail('WIRE_TRAILING', 'trailing bytes')
    }
}
function open(data: Buffer, digest: Buffer): Reader {
    if (digest.length !== 32) fail('WIRE_DIGEST', 'digest must be 32 bytes')
    if (data.length < 8 || !data.subarray(0, 4).equals(HEADER)) fail('WIRE_HEADER', 'invalid frame header')
    const n = data.readUInt32BE(4)
    if (n > MAX || n !== data.length - 8) fail('WIRE_LENGTH', 'invalid frame length')
    const r = new Reader(data.subarray(8))
    if (!r.take(32).equals(digest)) fail('WIRE_DIGEST', 'schema digest mismatch')
    return r
}
export function encodeRequest(digest: Buffer, request: Request): Buffer {
    if (digest.length !== 32 || request.value >= 1n << 120n || !request.kind)
        fail('WIRE_RANGE', 'Invalid request')
    const w = writer()
    w.put(digest)
    w.put(u(BigInt(request.kind), 2))
    w.put(addr(request.self))
    w.put(addr(request.sender))
    w.put(u(request.bounced ? 1n : 0n, 1))
    w.put(u(request.value, 16))
    w.put(bits(request.state))
    w.put(bits(request.body))
    return frame(w.result())
}
export function decodeReply(digest: Buffer, data: Buffer): Reply {
    const r = open(data, digest)
    const decision = Number(r.num(1)),
        exit = Number(r.num(2))
    if (decision > 1) fail('WIRE_DECISION', 'invalid decision')
    const next = r.cell(),
        count = Number(r.num(1))
    if (count > 4) fail('WIRE_SENDS', 'too many sends')
    const sends = []
    for (let i = 0; i < count; i++) {
        const dest = r.address(),
            mode = Number(r.num(1)),
            bounce = Number(r.num(1)),
            value = r.num(16),
            body = r.cell()
        if (value >= 1n << 120n || mode !== 0 || bounce > 1) fail('WIRE_SEND', 'invalid send flags')
        sends.push({ dest, mode, bounce: !!bounce, value, body })
    }
    r.done()
    if ((decision === 0 && exit !== 0) || (decision === 1 && (exit === 0 || count !== 0)))
        fail('WIRE_REPLY', 'inconsistent reply')
    return { decision, exit, next, sends }
}
export function encodeFields(fields: Field[], values: Values): Cell {
    const b = beginCell()
    for (const [name, type] of fields) {
        const v = values[name]
        if (type === 'bool') {
            if (typeof v !== 'boolean') fail('WIRE_FIELD', `invalid ${name}`)
            b.storeBit(v)
        } else if (type === 'address') {
            if (typeof v !== 'string') fail('WIRE_FIELD', `invalid ${name}`)
            const a = Address.parse(v)
            addr(a)
            b.storeAddress(a)
        } else {
            if (typeof v !== 'string' || !/^\d+$/.test(v)) fail('WIRE_FIELD', `invalid ${name}`)
            const width = Number(type.slice(4))
            const n = BigInt(v)
            if (n >= 1n << BigInt(width)) fail('WIRE_RANGE', `${name} out of range`)
            b.storeUint(n, width)
        }
    }
    return b.endCell()
}
export function decodeFields(fields: Field[], data: Cell): Values {
    const s = data.beginParse(),
        out: Values = {}
    for (const [name, type] of fields) {
        if (type === 'bool') out[name] = s.loadBit()
        else if (type === 'address') {
            if (s.preloadUint(11) !== 1024) fail('WIRE_ADDRESS', 'Expected a standard address')
            const a = s.loadAddress()
            if (!a || a.workChain !== 0) fail('WIRE_ADDRESS', `invalid ${name}`)
            out[name] = a.toRawString()
        } else out[name] = s.loadUintBig(Number(type.slice(4))).toString()
    }
    s.endParse()
    return out
}
export function messageFields(contract: Contract, body: Cell, bounced: boolean) {
    const unsupported = (path: string, reason: string): never => {
        throw new ToolError(2, 'UNSUPPORTED', reason, { path })
    }
    if (body.refs.length || body.isExotic)
        unsupported('/body', 'Expected an ordinary message without references')
    const slice = body.beginParse()
    if (bounced && (slice.remainingBits < 32 || slice.loadUint(32) !== 0xffffffff)) return
    if (slice.remainingBits < 32) return
    const op = slice.loadUint(32)
    const variant = (bounced ? contract.outputs : contract.inputs).find(([, hex]) => parseInt(hex, 16) === op)
    if (!variant) return
    const [type, , fields] = variant
    // A malformed length is an application decision, not a process failure
    const width = (t: string) => (t === 'bool' ? 1 : t === 'address' ? 267 : Number(t.slice(4)))
    if (slice.remainingBits !== fields.reduce((n, [, t]) => n + width(t), 0)) return
    const bits = slice.asCell()
    for (const [name, t] of fields) {
        if (t === 'address' && slice.preloadUint(11) !== 1024)
            unsupported('/body/' + name, 'Expected a standard workchain zero address without anycast')
        slice.skip(width(t))
    }
    return { type, ...decodeFields(fields, bits) }
}

export function callOracle(binary: string, schema: Schema, request: Request): Reply {
    const contract = schema.contracts[request.kind - 1]
    if (!contract) fail('MODEL_KIND', 'Unknown input kind')
    messageFields(contract, request.body, request.bounced)
    const digest = schemaDigest(schema)
    // The adapter checks EOF after one frame, including on Node versions that keep a synchronous pipe open
    const dir = mkdtempSync(join(tmpdir(), 'rtk1-'))
    const path = join(dir, 'request')
    try {
        writeFileSync(path, encodeRequest(digest, request), { mode: 0o600 })
        const fd = openSync(path, 'r')
        try {
            const result = spawnSync(binary, [], {
                stdio: [fd, 'pipe', 'pipe'],
                timeout: 10000,
                maxBuffer: MAX + 8
            })
            if (result.error || result.status !== 0) {
                const code = (result.error as NodeJS.ErrnoException | undefined)?.code
                if (code === 'ENOBUFS') fail('WIRE_LENGTH', 'Oracle output exceeds the frame limit')
                throw new ToolError(
                    5,
                    code === 'ETIMEDOUT' ? 'RESOURCE_LIMIT' : result.error ? 'ORACLE_PROCESS' : 'ORACLE_EXIT',
                    'Oracle invocation failed',
                    { status: result.status, signal: result.signal }
                )
            }
            const reply = decodeReply(digest, result.stdout)
            if (reply.decision && !request.state.equals(reply.next))
                fail('WIRE_REPLY', 'Rejection changed state')
            return reply
        } finally {
            closeSync(fd)
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}
