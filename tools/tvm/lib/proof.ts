import { Ajv2020 } from 'ajv/dist/2020.js'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { checkProject, CheckFailure, sources, stage } from './consumer.ts'
import { conclusion, conclusionType } from './conclusion.ts'
import { digest, Failure, identity, model, parse, read, requireEvidence } from './data.ts'
import { openBundle, publish } from './files.ts'
import { checkRunStatements, runRoots } from './obligations.ts'
import { profile } from './profile.ts'
import { captureAll, compareOne, pinned, readReferences, type References } from './reference-set.ts'
import type { Observation } from './references.ts'
import { derivation, inspect, modules, ruleAdapter, ruleSchema } from './rules.ts'
import { run } from './run.ts'
import { checkEvidence, lock } from './sources.ts'

export type Checkers = { checker: string; core: string }
type Verdict = 'checked' | 'rejected' | 'inconclusive' | 'not-run'
type Judgment = {
    checkerSha256: string | null
    coreCheckerSha256: string | null
    proof: Verdict
    coreRecheck: Verdict
}
export const assumptions = [
    'AnTT kernels and native nat',
    'reviewed std and native mounts',
    'literal binding and trace projection',
    'oracle60-v1 with no host calls'
]
const schema = (name: string) => read<object>(join(model, 'schemas', name + '.schema.json'))
const ajv = new Ajv2020()
const proofSchema = ajv.compile<Judgment>(schema('proof'))
const reportSchema = ajv.compile<{ referenceFailure?: 'FRESH_CAPTURE_FAILED' }>(schema('report'))
ajv.addSchema(schema('observation'), 'observation.schema.json')
const observationSchema = ajv.compile<Observation>({ $ref: 'observation.schema.json' })
const traceSchema = ajv.compile(schema('trace'))
const stopSchema = ajv.compile(schema('stop'))
const environment = read<object>(join(model, 'profiles/oracle60-v1.json'))
const expectedRoot = 'TvmConsumer.Outcome.checked'
const adapter = [
    ...ruleAdapter,
    ruleSchema,
    'tools/tvm/cli.ts',
    'tools/tvm/lib/conclusion.ts',
    'tools/tvm/lib/files.ts',
    'tools/tvm/lib/proof.ts',
    'tools/tvm/lib/reference-set.ts',
    'tools/tvm/lib/mixed.ts',
    'tools/tvm/lib/generator.ts',
    ...['index', 'proof', 'report', 'trace', 'stop', 'references', 'capture'].map(
        (n) => 'tvm-model/schemas/' + n + '.schema.json'
    )
]

function prepare(candidate: ReturnType<typeof run>) {
    const { input, trace, outcome } = candidate
    requireEvidence(
        traceSchema(trace) && (outcome.kind === 'halt' ? observationSchema(outcome) : stopSchema(outcome)),
        'Invalid proposed trace or observation'
    )
    const { generated, witness } = derivation(Buffer.from(JSON.stringify(input)))
    const terms = { ...generated, Outcome: conclusion(candidate) }
    const { files, hashes } = sources(adapter)
    const roots = [...witness.roots, ...runRoots, expectedRoot]
    const statement = {
        schema: 'tvm.proof.v1',
        profile: input.profile,
        requestSha256: identity(input),
        traceSha256: identity(trace),
        outcomeSha256: identity(outcome),
        ...hashes,
        generatedSha256: identity(terms),
        roots
    }
    function check(tools: Checkers) {
        return stage(files, terms, (dir, audit) =>
            checkProject(
                dir,
                audit,
                tools.checker,
                tools.core,
                [...modules, 'P06', 'P07', 'P08', 'P09', 'Published', 'Outcome'],
                roots,
                (types, output) => {
                    inspect(types, witness)
                    checkRunStatements(types, output)
                    if (types.get(expectedRoot) !== conclusionType(input))
                        throw new CheckFailure('core', 3, 'Wrong byte-indexed conclusion')
                }
            )
        )
    }
    return { statement, check }
}

