import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseUnique } from '../../tolk/src/json.ts'

export const root = resolve(import.meta.dirname, '../../..')
export const model = join(root, 'tvm-model')
export const fixtures = join(model, 'fixtures/cp0-arith-v1')
export const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
export const digest = (file: string) => hash(readFileSync(file))

export class Failure extends Error {
    status: 2 | 4 | 5
    code: string
    constructor(status: 2 | 4 | 5, code: string, message: string) {
        super(message)
        this.status = status
        this.code = code
    }
}
export function requireEvidence(condition: unknown, detail: string): asserts condition {
    if (!condition) throw new Failure(5, 'INCOMPLETE_EVIDENCE', detail)
}

export function parse(bytes: Buffer | string) {
    const text = typeof bytes === 'string' ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const result = parseUnique(text)
    // Keep number spelling checks outside strings, including escaped quotes
    const tokens = text.replace(/"(?:[^"\\]|\\.)*"/g, '""').match(/-?[0-9][0-9.eE+-]*/g) ?? []
    if (tokens.some((n) => !Number.isSafeInteger(Number(n)) || String(Number(n)) !== n))
        throw new Error('Expected canonical integer tokens')
    return result
}
export function read<T>(path: string): T {
    return parse(readFileSync(path)) as T
}
export function canonical(value: unknown): string {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
    if (value && typeof value === 'object')
        return (
            '{' +
            Object.entries(value)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
                .join(',') +
            '}'
        )
    return JSON.stringify(value)
}
export const identity = (value: unknown) => hash(canonical(value))
