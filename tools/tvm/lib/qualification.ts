import { Ajv2020 } from 'ajv/dist/2020.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { batchReport, batchRoots } from './batch.ts'
import { CheckFailure } from './consumer.ts'
import { checkControls, expectedControls } from './controls.ts'
import { Failure, identity, model, parse, read, requireEvidence } from './data.ts'
import { checkInventory } from './inventory.ts'
import { checkCase, corpus, Divergence, mixedFile } from './mixed.ts'
import type { Checkers } from './proof.ts'
import { profile, type Request } from './profile.ts'
import { captureAll, readReferences, type References } from './reference-set.ts'
import { lock } from './sources.ts'

export const requiredIds = [
    'PUSHINT_4',
    'PUSHINT_8',
    'PUSHNAN',
    'ADD',
    'QADD',
    'SUB',
    'NEGATE',
    'MUL',
    'MULDIV',
    'MULDIVC',
    'DUP',
    'SWAP'
]
const deps = {
    P01: [],
    P02: ['P01'],
    P03: [],
    P04: ['P03'],
    P05: ['P02', 'P03', 'P04'],
    P06: ['P05'],
    P07: ['P01', 'P05', 'P06'],
    P08: ['P06', 'P07'],
    P09: ['P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08']
}
export const claims = Object.entries(deps).map(([id, dependsOn]) => ({
    id,
    dependsOn,
    roots: batchRoots.filter((root) => {
        const module = root.split('.')[1]
        if (module === 'Moves') return id === 'P05'
        if (module === 'Published' || module === 'Batch') return id === 'P09'
        return module === id
    })
}))

export const limitations = [
    '12 of 919 CP0 instructions at global version 19',
    'one ordinary unreferenced byte-aligned code cell',
    'Fift observes projected cell hashes and no commit flag',
    'no equivalence theorem for Tolk, Lean or TON C++',
    'getter and message profiles remain unqualified'
]

type ProofIndex = {
    schema: 'tvm.qualification.v1'
    roots: string[]
    generatedSha256: string
    adapterSha256: string
    resultsSha256: string
    cases: { case: string; requestSha256: string; traceSha256: string; observationSha256: string }[]
    proof: 'checked'
    coreRecheck: 'checked'
    comparison: 'matched'
    replay: 'matched'
}
export type Artifacts = {
    proof: ProofIndex
    references: References
    controls: ReturnType<typeof checkControls>
}
const schema = (name: string) => read<object>(join(model, 'schemas', name + '.schema.json'))
const ajv = new Ajv2020()
const proofSchema = ajv.compile<ProofIndex>(schema('qualification'))
const controlsSchema = ajv.compile<Artifacts['controls']>(schema('controls'))

// Re-derive the exact ordered manifest and both sets of saved
// observations. A successful decode alone is insufficient for coverage.
export function suite(sources?: string) {
    const inventory = checkInventory(sources)
    const { cases, report } = corpus(
        readFileSync(mixedFile),
        lock.evidence['fixtures/cp0-arith-v1/mixed-captures.json'],
        lock.fift.mixedBuildSha256
    )
    requireEvidence(
        inventory.all.ids === 919 &&
            inventory.all.checked === 12 &&
            ['ids', 'decoded', 'stepRules', 'modelled', 'compared', 'checked', 'positive', 'controls'].every(
                (key) => inventory.profile[key as keyof typeof inventory.profile] === 12
            ) &&
            inventory.profile.encodings === 282 &&
            inventory.profile.untested === 0 &&
            identity(Object.keys(profile.instructions).sort()) === identity([...requiredIds].sort()) &&
            report.vectors === 24 &&
            report.mixed === 256 &&
            new Set(cases.map((q) => q.case)).size === 280,
        'Incomplete arithmetic profile'
    )
    return { cases, resultsSha256: report.resultsSha256 }
}

function compareRequired(input: Request, record: References['runs'][number]) {
    try {
        return checkCase(input, record)
    } catch (error) {
        if (error instanceof Divergence) throw error
        throw new Failure(5, 'INCOMPLETE_EVIDENCE', input.case + ': ' + String(error))
    }
}

