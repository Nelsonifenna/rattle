import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { Address, Cell } from '@ton/core'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { inside } from './acton.ts'
import { parseUnique } from './json.ts'
import { sha } from './proof.ts'
import { ToolError } from './types.ts'
import type { Snapshot, Boc, SnapshotCase } from './snapshot-types.ts'

const text = { type: 'string', minLength: 1 }
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }
const decimal = { type: 'string', pattern: '^(0|[1-9][0-9]{0,77})$' }
const clock = { type: 'integer', minimum: 1, maximum: 4294967295 }
const object = (properties: Record<string, unknown>, optional: string[] = []) => ({
    type: 'object',
    properties,
    additionalProperties: false,
    required: Object.keys(properties).filter((k) => !optional.includes(k))
})
const boc = object({ file: text, sha256: hash, hash })
const account = object({
    type: { const: 'active' },
    network: text,
    address: text,
    balance: decimal,
    code: boc,
    data: boc,
    origin: object({ source: text, capturedAt: text, block: text, lastTransaction: text }, [
        'block',
        'lastTransaction'
    ])
})
const message = object({
    sender: text,
    destination: text,
    value: decimal,
    bounce: { type: 'boolean' },
    body: boc
})
const item = object(
    {
        id: { type: 'string', pattern: '^[A-Za-z0-9_-]+$' },
        clock,
        account,
        messages: { type: 'array', minItems: 1, maxItems: 256, items: message }
    },
    ['clock']
)
const valid = new Ajv2020().compile<Snapshot>(
    object(
        {
            schema: { const: 1 },
            profile: { const: 'ton-snapshot-v1' },
            emulator: object({ acton: { const: '1.2.1' }, clock, seed: decimal }),
            model: text,
            rule: text,
            decoder: text,
            assumptions: { type: 'array', items: text },
            cases: { type: 'array', minItems: 1, maxItems: 64, items: item }
        },
        ['rule']
    )
)

export function local(root: string, name: string, missing: 2 | 5 = 2) {
    let file: string
    try {
        file = realpathSync(resolve(root, name))
    } catch (e) {
        if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? ''))
            throw new ToolError(missing, 'SNAPSHOT_MISSING', name)
        throw e
    }
    if (!inside(realpathSync(root), file)) throw new ToolError(2, 'SNAPSHOT_PATH', name)
    return file
}

export function manifest(data: string) {
    let v: unknown
    try {
        v = parseUnique(data)
    } catch (e) {
        throw new ToolError(2, 'SNAPSHOT_JSON', String(e))
    }
    if (!valid(v)) throw new ToolError(2, 'SNAPSHOT_PROFILE', JSON.stringify(valid.errors))
    const ids = new Set<string>()
    function address(value: string) {
        try {
            const a = Address.parse(value)
            if (!a.workChain) return a
        } catch {
            // Report the original address for both parse and workchain errors
        }
        throw new ToolError(2, 'SNAPSHOT_ADDRESS', value)
    }
    if (BigInt(v.emulator.seed) >= 1n << 256n) throw new ToolError(2, 'SNAPSHOT_RANGE', 'seed')
    for (const c of v.cases) {
        const a = address(c.account.address)
        if (ids.has(c.id)) throw new ToolError(2, 'DUPLICATE_CASE', c.id)
        ids.add(c.id)
        if (BigInt(c.account.balance) >= 1n << 120n) throw new ToolError(2, 'SNAPSHOT_RANGE', 'balance')
        for (const m of c.messages) {
            address(m.sender)
            if (!a.equals(address(m.destination))) throw new ToolError(2, 'SNAPSHOT_DESTINATION', c.id)
            if (BigInt(m.value) >= 1n << 120n) throw new ToolError(2, 'SNAPSHOT_RANGE', 'value')
        }
    }
    return v
}

export function loadCase(root: string, spec: SnapshotCase, missing: 2 | 5 = 2) {
    function cell(b: Boc) {
        const bytes = readFileSync(local(root, b.file, missing))
        if (sha(bytes) !== b.sha256) throw new ToolError(5, 'SNAPSHOT_DIGEST', b.file)
        try {
            const roots = Cell.fromBoc(bytes)
            if (roots.length === 1 && !roots[0].isExotic && roots[0].hash().toString('hex') === b.hash)
                return roots[0]
        } catch {
            // Identify the file even when the BoC parser fails
        }
        throw new ToolError(5, 'SNAPSHOT_CELL', b.file)
    }
    return {
        spec,
        code: cell(spec.account.code),
        data: cell(spec.account.data),
        bodies: spec.messages.map((m) => cell(m.body))
    }
}