function judge(
    prepared: ReturnType<typeof prepare>,
    tools: Checkers
): { judgment: Judgment; message?: string } {
    let checkerSha256 = null,
        coreCheckerSha256 = null
    try {
        checkerSha256 = digest(tools.checker)
        coreCheckerSha256 = digest(tools.core)
        const hashes = prepared.check(tools)
        requireEvidence(
            checkerSha256 === hashes.checkerSha256 && coreCheckerSha256 === hashes.coreCheckerSha256,
            'Checker identity changed'
        )
        return { judgment: { ...hashes, proof: 'checked', coreRecheck: 'checked' } }
    } catch (error) {
        const refused = error instanceof CheckFailure && error.status === 3
        const core = error instanceof CheckFailure && error.phase === 'core'
        const verdict = refused ? 'rejected' : 'inconclusive'
        return {
            judgment: {
                checkerSha256,
                coreCheckerSha256,
                proof: core ? 'inconclusive' : verdict,
                coreRecheck: core ? verdict : 'not-run'
            },
            message: String(error)
        }
    }
}

function evidence(
    candidate: ReturnType<typeof run>,
    prepared: ReturnType<typeof prepare>,
    judgment: Judgment,
    refs?: References,
    captureFailed = false
) {
    const { input, trace, steps, outcome } = candidate
    const halted = outcome.kind === 'halt'
    const proof = { ...prepared.statement, ...judgment }
    // A locked pair can still accompany the request, but cannot stand in
    // for an explicitly requested fresh comparison.
    requireEvidence(!captureFailed || (halted && refs?.origin !== 'fresh'), 'Unexpected capture failure')
    const comparison = captureFailed
        ? {
              comparison: 'incomplete',
              referenceFailure: 'FRESH_CAPTURE_FAILED' as const,
              runners: null,
              firstDifference: null
          }
        : compareOne(input, refs)
    const checked = proof.proof === 'checked' && proof.coreRecheck === 'checked'
    const rejected = proof.proof === 'rejected' || proof.coreRecheck === 'rejected'
    const status = !halted
        ? 5
        : rejected
          ? 3
          : !checked
            ? 5
            : comparison.comparison === 'mismatch'
              ? 4
              : comparison.comparison === 'incomplete'
                ? 5
                : 0
    const report = {
        schema: 'tvm.report.v1',
        profile: input.profile,
        scope: halted ? 'complete arithmetic run' : 'arithmetic prefix',
        assumptions,
        requestSha256: identity(input),
        profileSha256: identity(profile),
        environmentSha256: identity(environment),
        sourcesLockSha256: identity(lock),
        proofSha256: identity(proof),
        terminal: outcome.kind,
        steps,
        events: trace.events.length,
        instructions: trace.events.filter((e) => e.kind === 'instruction').length,
        proof: halted ? proof.proof : 'inconclusive',
        coreRecheck: proof.coreRecheck,
        traceVerification: proof.proof,
        proofRoots: checked ? proof.roots : [],
        ...comparison,
        replay: [
            'replay',
            '--bundle',
            '<bundle>',
            '--index-sha256',
            '<external-sha256>',
            ...(refs?.origin === 'fresh' && refs.binaries.fift !== lock.fift.referenceBuildSha256
                ? ['--fift-sha256', '<external-fift-sha256>']
                : []),
            '--json'
        ],
        status
    }
    requireEvidence(proofSchema(proof) && reportSchema(report), 'Invalid proof or report contract')
    const files: Record<string, unknown> = {
        'profile.json': profile,
        'environment.json': environment,
        'lock.json': lock,
        'request.json': input,
        'trace.json': trace,
        [halted ? 'observation.json' : 'stop.json']: outcome,
        'proof.json': proof,
        'report.json': report,
        ...(refs ? { 'references.json': refs } : {})
    }
    return { files, report }
}

export function prove(parent: string, raw: Buffer, tools: Checkers, sources?: string, fift?: string) {
    checkEvidence()
    const candidate = run(raw)
    const { input, outcome } = candidate
    const prepared = prepare(candidate)
    const verdict = judge(prepared, tools)
    let refs: References | undefined
    let referenceMessage: string | undefined
    if (outcome.kind === 'halt') {
        if (sources) {
            try {
                refs = readReferences(captureAll([input], sources, fift), [input], fift)
            } catch (error) {
                // Keep host diagnostics out of the replayable report.
                referenceMessage = String(error)
            }
        }
        if (!refs) {
            refs = pinned(input)
            if (refs) readReferences(refs, [input], sources ? undefined : fift)
        }
    }
    const { files, report } = evidence(
        candidate,
        prepared,
        verdict.judgment,
        refs,
        referenceMessage !== undefined
    )
    return {
        ...report,
        ...publish(parent, 'tvm.index.v1', files),
        message: verdict.message,
        referenceMessage
    }
}

