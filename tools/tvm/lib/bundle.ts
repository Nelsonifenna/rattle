import { Ajv2020 } from 'ajv/dist/2020.js'
import { openBundle, publish } from './files.ts'
import { replayProof } from './proof.ts'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Failure, digest, identity, model, parse, read, requireEvidence, root } from './data.ts'
import { request, profile, type Request } from './profile.ts'
import { compare, type Capture } from './references.ts'
import { run } from './run.ts'
import { checkEvidence, lock, type referenceTools } from './sources.ts'

type Build = {
    revision: string
    node: string
    platform: string
    lean: string
    lake: string
    fift: string
    adapter: string
    driver: string
}
const ajv = new Ajv2020()
const schema = (name: string) => read<object>(join(model, 'schemas', name + '.schema.json'))
const validBuild = ajv.compile<Build>(schema('reference-build'))
const validCapture = ajv.compile<Capture>(schema('capture'))
ajv.addSchema(schema('observation'), 'observation.schema.json')
const validReport = ajv.compile(schema('reference-report'))
const environment = read<object>(join(model, 'profiles/oracle60-v1.json'))
const validRunReport = ajv.compile(schema('run-report'))
const validTrace = ajv.compile<ReturnType<typeof run>['trace']>(schema('trace'))
const validStop = ajv.compile(schema('stop'))
const validObservation = ajv.getSchema('observation.schema.json')!

function driver() {
    const paths = [
        'tools/tvm/cli.ts',
        'tools/tvm/package-lock.json',
        'tools/tolk/src/json.ts',
        'tvm-model/reference/fift/read.ts',
        ...readdirSync(join(root, 'tools/tvm/lib'))
            .filter((p) => p.endsWith('.ts'))
            .map((p) => 'tools/tvm/lib/' + p)
    ]
    return identity(paths.sort().map((p) => [p, digest(join(root, p))]))
}
export function build(tools: Pick<ReturnType<typeof referenceTools>, 'adapter' | 'paths'>): Build {
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    return {
        revision,
        node: process.version,
        platform: lock.platform,
        ...tools.paths,
        adapter: digest(tools.adapter),
        driver: driver()
    }
}

function report(input: Request, capture: Capture, info: Build) {
    const common = {
        schema: 'tvm.reference-report.v1',
        profile: input.profile,
        profileSha256: identity(profile),
        sourceLockSha256: identity(lock),
        requestSha256: identity(input),
        buildSha256: identity(info),
        scope: 'reference comparison only',
        proof: 'not-run',
        coreRecheck: 'not-run',
        traceVerification: 'not-run',
        proofRoots: [],
        acceptance: 'pending'
    }
    try {
        const comparison = compare(input, capture)
        return { ...common, ...comparison, status: comparison.comparison === 'matched' ? 0 : 4 }
    } catch (error) {
        return { ...common, status: 5, comparison: 'incomplete', reason: String(error) }
    }
}

export function saveBundle(parent: string, input: Request, capture: Capture, info: Build) {
    requireEvidence(validBuild(info), 'Invalid build identity')
    requireEvidence(validCapture(capture), 'Invalid reference capture')
    const result = report(input, capture, info)
    requireEvidence(validReport(result), 'Invalid reference report')
    const files = {
        'build.json': info,
        'capture.json': capture,
        'lock.json': lock,
        'profile.json': profile,
        'report.json': result,
        'request.json': input
    }
    return { ...result, ...publish(parent, 'tvm.reference-index.v1', files) }
}

