import { Ajv2020 } from 'ajv/dist/2020.js'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
    Failure,
    canonical,
    digest,
    fixtures,
    hash,
    identity,
    model,
    parse,
    read,
    requireEvidence
} from './data.ts'
import { generate, manifestBytes } from './generator.ts'
import { request, type Request } from './profile.ts'
import { compare, type Capture } from './references.ts'
import { run } from './run.ts'
import { checkEvidence, lock, referenceTools, runReferences } from './sources.ts'
import { captureFile, checkVectors, vectors, type Corpus } from './vectors.ts'

const schema = (name: string) => read<object>(join(model, 'schemas', name + '.schema.json'))
const ajv = new Ajv2020()
ajv.addSchema(schema('request'), 'request.schema.json')
ajv.addSchema(schema('capture'), 'capture.schema.json')
const manifest = ajv.compile<ReturnType<typeof generate>>(schema('mixed'))
const captures = ajv.compile<Corpus>(schema('mixed-captures'))
export const mixedFile = join(fixtures, 'mixed-captures.json')

// A new digest alone cannot change the permutation, case order or bytes.
export function programs(raw = readFileSync(join(fixtures, 'mixed.json'))) {
    const value = parse(raw)
    requireEvidence(
        manifest(value) && raw.equals(manifestBytes()),
        'Mixed manifest differs from the frozen generator'
    )
    for (const input of value.programs) request(JSON.stringify(input))
    return value.programs
}

export function capture(sources: string, output: string, fift?: string) {
    const inputs = programs()
    const tools = referenceTools(resolve(sources), fift)
    const data: Corpus = {
        schema: 'tvm.captures.v1',
        binaries: tools.paths,
        adapterSha256: digest(tools.adapter),
        captures: {}
    }
    for (const q of inputs) data.captures[q.case] = runReferences(tools, q)
    // Keep failed executions too, before parsing or comparing either runner.
    const raw = Buffer.from(JSON.stringify(data, null, 2) + '\n')
    writeFileSync(output, raw, { flag: 'wx' })
    return raw
}

export class Divergence extends Failure {
    input: Request
    prefix: ReturnType<typeof run>['trace']['events']
    firstDifference: unknown
    constructor(input: Request, prefix: Divergence['prefix'], difference: unknown) {
        super(4, 'REFERENCE_MISMATCH', 'Different final observations for ' + input.case)
        this.input = input
        this.prefix = prefix
        this.firstDifference = difference
    }
}

export function checkCase(q: Request, record: Capture) {
    const { input, trace, outcome, steps } = run(JSON.stringify(q))
    requireEvidence(outcome.kind === 'halt', 'Unexpected cutoff for ' + q.case)
    const { lean, firstDifference } = compare(input, record, outcome)
    // These two runners expose final observations. The prefix belongs to
    // the local run and cannot locate an earlier difference in a runner.
    if (firstDifference)
        throw new Divergence(input, trace.events, {
            ...firstDifference,
            source: firstDifference.source === 'fixture' ? 'candidate' : firstDifference.source
        })
    for (const key of ['committed', 'liveC4', 'liveC5', 'committedState', 'vmRaw', 'gasRemaining'] as const) {
        if (canonical(lean.observation[key]) !== canonical(outcome[key]))
            throw new Divergence(input, trace.events, {
                path: '/' + key,
                source: 'candidate',
                expected: lean.observation[key],
                actual: outcome[key]
            })
    }
    if (steps !== lean.steps)
        throw new Divergence(input, trace.events, {
            path: '/steps',
            source: 'candidate',
            expected: lean.steps,
            actual: steps
        })
    return { outcome, steps, trace }
}

export function replayMixed(raw: Buffer, pin: string, fift: string) {
    requireEvidence(hash(raw) === pin, 'Wrong mixed capture digest')
    const data = parse(raw)
    requireEvidence(captures(data), 'Invalid mixed capture schema')
    requireEvidence(
        data.adapterSha256 === digest(join(model, 'reference/lean/Runner.lean')) &&
            data.binaries.lean === lock.lean.leanSha256 &&
            data.binaries.lake === lock.lean.lakeSha256 &&
            data.binaries.fift === fift,
        'Mixed runner identity'
    )
    const inputs = programs()
    const results = inputs.map((q) => {
        const record = data.captures[q.case]
        requireEvidence(record, 'Missing capture for ' + q.case)
        return checkCase(q, record)
    })
    return { inputs, results }
}

export function corpus(raw: Buffer, pin: string, fift: string) {
    checkEvidence()
    const baseline = read<Corpus>(captureFile)
    checkVectors(baseline)
    const base = vectors.map((v) => checkCase(v.request, baseline.captures[v.id]))
    const { inputs, results } = replayMixed(raw, pin, fift)
    const cases = [...vectors.map((v) => v.request), ...inputs]
    const exits: Record<string, number> = {}
    for (const { outcome } of results) exits[outcome.exitCode] = (exits[outcome.exitCode] ?? 0) + 1
    return {
        cases,
        report: {
            vectors: base.length,
            mixed: inputs.length,
            mixedExits: exits,
            comparison: 'matched',
            capturesSha256: pin,
            manifestSha256: hash(manifestBytes()),
            resultsSha256: identity([...base, ...results]),
            fiftSha256: fift
        }
    }
}
