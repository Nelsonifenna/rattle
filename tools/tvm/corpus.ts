import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { digest, requireEvidence } from './lib/data.ts'
import { request } from './lib/profile.ts'
import { compare, type Capture } from './lib/references.ts'
import { referenceTools, runReferences } from './lib/sources.ts'
import { vectors, checkVectors, type Corpus } from './lib/vectors.ts'

const { values } = parseArgs({
    options: {
        sources: { type: 'string' },
        output: { type: 'string' },
        'fift-sha256': { type: 'string' }
    }
})
if (!values.sources || !values.output) throw new Error('Provide --sources DIR and a new --output FILE')
const tools = referenceTools(resolve(values.sources), values['fift-sha256'])
const captures: Record<string, Capture> = {}
const corpus: Corpus = {
    schema: 'tvm.captures.v1',
    binaries: tools.paths,
    adapterSha256: digest(tools.adapter),
    captures
}
const failures: string[] = []
for (const vector of vectors) {
    const { input } = request(JSON.stringify(vector.request))
    const record = runReferences(tools, input)
    captures[vector.id] = record
    try {
        if (compare(input, record, vector.expected).comparison !== 'matched') failures.push(vector.id)
    } catch {
        failures.push(vector.id)
    }
}
writeFileSync(values.output, JSON.stringify(corpus, null, 2) + '\n', { flag: 'wx' })
requireEvidence(!failures.length, 'Failed vectors ' + failures.join(', '))
if (!values['fift-sha256']) checkVectors(corpus)
console.log(
    JSON.stringify({
        vectors: vectors.length,
        sha256: digest(values.output),
        comparison: 'matched',
        proof: 'not-run'
    })
)
