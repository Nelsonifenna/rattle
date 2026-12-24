import { join } from 'node:path'
import { fixtures, model, digest, read, requireEvidence, identity } from './data.ts'
import { request, type Instruction } from './profile.ts'
import { type Capture, type Vector, compare } from './references.ts'
import { lock } from './sources.ts'

export const vectors = read<Vector[]>(join(fixtures, 'vectors.json'))
export const captureFile = join(fixtures, 'captures.json')
export type Corpus = {
    schema: 'tvm.captures.v1'
    binaries: { lean: string; lake: string; fift: string }
    adapterSha256: string
    captures: Record<string, Capture>
}
export function checkVectors(data: Corpus) {
    requireEvidence(
        data.schema === 'tvm.captures.v1' &&
            data.adapterSha256 === digest(join(model, 'reference/lean/Runner.lean')),
        'Lean adapter has changed'
    )
    requireEvidence(
        data.binaries.lean === lock.lean.leanSha256 &&
            data.binaries.lake === lock.lean.lakeSha256 &&
            data.binaries.fift === lock.fift.referenceBuildSha256,
        'Capture binary mismatch'
    )
    requireEvidence(
        vectors.length === 24 && Object.keys(data.captures).length === vectors.length,
        'Vector count'
    )
    requireEvidence(
        identity(read(join(fixtures, 'add42.json'))) === identity(vectors[0].request),
        'V01 request'
    )
    const covered = new Map<string, { positive: string[]; controls: string[] }>()
    for (const [i, v] of vectors.entries()) {
        requireEvidence(v.id === 'V' + String(i + 1).padStart(2, '0'), 'Vector order')
        const { input, decoded } = request(JSON.stringify(v.request))
        const run = data.captures[v.id]
        requireEvidence(
            run && compare(input, run, v.expected).comparison === 'matched',
            'Reference mismatch for ' + v.id
        )
        record(covered, v, decoded)
    }
    return covered
}

function record(
    map: Map<string, { positive: string[]; controls: string[] }>,
    vector: Vector,
    instructions: Instruction[]
) {
    for (const id of new Set(instructions.map((i) => i.id))) {
        const row = map.get(id) ?? { positive: [], controls: [] }
        const ids = vector.expected.exitCode === 0 ? row.positive : row.controls
        ids.push(vector.id)
        map.set(id, row)
    }
}
