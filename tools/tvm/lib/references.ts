import { Ajv2020 } from 'ajv/dist/2020.js'
import { join } from 'node:path'
import { readFift } from '../../../tvm-model/reference/fift/read.ts'
import { canonical, hash, identity, model, parse, read, requireEvidence } from './data.ts'
import { fits, type Request, type StackItem } from './profile.ts'

type Projected = { exitCode: number; gasConsumed: string; stack: StackItem[] }
type Empty = { bits: ''; refs: [] }
export type Observation = Projected & {
    schema: 'tvm.observation.v1'
    kind: 'halt'
    vmRaw: number
    gasRemaining: string
    liveC4: Empty
    liveC5: Empty
    committed: boolean
    committedState: { c4: Empty; c5: Empty } | null
}
export type ProcessRecord = {
    status: number | null
    signal: string | null
    stdout: string
    stderr: string
    error?: string
}
export type Capture = { inputSha256: string; lean: ProcessRecord; fift: ProcessRecord }
export type Vector = { id: string; request: Request; expected: Projected }
const check = new Ajv2020().compile<Observation>(read<object>(join(model, 'schemas/observation.schema.json')))
const emptyHash = hash(Buffer.from([0, 0]))

export function readLean(input: Request, stdout: string) {
    const result = parse(stdout)
    requireEvidence(result && typeof result === 'object' && 'steps' in result, 'Missing Lean step count')
    requireEvidence(
        typeof result.steps === 'number' && result.steps > 0 && result.steps <= input.fuel,
        'Invalid Lean step count'
    )
    requireEvidence(
        'observation' in result && Object.keys(result).length === 2,
        'Lean stopped before a complete halt'
    )
    const o = result.observation
    requireEvidence(check(o), 'Malformed Lean observation')
    requireEvidence(o.vmRaw === -1 - o.exitCode, 'Inconsistent Lean exit')
    requireEvidence(
        BigInt(o.gasRemaining) + BigInt(o.gasConsumed) === BigInt(input.gasLimit),
        'Inconsistent Lean gas'
    )
    for (const v of o.stack) if ('int' in v) requireEvidence(fits(BigInt(v.int)), 'Invalid Lean integer')
    return { steps: result.steps, observation: o }
}

function same(expected: unknown, actual: unknown) {
    return canonical(expected) === canonical(actual)
}

export function compare(input: Request, capture: Capture, expected?: Projected) {
    requireEvidence(identity(input) === capture.inputSha256, 'Capture refers to a different request')
    for (const name of ['lean', 'fift'] as const) {
        const record = capture[name]
        requireEvidence(
            record?.status === 0 &&
                record.signal === null &&
                record.error === undefined &&
                typeof record.stdout === 'string' &&
                typeof record.stderr === 'string',
            name + ' did not complete' + (record?.error ? ' (' + record.error + ')' : '')
        )
    }
    const lean = readLean(input, capture.lean.stdout)
    const fift = readFift(capture.fift.stdout)
    const o = lean.observation
    const differences: { path: string; expected: unknown; actual: unknown; source: string }[] = []
    function field(path: string, a: unknown, b: unknown, source = 'fift') {
        if (!same(a, b)) differences.push({ path, expected: a, actual: b, source })
    }
    const peers: [string, Projected][] = [['fift', fift]]
    if (expected) peers.push(['fixture', expected])
    for (const [source, other] of peers) field('/exitCode', o.exitCode, other.exitCode, source)
    for (const [source, other] of peers) field('/stack/length', o.stack.length, other.stack.length, source)
    for (let i = 0; i < o.stack.length; i++) {
        for (const [source, other] of peers)
            if (i < other.stack.length) field('/stack/' + i, o.stack[i], other.stack[i], source)
    }
    for (const [source, other] of peers) field('/gasConsumed', o.gasConsumed, other.gasConsumed, source)
    field('/committed', o.exitCode === 0, o.committed, 'lean')
    // The closed arithmetic profile only admits empty ordinary c4 and c5
    field('/c4Hash', emptyHash, fift.c4Hash)
    field('/c5Hash', emptyHash, fift.c5Hash)
    return {
        comparison: differences.length ? 'mismatch' : 'matched',
        firstDifference: differences[0] ?? null,
        lean,
        fift
    }
}
