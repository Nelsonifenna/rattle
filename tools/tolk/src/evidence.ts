import { cpSync, existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { Cell } from '@ton/core'
import { digest, sha, files, save, localModel, modelKey, readLock } from './proof.ts'
import { artifactJson, missingArtifact, readArtifact } from './artifact.ts'
import { ToolError, type Schema } from './types.ts'
import { parseUnique } from './json.ts'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { canonical } from './abi.ts'
import { inside } from './acton.ts'
import reportSchema from '../schemas/report.schema.json' with { type: 'json' }
import bundleSchema from '../schemas/bundle.schema.json' with { type: 'json' }

const validateReport = new Ajv2020({ allowUnionTypes: true, strictRequired: false }).compile(reportSchema)
const validateBundle = new Ajv2020({ allErrors: true, strict: true }).compile(bundleSchema)

export const proofScope = {
    assumptions: [
        'The RTK1 adapter supplies the decoded fields and address comparisons',
        'The local emulator uses the selected network configuration'
    ],
    unchecked: [
        'Tolk equivalence',
        'Getter semantics outside the Acton assertions',
        'Network delivery and fees'
    ]
}

export function artifacts(build: string, schema: Schema, trace = false) {
    const hashes: Record<string, string> = {}
    for (const { name } of schema.contracts) {
        const artifact = artifactJson(build, name + '.json')
        const code = Cell.fromBase64(artifact.code_boc64).hash().toString('hex')
        const boc = Cell.fromBoc(readArtifact(build, 'boc/' + name + '.boc'))
        if (
            boc.length !== 1 ||
            code !== artifact.hash.toLowerCase() ||
            code !== boc[0].hash().toString('hex') ||
            (trace &&
                code !==
                    Cell.fromBase64(artifactJson(build, 'traces/contracts/' + name + '.json').code_boc64)
                        .hash()
                        .toString('hex'))
        )
            throw new ToolError(5, 'CODE_HASH', 'Inconsistent code for ' + name)
        hashes[name] = code
    }
    return hashes
}

export function capture(dir: string, build: string, schema: Schema) {
    cpSync(join(dirname(build), 'rattle-tolk.json'), join(dir, 'rattle-tolk.json'))
    for (const name of ['abi', 'boc', 'junit', 'traces', ...schema.contracts.map((c) => c.name + '.json')]) {
        if (!existsSync(join(build, name))) missingArtifact(name)
        cpSync(join(build, name), join(dir, 'build', name), { recursive: true })
    }
}

export function interrupted(code: string) {
    return ['ORACLE_EXIT', 'ORACLE_PROCESS', 'RESOURCE_LIMIT'].includes(code)
}

// A later invocation cannot reproduce a signal, timeout or missing execute bit
function interruptionDigest(report: Record<string, any>) {
    if (interrupted(report.error?.code)) return sha(canonical([report.case, report.error]))
}

export function bundle(dir: string, report: Record<string, any>) {
    const inventory = files(dir).map((path) => ({
        path,
        size: statSync(join(dir, path)).size,
        sha256: digest(join(dir, path))
    }))
    save(join(dir, 'bundle.json'), {
        schema: 1,
        normalizer: 1,
        profile: report.profile,
        report: 'report.json',
        model: report.model,
        runId: report.runId,
        revision: report.revision,
        interface: report.interface,
        replay: report.replay,
        driver: report.driver,
        manifest: report.manifest,
        sources: report.sources,
        command: report.command,
        interruption: interruptionDigest(report),
        parameters: { fuzzSeed: 42, dev: report.dev, node: report.versions.node },
        inventory
    })
}

export function replayCommand(runId: string, id: string) {
    const option = id.startsWith('-') ? '--case=' : '--case '
    return 'rattle-tolk replay .rattle-tolk/runs/' + runId + '/bundle.json ' + option + id
}

export function openBundle(project: string, index: string, expectedDigest?: string) {
    function fail(): never {
        throw new ToolError(5, 'BUNDLE_INTEGRITY', 'Incomplete or altered bundle')
    }
    if (!existsSync(index) || basename(index) !== 'bundle.json' || !lstatSync(index).isFile()) fail()
    const dir = realpathSync(dirname(index))
    let b: any
    try {
        const raw = readFileSync(index)
        if (expectedDigest !== undefined && sha(raw) !== expectedDigest) fail()
        b = parseUnique(raw.toString('utf8'))
    } catch {
        fail()
    }
    if (!validateBundle(b as unknown)) fail()
    let names: Set<string>
    try {
        names = new Set(files(dir).filter((p) => p !== 'bundle.json'))
    } catch {
        fail()
    }
    for (const row of b.inventory) {
        if (
            typeof row.path !== 'string' ||
            row.path.startsWith('/') ||
            row.path.split(/[\\/]/).some((part: string) => part === '' || part === '.' || part === '..') ||
            !names.delete(row.path) ||
            row.size !== statSync(join(dir, row.path)).size ||
            row.sha256 !== digest(join(dir, row.path))
        )
            fail()
    }
    if (names.size) fail()
    let assertions: unknown
    let report: any
    try {
        const raw = readFileSync(join(dir, 'report.json'), 'utf8')
        report = parseUnique(raw)
        const observations = parseUnique(readFileSync(join(dir, 'observations.json'), 'utf8'))
        if (!Array.isArray(observations) || sha(canonical(observations)) !== report.observations) fail()
        assertions = parseUnique(readFileSync(join(dir, 'assertions.json'), 'utf8'))
    } catch {
        fail()
    }
    if (!validateReport(report as unknown)) fail()
    if (
        ['runId', 'revision', 'interface', 'driver', 'replay'].some((k) => b[k] !== report[k]) ||
        !report.replay.startsWith(
            'rattle-tolk replay .rattle-tolk/runs/' + report.runId + '/bundle.json --case'
        ) ||
        report.interruptionSource !== undefined ||
        canonical(report.getterAssertions) !== canonical(assertions) ||
        canonical(report.assumptions) !== canonical(proofScope.assumptions) ||
        canonical(report.unchecked) !== canonical(proofScope.unchecked) ||
        b.command !== report.command ||
        b.interruption !== interruptionDigest(report) ||
        b.sources !== report.sources ||
        report.schema !== b.schema ||
        report.profile !== b.profile ||
        report.revision !== b.model.revision ||
        report.tolkEquivalence !== 'not-proved' ||
        b.parameters.dev !== report.dev ||
        (report.dev && report.command !== 'test') ||
        report.modelProof !== (report.dev ? 'unproved' : 'proved') ||
        b.manifest !== report.manifest ||
        report.report !== '.rattle-tolk/runs/' + report.runId + '/report.json' ||
        canonical(report.model) !== canonical(b.model)
    )
        fail()
    let lock: ReturnType<typeof readLock>
    try {
        if (digest(join(dir, 'rattle-tolk.json')) !== b.manifest) fail()
        const verification = join(dir, 'verification')
        lock = readLock(join(verification, 'toolchain.lock.json'))
        const inputs = files(verification, ['toolchain.lock.json'])
        if (
            inputs.length !== Object.keys(lock.definitions).length ||
            inputs.some((name) => !Object.hasOwn(lock.definitions, name)) ||
            modelKey(verification, inputs, lock) !== b.model.key
        )
            fail()
    } catch {
        fail()
    }
    const versions = { node: b.parameters.node, acton: lock.acton, tolk: lock.tolk, bazel: lock.bazel }
    if (
        !versions.node.startsWith('v' + lock.node + '.') ||
        canonical(report.versions) !== canonical(versions) ||
        lock.revision !== report.revision ||
        lock.interface !== report.interface ||
        canonical(lock.scope) !== canonical(report.obligations) ||
        ['scope.json', 'obligations.json'].some(
            (name) => digest(join(dir, 'verification', name)) !== lock.definitions[name]
        )
    )
        fail()
    let model
    try {
        model = localModel(project, b.model.key, lock)
    } catch (e) {
        if (e instanceof ToolError && e.code === 'MODEL_RECEIPT') fail()
        throw e
    }
    if (inside(dir, realpathSync(model.file))) fail()
    // Resource measurements vary between builds of the same executable
    const { resources, ...identity } = model.proof
    const { resources: recorded, ...expected } = b.model
    if (canonical(identity) !== canonical(expected)) fail()
    return { dir, model, report }
}

const locationFields = [
    'case',
    'traceIndex',
    'lt',
    'instance',
    'message',
    'causalPath',
    'lastMatchingStep',
    'uncheckedSuffix',
    'shortestFailingPrefix',
    'fullTrace'
]

export function diagnostic(err: ToolError, stage: string, current?: string) {
    const details = { ...err.details }
    const location: Record<string, unknown> = {}
    for (const field of locationFields) {
        location[field] = details[field]
        delete details[field]
    }

    return {
        ...location,
        case: location.case ?? current,
        error: { code: err.code, stage, message: err.message, ...details }
    }
}

export function verifyTestScope(original: Record<string, any>, observed: Record<string, any> = {}) {
    for (const field of ['additionalTests', 'uncheckedAmounts'])
        if (canonical(original[field]) !== canonical(observed[field]))
            throw new ToolError(5, 'BUNDLE_INTEGRITY', 'Saved ' + field + ' differs from the test evidence')
}

export function verifyVerdict(
    original: Record<string, any>,
    coverage: Record<string, unknown>,
    order: string[],
    failure?: ToolError,
    current?: string
) {
    const check = original.command === 'check'
    const stages = {
        build: 'completed',
        generate: 'completed',
        lock: 'completed',
        prove: check ? 'completed' : 'skipped',
        model: 'completed',
        test: 'completed',
        compare: failure ? 'failed' : 'completed'
    }
    const expected = failure ? diagnostic(failure, 'compare', current) : { case: undefined }
    const recorded = Object.fromEntries([...locationFields, 'error'].map((key) => [key, original[key]]))
    const status = failure ? 'fail' : check ? 'pass' : 'completed'
    const trace = failure ? (failure.exit === 4 ? 'mismatch' : 'incomplete') : 'matched'
    const id = expected.case ?? order[0]
    // JavaScript enumerates integer keys first, even when Acton ran them last
    const saved = Object.keys(original.coverage)
    const changed =
        order.find(
            (key, i) =>
                key !== original.coverageOrder?.[i] ||
                canonical(coverage[key]) !== canonical(original.coverage[key])
        ) ??
        original.coverageOrder?.[order.length] ??
        saved.find((key) => !Object.hasOwn(coverage, key)) ??
        Object.keys(coverage).find((key, i) => saved[i] !== key)
    if (
        original.status !== status ||
        original.traceCheck !== trace ||
        canonical(original.stages) !== canonical(stages) ||
        changed !== undefined ||
        !original.coverageOrder ||
        canonical(recorded) !== canonical(expected) ||
        typeof id !== 'string' ||
        original.replay !== replayCommand(original.runId, id)
    )
        throw new ToolError(5, 'BUNDLE_INTEGRITY', 'Saved result differs from the original comparison', {
            case: changed ?? expected.case
        })
}