function candidate(bytes: Buffer | string) {
    const { input, trace, steps, outcome } = run(bytes)
    const halted = outcome.kind === 'halt'
    const report = {
        schema: 'tvm.run-report.v1',
        profile: input.profile,
        scope: 'candidate execution only',
        environmentSha256: identity(environment),
        profileSha256: identity(profile),
        sourceLockSha256: identity(lock),
        requestSha256: trace.requestSha256,
        driverSha256: driver(),
        proof: 'not-run',
        comparison: 'not-run',
        coreRecheck: 'not-run',
        traceVerification: 'not-run',
        proofRoots: [],
        acceptance: 'pending',
        steps,
        events: trace.events.length,
        terminal: outcome.kind,
        status: halted ? 0 : 5
    }
    requireEvidence(validRunReport(report) && validTrace(trace), 'Invalid candidate report or trace')
    requireEvidence(halted ? validObservation(outcome) : validStop(outcome), 'Invalid candidate outcome')
    const files: Record<string, unknown> = {
        'environment.json': environment,
        'request.json': input,
        'profile.json': profile,
        'lock.json': lock,
        'report.json': report,
        'trace.json': trace,
        [halted ? 'observation.json' : 'stop.json']: outcome
    }
    return { files, trace, result: { ...report, ...(halted ? { observation: outcome } : { stop: outcome }) } }
}

export function saveRun(parent: string, bytes: Buffer | string) {
    checkEvidence()
    const { files, result } = candidate(bytes)
    return { ...result, ...publish(parent, 'tvm.run-index.v1', files) }
}

function replayRun(bytes: Buffer) {
    try {
        return candidate(bytes)
    } catch (error) {
        if (error instanceof Failure && error.status === 2)
            throw new Failure(5, 'INCOMPLETE_EVIDENCE', 'Invalid saved request: ' + error.message)
        throw error
    }
}

export function replay(bundle: string, pin: string, fiftPin?: string) {
    const { index, expected, records } = openBundle(bundle, pin)
    if (index.schema === 'tvm.index.v1') return replayProof(bundle, pin, expected, records, fiftPin)
    const isRun = index.schema === 'tvm.run-index.v1'
    if (isRun) {
        requireEvidence(fiftPin === undefined, 'Candidate runs have no Fift binary')
        const { files, trace, result } = replayRun(records[expected.indexOf('request.json')])
        for (const [i, path] of expected.entries()) {
            const saved = parse(records[i])
            if (path === 'trace.json') {
                requireEvidence(
                    validTrace(saved) && saved.requestSha256 === trace.requestSha256,
                    'Invalid trace schema or request identity'
                )
                const events = saved.events
                for (let j = 0; j < Math.max(events.length, trace.events.length); j++)
                    requireEvidence(
                        isDeepStrictEqual(events[j], trace.events[j]),
                        'trace.json does not follow from the request at /events/' + j
                    )
                continue
            }
            requireEvidence(
                Object.hasOwn(files, path) && isDeepStrictEqual(saved, files[path]),
                path + ' does not follow from the request'
            )
        }
        return { ...result, bundle, indexSha256: pin, replayed: true }
    }
    const [buildBytes, captureBytes, lockBytes, profileBytes, reportBytes, requestBytes] = records
    const info = parse(buildBytes),
        capture = parse(captureBytes)
    requireEvidence(validBuild(info) && validCapture(capture), 'Invalid build or capture')
    requireEvidence(info.fift === (fiftPin ?? lock.fift.referenceBuildSha256), 'Unexpected Fift binary')
    requireEvidence(
        info.lean === lock.lean.leanSha256 &&
            info.lake === lock.lean.lakeSha256 &&
            info.adapter === digest(join(model, 'reference/lean/Runner.lean')) &&
            info.driver === driver(),
        'Changed runner or driver'
    )
    requireEvidence(
        identity(parse(lockBytes)) === identity(lock) && identity(parse(profileBytes)) === identity(profile),
        'Changed source lock or profile'
    )
    const { input } = request(requestBytes)
    const result = report(input, capture, info)
    const saved = parse(reportBytes)
    requireEvidence(
        validReport(saved) && identity(result) === identity(saved),
        'Report does not follow from the captures'
    )
    return { ...result, bundle, indexSha256: pin, replayed: true }
}
