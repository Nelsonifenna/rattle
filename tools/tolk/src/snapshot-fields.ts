import { ToolError } from './types.ts'
import type { Decoder, RequiredField } from './snapshot-types.ts'

type Values = ReturnType<Decoder['predict']>

function read(values: Values | undefined, path: string) {
    if (!values) return
    if (path === '/exit') return Number.isSafeInteger(values.exit) ? values.exit : undefined
    const [, group, index, field] = path.split('/')
    const object = group === 'sends' ? values.sends?.[Number(index)] : values.state
    const key = group === 'sends' ? field : path
    if (object && Object.hasOwn(object, key) && typeof object[key] === 'string') return object[key]
}

export function observeFields(
    rules: RequiredField[],
    model: Values,
    local: Values,
    saved: (Values & { lt: string; hash: string }) | undefined,
    location: Record<string, unknown>,
    evidence: unknown[],
    counts: { local: number; saved: number }
) {
    const checks = new Map<string, (code: string) => void>()
    for (const rule of rules) {
        const { path, when, sources } = rule
        if (when === 'sent' && local.sends.length === 0) {
            evidence.push({ ...rule, status: 'not-applicable' })
            continue
        }
        const values = {
            model: read(model, path),
            local: read(local, path),
            saved: sources.includes('saved') ? read(saved, path) : undefined
        }
        const missing = sources.filter((source) => values[source] === undefined)
        const row = { ...rule, ...values, status: 'incomplete', missing }
        evidence.push(row)
        if (missing.length)
            throw new ToolError(5, 'SNAPSHOT_FIELD_MISSING', path, { ...location, path, missing })
        row.status = 'unchecked'
        checks.set(path, (code) => {
            for (const source of ['local', 'saved'] as const) {
                if (!sources.includes(source)) continue
                counts[source]++
                if (values.model !== values[source]) {
                    row.status = 'mismatch'
                    throw new ToolError(4, code, path, {
                        ...location,
                        ...(source === 'saved' && saved ? { lt: saved.lt, transaction: saved.hash } : {}),
                        path,
                        source,
                        expected: values.model,
                        actual: values[source]
                    })
                }
            }
            row.status = 'matched'
        })
    }
    return checks
}
