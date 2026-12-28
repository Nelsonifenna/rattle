import { Ajv2020 } from 'ajv/dist/2020.js'
import { join, resolve } from 'node:path'
import { canonical, digest, identity, model, read, requireEvidence } from './data.ts'
import { checkCase, Divergence, mixedFile, programs } from './mixed.ts'
import type { Request } from './profile.ts'
import type { Capture } from './references.ts'
import { lock, referenceTools, runReferences } from './sources.ts'
import { captureFile, type Corpus, vectors } from './vectors.ts'

export type References = {
    schema: 'tvm.references.v1'
    origin: 'pinned' | 'fresh'
    binaries: Corpus['binaries']
    adapterSha256: string
    runs: Capture[]
}

const schema = (name: string) => read<object>(join(model, 'schemas', name + '.schema.json'))
const ajv = new Ajv2020().addSchema(schema('capture'), 'capture.schema.json')
const valid = ajv.compile<References>(schema('references'))

// A recorded runner invocation belongs to one exact request, including
// the case name, fuel and gas limit. Never reuse an equivalent payload.
export function pinned(input: Request): References | undefined {
    const id = vectors.find((v) => identity(v.request) === identity(input))?.id
    const name = id ?? programs().find((q) => identity(q) === identity(input))?.case
    if (!name) return
    const { binaries, adapterSha256, captures } = read<Corpus>(id ? captureFile : mixedFile)
    return { schema: 'tvm.references.v1', origin: 'pinned', binaries, adapterSha256, runs: [captures[name]] }
}

export function captureAll(
    inputs: Request[],
    sources: string,
    fift?: string,
    validate?: (input: Request, record: Capture) => void
): References {
    const dir = resolve(sources)
    const tools = referenceTools(dir, fift)
    const adapterSha256 = digest(tools.adapter)
    const runs = inputs.map((input) => {
        const record = runReferences(tools, input)
        validate?.(input, record)
        return record
    })
    const after = referenceTools(dir, fift)
    requireEvidence(
        canonical(after.paths) === canonical(tools.paths) && digest(tools.adapter) === adapterSha256,
        'Reference tools changed during capture'
    )
    return { schema: 'tvm.references.v1', origin: 'fresh', binaries: tools.paths, adapterSha256, runs }
}

export function readReferences(value: unknown, inputs: Request[], fift?: string): References {
    requireEvidence(valid(value) && value.runs.length === inputs.length, 'Incomplete reference set')
    requireEvidence(
        value.adapterSha256 === digest(join(model, 'reference/lean/Runner.lean')) &&
            value.binaries.lean === lock.lean.leanSha256 &&
            value.binaries.lake === lock.lean.lakeSha256,
        'Reference tool identity'
    )
    if (value.origin === 'pinned') {
        requireEvidence(
            inputs.length === 1 && canonical(value) === canonical(pinned(inputs[0])),
            'Changed pinned capture'
        )
        requireEvidence(fift === undefined || value.binaries.fift === fift, 'Unexpected Fift binary')
    } else {
        requireEvidence(
            value.binaries.fift === (fift ?? lock.fift.referenceBuildSha256),
            'Unexpected Fift binary'
        )
    }
    for (const [i, input] of inputs.entries())
        requireEvidence(identity(input) === value.runs[i].inputSha256, 'Misbound reference for ' + input.case)
    return value
}

export const runnerFields = {
    lean: {
        version: lock.lean.version,
        fields: [
            'exitCode',
            'stack',
            'gasConsumed',
            'committed',
            'liveC4',
            'liveC5',
            'committedState',
            'vmRaw',
            'gasRemaining',
            'steps'
        ]
    },
    fift: {
        version: lock.fift.globalVersion,
        mode: lock.fift.mode,
        fields: ['exitCode', 'stack', 'gasConsumed', 'c4Hash', 'c5Hash'],
        unobserved: ['committed', 'committedState', 'liveC4', 'liveC5', 'vmRaw', 'gasRemaining', 'steps']
    }
}

export function compareOne(input: Request, refs?: References) {
    if (!refs) return { comparison: 'not-run', runners: null, firstDifference: null }
    try {
        checkCase(input, refs.runs[0])
        return { comparison: 'matched', runners: runnerFields, firstDifference: null }
    } catch (e) {
        if (e instanceof Divergence) {
            const { path, source, expected, actual } = e.firstDifference as {
                path: string
                source: string
                expected: unknown
                actual: unknown
            }
            return {
                comparison: 'mismatch',
                runners: runnerFields,
                firstDifference: { path, source, expected: canonical(expected), actual: canonical(actual) }
            }
        }
        return { comparison: 'incomplete', runners: runnerFields, firstDifference: null }
    }
}
