import type { ruleEvidence } from './snapshot-rules.ts'
import type { Fields, SnapshotCase } from './snapshot-types.ts'

type Condition = { path: string; op: 'eq' | 'gte' | 'lte'; value: string }
export type Property = {
    id: string
    precondition: Condition
    assertion: Condition
    scope: { cases?: string[]; messages?: number[] }
    selected?: boolean
    diagnostic?: boolean
}

const condition = {
    type: 'object',
    additionalProperties: false,
    required: ['path', 'op', 'value'],
    properties: {
        path: { type: 'string', pattern: '^/[^/]+(/[^/]+)*$' },
        op: { enum: ['eq', 'gte', 'lte'] },
        value: { type: 'string', minLength: 1 }
    }
}
const list = (items: object) => ({ type: 'array', minItems: 1, uniqueItems: true, items })
export const propertySchema = {
    type: 'array',
    minItems: 1,
    maxItems: 256,
    items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'precondition', 'assertion', 'scope'],
        properties: {
            id: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]*$' },
            precondition: condition,
            assertion: condition,
            scope: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    cases: list({ type: 'string', minLength: 1 }),
                    messages: list({ type: 'integer', minimum: 1, maximum: 256 })
                }
            },
            selected: { type: 'boolean' },
            diagnostic: { type: 'boolean' }
        }
    }
}

type Observation = {
    step: number
    transaction: string
    lt: string
    request: Fields
    state: Fields
    exit: number
    sends: { fields: Fields }[]
}
type Evidence = {
    cases: SnapshotCase[]
    replays: Record<string, string>
    coverage: Record<string, { observations: Observation[] }>
    artifact: string
    assumptions: string[]
    interrupted?: string
    selected?: string
}

function lookup(row: Observation, path: string) {
    if (path === '/exit') return String(row.exit)
    if (path.startsWith('/request/')) return row.request[path.slice('/request/'.length)]
    const send = /^\/sends\/(0|[1-9][0-9]*)\/([^/]+)$/.exec(path)
    if (send) return row.sends[Number(send[1])]?.fields[send[2]]
    return row.state[path]
}

function holds(actual: string | undefined, { op, value }: Condition) {
    if (typeof actual !== 'string') return
    if (op === 'eq') return actual === value
    if (!/^-?(0|[1-9][0-9]*)$/.test(actual) || !/^-?(0|[1-9][0-9]*)$/.test(value)) return
    return op === 'gte' ? BigInt(actual) >= BigInt(value) : BigInt(actual) <= BigInt(value)
}

export function evaluateProperties(properties: Property[], e: Evidence) {
    return properties.map((p) => {
        const cases = e.cases.filter(
            (c) => (!e.selected || e.selected === c.id) && (!p.scope.cases || p.scope.cases.includes(c.id))
        )
        const base = {
            id: p.id,
            method: 'finite-observation',
            semanticVersion: 'ton-snapshot-v1',
            artifact: e.artifact,
            assumptions: [...e.assumptions, 'trusted decoder'],
            limits: ['selected local transactions only'],
            property: p,
            observed: 0,
            codeHashes: cases.map((c) => c.account.code.hash)
        }
        if (p.selected === false || !cases.length) return { ...base, outcome: 'NOT_CHECKED' }
        let missing: string | undefined
        for (const c of cases) {
            const messages = p.scope.messages ?? c.messages.map((_, i) => i + 1)
            for (const step of messages) {
                const row = e.coverage[c.id]?.observations[step - 1]
                const where = c.id + ' message ' + step
                if (row?.step !== step) {
                    missing ??= where
                    continue
                }
                const applies = holds(lookup(row, p.precondition.path), p.precondition)
                if (applies === undefined) missing ??= where + ' ' + p.precondition.path
                if (!applies) continue
                const actual = lookup(row, p.assertion.path)
                const satisfied = holds(actual, p.assertion)
                if (satisfied === undefined) {
                    missing ??= where + ' ' + p.assertion.path
                    continue
                }
                base.observed++
                if (satisfied) continue
                if (p.diagnostic)
                    return { ...base, outcome: 'WARNING', stoppingPoint: where + ' ' + p.assertion.path }
                return {
                    ...base,
                    outcome: 'COUNTEREXAMPLE',
                    counterexample: {
                        case: c.id,
                        message: step,
                        path: p.assertion.path,
                        expected: p.assertion.value,
                        actual,
                        transaction: row.transaction,
                        lt: row.lt,
                        input: c.messages[step - 1],
                        request: row.request,
                        replay: e.replays[c.id]
                    }
                }
            }
        }
        return {
            ...base,
            outcome: 'UNKNOWN',
            stoppingPoint:
                e.interrupted ??
                missing ??
                (base.observed
                    ? 'Finite observations do not establish the universal claim'
                    : 'No admissible observation')
        }
    })
}

// A rule theorem has its own scope. It cannot discharge a manifest assertion
export function ruleProperty(checked: NonNullable<ReturnType<typeof ruleEvidence>>) {
    const id = 'rule.' + checked.definition
    if (checked.connection === 'unknown')
        return {
            id,
            outcome: 'UNKNOWN',
            method: 'direct-adapter',
            semanticVersion: 'rattle-rule-v1',
            artifact: checked.executable,
            assumptions: [],
            limits: ['direct adapters only'],
            stoppingPoint: checked.reason
        }
    return {
        id,
        outcome: 'PROVED',
        method: 'AnTT',
        semanticVersion: 'rattle-rule-v1',
        artifact: checked.inputs.rule,
        assumptions: checked.trusted,
        limits: ['Rattle library contract only'],
        theorem: checked.assertion,
        evidence: checked
    }
}
