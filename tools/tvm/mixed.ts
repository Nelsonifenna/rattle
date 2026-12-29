import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { batchReport } from './lib/batch.ts'
import { CheckFailure } from './lib/consumer.ts'
import { Failure, hash } from './lib/data.ts'
import { capture, corpus, Divergence, mixedFile } from './lib/mixed.ts'
import { lock } from './lib/sources.ts'

const scope = 'cp0-arith-v1 P01 through P09 and 280 byte-indexed program results'
function usage(): never {
    throw new Failure(
        2,
        'USAGE',
        'Use capture --sources DIR --output NEW [--fift-sha256 HEX], replay or check --antt FILE --core FILE. For a local capture add --captures FILE --captures-sha256 HEX --fift-sha256 HEX to replay or check'
    )
}

function args() {
    try {
        return parseArgs({
            allowPositionals: true,
            tokens: true,
            options: {
                sources: { type: 'string' },
                output: { type: 'string' },
                captures: { type: 'string' },
                'captures-sha256': { type: 'string' },
                'fift-sha256': { type: 'string' },
                antt: { type: 'string' },
                core: { type: 'string' },
                json: { type: 'boolean' }
            }
        })
    } catch {
        return usage()
    }
}

function main() {
    if (process.versions.node.split('.')[0] !== '24')
        throw new Failure(5, 'NODE_VERSION', 'Expected Node.js 24')
    const { values, positionals, tokens } = args()
    const flags = tokens.filter((t) => t.kind === 'option').map((t) => t.name)
    const [mode] = positionals
    const { sources, output, captures, antt, core } = values
    const fift = values['fift-sha256'],
        pin = values['captures-sha256']
    if (
        positionals.length !== 1 ||
        new Set(flags).size !== flags.length ||
        Object.values(values).includes('') ||
        [fift, pin].some((s) => s !== undefined && !/^[a-f0-9]{64}$/.test(s))
    )
        return usage()
    if (mode === 'capture') {
        if (!sources || !output || captures || pin || antt || core) return usage()
        const raw = capture(sources, output, fift)
        const { report } = corpus(raw, hash(raw), fift ?? lock.fift.referenceBuildSha256)
        return { ...report, output, proof: 'not-run', coreRecheck: 'not-run' }
    }
    if (sources || output || Boolean(captures) !== Boolean(pin) || Boolean(captures) !== Boolean(fift))
        return usage()
    if (mode === 'check' ? !antt || !core : mode !== 'replay' || antt || core) return usage()
    const raw = readFileSync(captures ?? mixedFile)
    const { cases, report } = corpus(
        raw,
        pin ?? lock.evidence['fixtures/cp0-arith-v1/mixed-captures.json'],
        fift ?? lock.fift.mixedBuildSha256
    )
    return { ...report, ...batchReport(cases, antt && core ? { checker: antt, core } : undefined) }
}

try {
    console.log(JSON.stringify({ scope, status: 0, ...main() }))
} catch (e) {
    const status = e instanceof Failure || e instanceof CheckFailure ? e.status : 5
    const phase = e instanceof CheckFailure ? e.phase : undefined
    const verdict = status === 3 ? 'rejected' : 'inconclusive'
    process.exitCode = status
    console.log(
        JSON.stringify({
            scope,
            status,
            code: e instanceof Failure ? e.code : status === 3 ? 'BATCH_REJECTED' : 'INCOMPLETE_EVIDENCE',
            proof: phase === 'consumer' ? verdict : phase === 'core' ? 'inconclusive' : 'not-run',
            coreRecheck: phase === 'core' ? verdict : 'not-run',
            comparison: e instanceof Divergence ? 'mismatch' : phase ? 'matched' : 'incomplete',
            ...(e instanceof Divergence
                ? { input: e.input, prefix: e.prefix, firstDifference: e.firstDifference }
                : {}),
            message: String(e)
        })
    )
}
