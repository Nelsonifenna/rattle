import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { Address, Cell } from '@ton/core'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { inside } from './acton.ts'
import { snapshotSchema } from './snapshot-types.ts'
import { parseUnique } from './json.ts'
import { propertySchema } from './properties.ts'
import { snapshotVersionsSchema } from './snapshot-versions.ts'
import { sha } from './proof.ts'
import { ToolError } from './types.ts'
import type { Snapshot, Boc, SnapshotCase, RawStep } from './snapshot-types.ts'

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
        saved: object({ file: text, sha256: hash }),
        messages: { type: 'array', minItems: 1, maxItems: 256, items: message }
    },
    ['clock', 'saved']
)
const field = object({
    path: { type: 'string', pattern: '^/[^/]+(/[^/]+)*$' },
    when: { enum: ['always', 'sent'] },
    sources: { type: 'array', uniqueItems: true, items: { enum: ['model', 'local', 'saved'] } }
})
const validSteps = new Ajv2020().compile<RawStep[]>({
    type: 'array',
    minItems: 1,
    maxItems: 256,
    items: object({
        lt: decimal,
        raw_transaction: text,
        shard_account_before: text,
        shard_account: text,
        actions: { anyOf: [text, { type: 'null' }] }
    })
})
const valid = new Ajv2020().compile<Snapshot>(
    object(
        {
            schema: { const: snapshotSchema },
            profile: { const: 'ton-snapshot-v1' },
            emulator: object({ acton: { const: '1.2.1' }, clock, seed: decimal }),
            model: text,
            rule: text,
            ruleCheck: object({
                definition: { type: 'string', pattern: '^[a-z][a-z0-9_]*$' },
                spec: text,
                proof: text
            }),
            properties: propertySchema,
            decoder: text,
            versions: snapshotVersionsSchema,
            requiredFields: { type: 'array', minItems: 1, maxItems: 256, items: field },
            assumptions: { type: 'array', items: text },
            cases: { type: 'array', minItems: 1, maxItems: 64, items: item }
        },
        ['rule', 'ruleCheck', 'properties', 'model', 'decoder', 'versions', 'requiredFields']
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
    if (v.versions ? v.model || v.decoder || v.rule : !v.model || !v.decoder)
        throw new ToolError(2, 'SNAPSHOT_PROFILE', 'Use model and decoder together or select versions')
    for (const version of v.versions ?? [])
        for (const { interval, source } of version.rules)
            if ((interval.from ?? 0) > (interval.through ?? 4294967295))
                throw new ToolError(2, 'RULE_INTERVAL', source)
    const paths = new Set<string>()
    for (const { path, when, sources } of v.requiredFields ?? []) {
        const send = /^\/sends\/(0|[1-9][0-9]*)\/[^/]+$/.test(path)
        if (
            paths.has(path) ||
            !sources.includes('model') ||
            !sources.includes('local') ||
            (when === 'sent' && !send) ||
            (/^\/sends(?:\/|$)/.test(path) && !send)
        )
            throw new ToolError(2, 'SNAPSHOT_FIELD', path)
        paths.add(path)
    }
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
        if (c.saved && !v.requiredFields?.some((f) => f.sources.includes('saved')))
            throw new ToolError(2, 'SNAPSHOT_FIELD', 'No field requests saved evidence for ' + c.id)
        if (ids.has(c.id)) throw new ToolError(2, 'DUPLICATE_CASE', c.id)
        ids.add(c.id)
        if (BigInt(c.account.balance) >= 1n << 120n) throw new ToolError(2, 'SNAPSHOT_RANGE', 'balance')
        for (const m of c.messages) {
            address(m.sender)
            if (!a.equals(address(m.destination))) throw new ToolError(2, 'SNAPSHOT_DESTINATION', c.id)
            if (BigInt(m.value) >= 1n << 120n) throw new ToolError(2, 'SNAPSHOT_RANGE', 'value')
        }
    }
    if (v.ruleCheck && !v.rule) throw new ToolError(2, 'RULE_MISSING', 'ruleCheck requires rule')
    const names = new Set<string>()
    for (const p of v.properties ?? []) {
        if (names.has(p.id) || p.scope.cases?.some((id) => !ids.has(id)))
            throw new ToolError(2, 'SNAPSHOT_PROPERTY', p.id)
        names.add(p.id)
    }
    return v
}

export function loadCase(root: string, spec: SnapshotCase, missing: 2 | 5 = 2) {
    function savedSteps(file: string, digest: string) {
        const bytes = readFileSync(local(root, file, 5))
        if (sha(bytes) !== digest) throw new ToolError(5, 'SNAPSHOT_DIGEST', file)
        try {
            const rows = parseUnique(bytes.toString())
            if (validSteps(rows) && rows.length <= spec.messages.length) return rows
        } catch {
            // Report the pinned file for malformed or duplicate keys
        }
        throw new ToolError(5, 'SNAPSHOT_EVIDENCE', file)
    }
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
        saved: spec.saved && savedSteps(spec.saved.file, spec.saved.sha256),
        code: cell(spec.account.code),
        data: cell(spec.account.data),
        bodies: spec.messages.map((m) => cell(m.body))
    }
}