function recordedJudgment(saved: unknown) {
    requireEvidence(proofSchema(saved), 'Invalid saved proof')
    const { checkerSha256, coreCheckerSha256, proof, coreRecheck } = saved
    requireEvidence(
        (proof === 'checked' && coreRecheck === 'checked' && checkerSha256 && coreCheckerSha256) ||
            (proof === 'rejected' && coreRecheck === 'not-run' && checkerSha256 && coreCheckerSha256) ||
            (proof === 'inconclusive' &&
                (coreRecheck === 'not-run' ||
                    (coreRecheck !== 'checked' && checkerSha256 && coreCheckerSha256))),
        'Impossible proof verdict'
    )
    return { checkerSha256, coreCheckerSha256, proof, coreRecheck }
}

// The bundle transports data only. Reconstruct the terms, compare every
// document and use the local consumer exclusively for a new judgment.
export function replayProof(
    bundle: string,
    pin: string,
    names: string[],
    records: Buffer[],
    fift?: string,
    tools?: Checkers
) {
    const saved = Object.fromEntries(names.map((path, i) => [path, parse(records[i])]))
    let candidate: ReturnType<typeof run>
    try {
        candidate = run(records[names.indexOf('request.json')])
    } catch (error) {
        if (error instanceof Failure && error.status === 2)
            throw new Failure(5, 'INCOMPLETE_EVIDENCE', 'Invalid saved request: ' + error.message)
        throw error
    }
    const { input, outcome } = candidate
    const recorded = saved['report.json']
    requireEvidence(reportSchema(recorded), 'Invalid report.json')
    const captureFailed = recorded.referenceFailure !== undefined
    // A failed local run leaves only the archive. Its full contents, including
    // the original binary identity, must match the locked pair.
    const refs = Object.hasOwn(saved, 'references.json')
        ? readReferences(saved['references.json'], [input], captureFailed ? undefined : fift)
        : undefined
    requireEvidence(
        outcome.kind === 'halt' ? refs !== undefined || !pinned(input) : refs === undefined,
        'Wrong reference membership'
    )
    const judgment = recordedJudgment(saved['proof.json'])
    if (tools) {
        requireEvidence(
            !judgment.checkerSha256 || digest(tools.checker) === judgment.checkerSha256,
            'Different consumer checker'
        )
        requireEvidence(
            !judgment.coreCheckerSha256 || digest(tools.core) === judgment.coreCheckerSha256,
            'Different core checker'
        )
    }
    const prepared = prepare(candidate)
    const { files, report } = evidence(candidate, prepared, judgment, refs, captureFailed)
    requireEvidence(names.length === Object.keys(files).length, 'Wrong proof bundle membership')
    for (const path of names) {
        if (isDeepStrictEqual(saved[path], files[path])) continue
        // A well-formed false conclusion can be submitted to the actual
        // kernel, even if the sender has recomputed all transport hashes.
        const proposed = saved[path]
        if (tools && path === 'observation.json' && outcome.kind === 'halt' && observationSchema(proposed)) {
            prepare({ ...candidate, outcome: proposed }).check(tools)
            throw new Failure(4, 'WRONG_OBSERVATION', 'Observation differs from the computed result')
        }
        throw new Failure(5, 'INCOMPLETE_EVIDENCE', path + ' does not follow from the reviewed inputs')
    }
    const where = { bundle, indexSha256: pin }
    if (!tools)
        return {
            ...report,
            ...where,
            replayed: true,
            proof: 'not-run',
            coreRecheck: 'not-run',
            traceVerification: 'not-run',
            proofRoots: []
        }
    const verdict = judge(prepared, tools)
    openBundle(bundle, pin)
    const fresh = evidence(candidate, prepared, verdict.judgment, refs, captureFailed)
    return { ...fresh.report, ...where, verified: fresh.report.status === 0, message: verdict.message }
}

export function verify(bundle: string, pin: string, tools: Checkers, fift?: string) {
    const { index, expected, records } = openBundle(bundle, pin)
    if (index.schema !== 'tvm.index.v1')
        throw new CheckFailure('consumer', 3, 'Missing byte-indexed proof bundle')
    return replayProof(bundle, pin, expected, records, fift, tools)
}
