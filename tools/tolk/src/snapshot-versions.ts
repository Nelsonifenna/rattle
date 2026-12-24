export type SnapshotVersionRule = {
    source: string
    interval: { from?: number; through?: number }
    configuration: Record<string, string>
    evidence: 'observed' | 'documented'
    reason?: string
}

export type SnapshotVersion = {
    codeHash: string
    model: string
    decoder: string
    layout: string
    rule?: string
    rules: SnapshotVersionRule[]
}

export type VersionCase = {
    id: string
    codeHash: string
    clock: number
    configuration: Record<string, string>
}
export type VersionSelection =
    | { status: 'selected'; version: SnapshotVersion; applicableRules: SnapshotVersionRule[] }
    | { status: 'unknown' | 'ambiguous'; codeHash: string; candidates: number; diagnostics: string[] }

const text = { type: 'string', minLength: 1 }
const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' }
const configuration = {
    type: 'object',
    properties: { network: text, configSha256: hash },
    additionalProperties: false
}
const rule = {
    type: 'object',
    additionalProperties: false,
    required: ['source', 'interval', 'configuration', 'evidence'],
    properties: {
        source: text,
        interval: {
            type: 'object',
            additionalProperties: false,
            properties: {
                from: { type: 'integer', minimum: 0, maximum: 4294967295 },
                through: { type: 'integer', minimum: 0, maximum: 4294967295 }
            }
        },
        configuration,
        evidence: { enum: ['observed', 'documented'] },
        reason: text
    }
}

export const snapshotVersionsSchema = {
    type: 'array',
    minItems: 1,
    maxItems: 256,
    items: {
        type: 'object',
        additionalProperties: false,
        required: ['codeHash', 'model', 'decoder', 'layout', 'rules'],
        properties: {
            codeHash: hash,
            model: text,
            decoder: text,
            layout: text,
            rule: text,
            rules: { type: 'array', maxItems: 256, items: rule }
        }
    }
} as const

export function selectSnapshotVersion(versions: SnapshotVersion[], input: VersionCase): VersionSelection {
    const sameHash = versions.filter((version) => version.codeHash === input.codeHash)
    if (!sameHash.length)
        return {
            status: 'unknown',
            codeHash: input.codeHash,
            candidates: 0,
            diagnostics: ['missing model', 'missing decoder', 'missing layout', 'missing rules']
        }
    if (sameHash.length !== 1)
        return {
            status: 'ambiguous',
            codeHash: input.codeHash,
            candidates: sameHash.length,
            diagnostics: ['multiple layouts or model bindings match this code hash']
        }
    const version = sameHash[0]!
    const applicableRules = version.rules.filter((candidate) => {
        const { from, through } = candidate.interval
        return (
            (from === undefined || input.clock >= from) &&
            (through === undefined || input.clock <= through) &&
            Object.entries(candidate.configuration).every(
                ([key, value]) => input.configuration[key] === value
            )
        )
    })
    return { status: 'selected', version, applicableRules }
}