export function inspectRuns(inputs: Request[], references: References, expected: string, fift?: string) {
    const refs = readReferences(references, inputs, fift)
    requireEvidence(refs.origin === 'fresh', 'Qualification requires fresh Lean and Fift captures')
    const results = inputs.map((input, i) => compareRequired(input, refs.runs[i]))
    requireEvidence(identity(results) === expected, 'Fresh observations differ from the frozen corpus')
    const executed = new Map<string, Set<string>>()
    for (const result of results) {
        for (const e of result.trace.events) {
            if (!e.instruction || BigInt(e.gasAfter) < 0n) continue
            const { id, bits } = e.instruction
            const variants = executed.get(id) ?? new Set<string>()
            variants.add(bits)
            executed.set(id, variants)
        }
    }
    for (const id of requiredIds) {
        const expectedCount = id === 'PUSHINT_4' ? 16 : id === 'PUSHINT_8' ? 256 : 1
        requireEvidence(executed.get(id)?.size === expectedCount, 'Missing executed encoding for ' + id)
    }
    return results.map(({ trace, outcome }, i) => ({
        case: inputs[i].case,
        requestSha256: identity(inputs[i]),
        traceSha256: identity(trace),
        observationSha256: identity(outcome)
    }))
}

export function readArtifacts(
    proof: unknown,
    references: unknown,
    controls: unknown,
    inputs: Request[],
    fift?: string
): Artifacts {
    requireEvidence(proofSchema(proof) && controlsSchema(controls), 'Malformed qualification evidence')
    requireEvidence(identity(proof.roots) === identity(batchRoots), 'Wrong qualification roots')
    requireEvidence(identity(controls) === identity(expectedControls()), 'Wrong negative control evidence')
    const refs = readReferences(references, inputs, fift)
    requireEvidence(refs.origin === 'fresh', 'Missing fresh reference evidence')
    const regenerated = batchReport(inputs)
    requireEvidence(
        proof.generatedSha256 === regenerated.generatedSha256 &&
            proof.adapterSha256 === regenerated.adapterSha256,
        'Changed generated proof terms or adapter'
    )
    return { proof, references: refs, controls }
}

type Input = { tools: Checkers; fift?: string } & ({ sources: string } | { saved: References })

// The producer and consumer always start in an isolated project with an
// empty cache. Verification reuses only raw captures and runs all proof
// obligations and deliberate refusals again.
export function qualify(input: Input): Artifacts {
    const { tools, fift } = input
    const { cases, resultsSha256 } = suite('sources' in input ? input.sources : undefined)
    const references =
        'saved' in input ? input.saved : captureAll(cases, input.sources, fift, compareRequired)
    const runs = inspectRuns(cases, references, resultsSha256, fift)
    const checked = batchReport(cases, tools)
    requireEvidence(
        checked.proof === 'checked' &&
            checked.coreRecheck === 'checked' &&
            identity(checked.roots) === identity(batchRoots),
        'Missing joint proof'
    )
    const controls = checkControls(tools)
    const replay = parse(JSON.stringify(references))
    const repeated = inspectRuns(cases, readReferences(replay, cases, fift), resultsSha256, fift)
    requireEvidence(identity(runs) === identity(repeated), 'Offline reference replay disagrees')
    const proof: ProofIndex = {
        schema: 'tvm.qualification.v1',
        roots: checked.roots,
        adapterSha256: checked.adapterSha256,
        generatedSha256: checked.generatedSha256,
        resultsSha256,
        cases: runs,
        proof: 'checked',
        coreRecheck: 'checked',
        comparison: 'matched',
        replay: 'matched'
    }
    return readArtifacts(proof, references, controls, cases, fift)
}

// The parent measures this complete process tree. This worker has no
// receipt writer and receives no commands or paths from saved artifacts.
if (import.meta.main) {
    try {
        const [checker, core, sources, fift] = process.argv.slice(2)
        requireEvidence(checker && core && sources, 'Missing qualification inputs')
        const result = qualify({ tools: { checker, core }, sources, fift: fift || undefined })
        console.log(JSON.stringify(result))
    } catch (error) {
        const status = error instanceof CheckFailure || error instanceof Failure ? error.status : 5
        console.log(
            JSON.stringify({
                status,
                message: String(error),
                ...(error instanceof Divergence
                    ? { input: error.input, prefix: error.prefix, firstDifference: error.firstDifference }
                    : {})
            })
        )
        process.exitCode = status
    }
}
