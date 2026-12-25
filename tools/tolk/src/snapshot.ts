import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { canonical } from './abi.ts'
import { compareCell } from './cell-diff.ts'
import { parseUnique } from './json.ts'
import { digest, save, sha } from './proof.ts'
import { ToolError } from './types.ts'
import { initialShard, runActon } from './snapshot-acton.ts'
import { validateSteps } from './snapshot-trace.ts'
import { ruleEvidence } from './snapshot-rules.ts'
import { evaluateProperties, ruleProperty } from './properties.ts'
import {
    bindPrograms,
    reportVersions,
    selectCases,
    crossVersion,
    type Provenance
} from './snapshot-bindings.ts'
import { loadCase, local, manifest } from './snapshot-input.ts'
import { observeFields } from './snapshot-fields.ts'
import type { Decoder, Fields, LoadedCase, BoundaryStep, RequiredField } from './snapshot-types.ts'

type Bundle = Provenance & {
    profile: 'ton-snapshot-v1'
    runId: string
    manifest: string
    manifestSha256: string
    modelProof: 'unproved'
    cases: ReturnType<typeof runActon>[]
}
function damaged(field: string): never {
    throw new ToolError(5, 'SNAPSHOT_INTEGRITY', field)
}
function fields(values: Fields) {
    if (
        !values ||
        Array.isArray(values) ||
        typeof values !== 'object' ||
        !Object.keys(values).length ||
        Object.values(values).some((v) => typeof v !== 'string')
    )
        damaged('decoder fields')
    return values
}

function compare(
    c: LoadedCase,
    steps: BoundaryStep[],
    decoder: Decoder,
    file: string,
    report: Record<string, any>,
    required: RequiredField[],
    saved: BoundaryStep[]
) {
    const id = c.spec.id
    const observations: unknown[] = []
    const coverage = (report.coverage[id] = {
        steps: 0,
        sendsChecked: 0,
        deliveriesFollowed: 0,
        uncheckedSteps: steps.map((_, i) => i + 1),
        comparisons: { local: 0, saved: 0 },
        observations
    })
    report.coverageOrder.push(id)
    const exitRules = required.filter(({ path }) => path === '/exit')
    const stateRules = required.filter(({ path }) => path !== '/exit' && !path.startsWith('/sends/'))
    const sendRules = required.filter(({ path }) => path.startsWith('/sends/'))
    let state = fields(decoder.state(steps[0].pre))
    for (const [i, t] of steps.entries()) {
        coverage.uncheckedSteps.shift()
        const location = { case: id, step: i + 1, traceIndex: i, lt: t.lt, transaction: t.hash }
        function check(code: string, path: string, expected: unknown, actual: unknown) {
            checks.get(path)?.(code)
            if (expected !== actual)
                throw new ToolError(4, code, path, { ...location, path, expected, actual })
        }
        function compareFields(expected: Fields, actual: Fields, prefix: string) {
            fields(expected)
            fields(actual)
            if (canonical(Object.keys(expected).sort()) !== canonical(Object.keys(actual).sort()))
                damaged(prefix + ' field layout')
            for (const k of Object.keys(actual))
                check(prefix ? 'MESSAGE_MISMATCH' : 'STATE_MISMATCH', prefix + k, expected[k], actual[k])
        }
        const request = fields(decoder.request(c.bodies[i], c.spec.messages[i]))
        const args = decoder.args(state, request)
        const r = spawnSync(file, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 65536, input: '' })
        if (r.error || r.status !== 0)
            throw new ToolError(5, 'MODEL_EXECUTION', r.stderr || String(r.error ?? r.status), location)
        const prediction = decoder.predict(r.stdout.trim(), state, request)
        const actual = decoder.state(t.post)
        const sends = t.sends.map((s) => ({
            fields: decoder.send(s),
            destination: s.destination,
            nominal: s.nominal,
            actual: s.actual,
            mode: s.mode,
            scope: 'outside'
        }))
        const cells: ReturnType<typeof compareCell>[] = []
        const evidence: unknown[] = []
        const external = saved[i]
        observations.push({
            ...location,
            requiredFields: evidence,
            ...(prediction.cells ? { cells } : {}),
            savedTransaction: external?.hash,
            savedLt: external?.lt,
            request,
            ...(report.ruleEvidence?.connection === 'direct-adapter'
                ? { ruleCall: { definition: report.ruleEvidence.definition, args, result: r.stdout.trim() } }
                : {}),
            pre: t.pre.hash().toString('hex'),
            post: t.post.hash().toString('hex'),
            exit: t.exit,
            state: actual,
            actions: t.actions,
            sends
        })
        const local = { exit: t.exit, state: actual, sends: sends.map((s) => s.fields) }
        const recorded = external && {
            lt: external.lt,
            hash: external.hash,
            exit: external.exit,
            state: decoder.state(external.post),
            sends: external.sends.map((s) => decoder.send(s))
        }
        const observe = (rules: RequiredField[]) =>
            observeFields(rules, prediction, local, recorded, location, evidence, coverage.comparisons)
        let checks = observe(exitRules)
        check('EXIT_MISMATCH', '/exit', prediction.exit, t.exit)
        checks = observe(stateRules)
        compareFields(prediction.state, actual, '')
        check('MESSAGE_MISMATCH', '/sends/length', prediction.sends.length, sends.length)
        checks = observe(sendRules)
        for (const [j, s] of sends.entries()) {
            compareFields(prediction.sends[j], s.fields, '/sends/' + j + '/')
            coverage.sendsChecked++
        }
        if (prediction.cells) {
            const { post, bodies } = prediction.cells
            if (post) cells.push(compareCell(post, t.post, '/post'))
            if (bodies && bodies.length !== sends.length) damaged('message body count')
            bodies?.forEach((body, j) => {
                if (body) cells.push(compareCell(body, t.sends[j].body, '/sends/' + j + '/body'))
            })
            if (!cells.length) damaged('empty cell prediction')
            for (const cell of cells) {
                const diff = cell.representation.firstDifference
                if (diff || cell.boc.status === 'different' || cell.fields.some((f) => !f.matched))
                    throw new ToolError(
                        4,
                        diff
                            ? 'CELL_MISMATCH'
                            : cell.boc.status === 'different'
                              ? 'BOC_MISMATCH'
                              : 'CELL_FIELD_MISMATCH',
                        cell.path,
                        { ...location, path: cell.path, cell }
                    )
            }
        }
        state = prediction.state
        coverage.steps++
    }
}

export async function snapshot(
    report: Record<string, any>,
    path: string,
    replay?: { id: string; digest?: string }
) {
    const project = process.cwd()
    report.profile = 'ton-snapshot-v1'
    report.modelProof = 'unproved'
    report.checkedProperties = []
    report.dev = true
    report.coverage = Object.create(null)
    report.replays = Object.create(null)
    const bundlePath = replay
        ? resolve(path)
        : join(project, '.rattle-tolk', 'runs', report.runId, 'snapshot-bundle.json')
    let saved: Bundle | undefined
    if (replay) {
        const bytes = readFileSync(bundlePath)
        if (sha(bytes) !== replay.digest) damaged('bundle SHA-256')
        saved = parseUnique(bytes.toString()) as Bundle
        if (
            saved.profile !== report.profile ||
            saved.modelProof !== 'unproved' ||
            !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(saved.runId)
        )
            damaged('profile, proof or run ID')
        report.originalRun = saved.runId
    }
    const missing = replay ? 5 : 2
    const manifestFile = local(project, saved?.manifest ?? path, missing)
    const source = readFileSync(manifestFile, 'utf8')
    if (saved && saved.manifestSha256 !== sha(source)) damaged('manifest')
    const spec = manifest(source),
        root = dirname(manifestFile)
    if (replay && !spec.cases.some((c) => c.id === replay.id))
        throw new ToolError(2, 'UNKNOWN_CASE', replay.id)
    const claims = (interrupted?: string) =>
        evaluateProperties(spec.properties ?? [], {
            cases: spec.cases,
            selected: replay?.id,
            replays: report.replays,
            coverage: report.coverage,
            artifact: sha(source),
            assumptions: spec.assumptions,
            interrupted
        })
    if (spec.properties) report.properties = claims()
    const { selected, omitted } = selectCases(spec, report)
    const unavailable = () => new ToolError(5, 'VERSION_BINDING', omitted.join(', '))
    if (!selected.length || (replay && omitted.includes(replay.id))) throw unavailable()
    const cases = selected.map(({ spec: c }) => loadCase(root, c, missing))
    const external = cases.map((c) => {
        if (!c.saved) return []
        const messages = c.spec.messages.slice(0, c.saved.length)
        return validateSteps({ ...c, spec: { ...c.spec, messages } }, c.saved, spec.emulator)
    })
    const cache = join(project, '.rattle-tolk', 'snapshot-dev', saved?.runId ?? report.runId)
    if (!saved) {
        mkdirSync(dirname(cache), { recursive: true, mode: 0o700 })
        if (realpathSync(dirname(cache)) !== dirname(cache)) damaged('cache symlink')
        mkdirSync(cache, { mode: 0o700 })
    }
    let programs: ReturnType<typeof bindPrograms>['programs']
    let bundle: Bundle
    let all: BoundaryStep[][]
    try {
        const active = replay ? selected.filter((c) => c.spec.id === replay.id) : selected
        const built = bindPrograms(active, project, root, cache, saved)
        programs = built.programs
        bundle = saved ?? {
            profile: 'ton-snapshot-v1',
            runId: report.runId,
            manifest: relative(project, manifestFile),
            manifestSha256: sha(source),
            modelProof: 'unproved',
            ...built.provenance,
            cases: cases.map((c) => runActon(c, spec.emulator))
        }
        if (spec.versions && (bundle.ruleReceipt || bundle.model || bundle.decoder))
            damaged('Unexpected default model')
        const rule = bundle.model && ruleEvidence(root, cache, spec, bundle.model, bundle.ruleReceipt)
        if (rule) {
            report.ruleEvidence = rule
            if (rule.connection === 'direct-adapter') report.checkedProperties.push('rule.' + rule.definition)
        }
        if (bundle.cases.length !== cases.length) damaged('case count')
        // Check every case before reporting the first model mismatch
        all = cases.map((c, i) => {
            const { metadata, configSha256, steps } = bundle.cases[i]
            const clock = c.spec.clock ?? spec.emulator.clock
            if (
                !/^[a-f0-9]{64}$/.test(configSha256) ||
                metadata.initialShard !== initialShard(c, clock).hash().toString('hex') ||
                metadata.lastPaid !== String(clock) ||
                metadata.lastLt !== '0' ||
                metadata.usedBits !== '0' ||
                metadata.usedCells !== '0'
            )
                damaged(c.spec.id + ' emulator metadata')
            return validateSteps(c, steps, spec.emulator)
        })
        if (!saved) {
            mkdirSync(dirname(bundlePath), { recursive: true, mode: 0o700 })
            save(bundlePath, bundle)
        }
    } catch (error) {
        // Only a saved run needs its executable for replay
        if (!saved) rmSync(cache, { recursive: true, force: true })
        throw error
    }
    report.bundle = relative(project, bundlePath)
    report.bundleSha256 = digest(bundlePath)
    report.manifest = bundle.manifestSha256
    report.assumptions = spec.assumptions
    report.model = bundle.model
    report.decoder = bundle.decoder
    report.emulator = {
        ...spec.emulator,
        cases: bundle.cases.map(({ configSha256, metadata }) => ({ configSha256, metadata }))
    }
    function properties(interrupted?: string) {
        if (!spec.properties && !report.ruleEvidence) return
        report.properties = claims(interrupted)
        if (report.ruleEvidence) report.properties.push(ruleProperty(report.ruleEvidence))
    }
    if (spec.versions) {
        report.bindings = bundle.bindings
        reportVersions(
            spec,
            selected,
            bundle.cases.map((c) => c.configSha256),
            report
        )
    }
    for (const [i, c] of cases.entries()) {
        if (replay && c.spec.id !== replay.id) continue
        report.replays[c.spec.id] =
            'rattle-tolk replay ' +
            report.bundle +
            ' --case ' +
            c.spec.id +
            ' --bundle-sha256 ' +
            report.bundleSha256 +
            ' --json'
        report.replay = report.replays[c.spec.id]
        const { decoderBytes, executable } = programs.get(selected[i].key)!
        const decoder: Decoder = await import(
            'data:text/javascript;base64,' + decoderBytes.toString('base64')
        )
        try {
            compare(c, all[i], decoder, executable, report, spec.requiredFields ?? [], external[i])
        } catch (e) {
            properties(e instanceof ToolError ? e.code : 'comparison interrupted')
            throw e
        }
    }
    properties()
    report.replay = report.replays[report.coverageOrder[0]]
    if (spec.versions) report.crossVersion = crossVersion(selected, report)
    if (omitted.length && !replay) throw unavailable()
    report.traceCheck = 'matched'
}
