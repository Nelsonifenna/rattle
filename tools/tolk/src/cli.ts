#!/usr/bin/env node
import { readAssertions, requireAssertions } from './getters.ts'
import { Cell } from '@ton/core'
import {
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    statfsSync,
    symlinkSync,
    writeFileSync
} from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { arch, platform, tmpdir, totalmem } from 'node:os'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { loadManifest, validateFields } from './manifest.ts'
import { buildActon, copyActon, prepareActon, testActon, checkManifestToml } from './acton.ts'
import { inspectContracts, resolveSchema, schemaDigest, canonical } from './abi.ts'
import { generate } from './generate.ts'
import {
    base,
    compiler,
    digest,
    sha,
    files,
    inputs,
    json,
    localModel,
    readLock,
    retainInputs,
    prove,
    save,
    treeDigest
} from './proof.ts'
import { artifacts, bundle, capture, openBundle } from './evidence.ts'
import { readCase, junitCases } from './trace.ts'
import { prepareCase } from './compare.ts'
import { callOracle, messageFields } from './wire.ts'
import { ToolError, type Manifest, type Schema } from './types.ts'

const project = process.cwd(),
    command = process.argv[2] ?? 'help',
    runId = randomUUID()
const dir = join(project, '.rattle-tolk', 'runs', runId)
const report: Record<string, any> = {
    schema: 1,
    command,
    runId,
    profile: 'ton-internal-v1',
    status: 'completed',
    modelProof: 'not-run',
    tolkEquivalence: 'not-proved',
    traceCheck: 'not-run',
    coverage: {},
    stages: {},
    measurements: {}
}
for (const s of ['build', 'generate', 'lock', 'prove', 'test', 'compare']) report.stages[s] = 'skipped'
let stage = 'arguments',
    captured = false,
    run = false
const work = mkdtempSync(join(tmpdir(), 'rattle tolk '))
let started = performance.now()
function measure() {
    report.measurements[stage] = {
        wallMs: Math.round(performance.now() - started),
        driverPeakRssKiB: process.resourceUsage().maxRSS
    }
}
function start(name: string) {
    started = performance.now()
    stage = name
    report.stages[name] = 'running'
}
function done() {
    measure()
    report.stages[stage] = 'completed'
}
function usage(reason: string): never {
    throw new ToolError(2, 'USAGE', reason)
}

function doctor() {
    const disk = statfsSync(project)
    const paths: Record<string, string> = {}
    report.host = {
        os: platform(),
        arch: arch(),
        avx2: existsSync('/proc/cpuinfo') && readFileSync('/proc/cpuinfo', 'utf8').includes('avx2'),
        memory: totalmem(),
        disk: disk.bsize * disk.bavail
    }
    report.versions = { node: process.version }
    report.paths = paths
    for (const name of ['acton', 'bazel']) {
        paths[name] = spawnSync('which', [name], { encoding: 'utf8' }).stdout?.trim()
        const res = spawnSync(name, ['--version'], { encoding: 'utf8' })
        report.versions[name] = res.stdout?.trim()
        if (res.status !== 0 || res.stdout.trim().split(/\s+/)[1] !== (name === 'bazel' ? '9.3.1' : '1.2.1'))
            throw new ToolError(5, 'TOOL_VERSION', 'Check ' + name + ' on PATH', {
                status: res.status,
                signal: res.signal
            })
    }
    if (existsSync('rattle-tolk.json')) {
        const c = compiler(project)
        report.revision = c.revision
        const m = loadManifest(project)
        inputs(project, m, json(join(project, m.model, 'generated/schema.json')))
    }
}

function initialize() {
    const names = checkManifestToml(project)
    if (!names.length) usage('Declare a source contract in Acton.toml')
    const inspection = mkdtempSync(join(tmpdir(), 'rattle tolk init '))
    try {
        const build = prepareActon(project, join(inspection, 'project'))
        inspectContracts(build, names)
    } finally {
        rmSync(inspection, { recursive: true, force: true })
    }
    if (!existsSync('rattle-tolk.json')) {
        const roles: Manifest['roles'] = { issuer: { treasury: 'issuer' } }
        for (const n of names) roles[n] = { contract: n }
        const initial = Object.fromEntries(names.map((n) => [n, {}]))
        save('rattle-tolk.json', {
            schema: 1,
            profile: report.profile,
            manifest: 'Acton.toml',
            model: 'verification',
            roles,
            cases: [
                {
                    id: 'imported',
                    test: 'test imported',
                    deploy: names,
                    initial,
                    roots: [{ from: 'issuer', to: names[0], type: 'ReplaceMe', args: [] }]
                }
            ],
            routes: [],
            limits: { transactionsPerCase: 256, traceBytesPerCase: 16777216 }
        })
    }
    const skeleton = join(base, 'examples/single/verification')
    for (const f of [
        '.bazelversion',
        'MODULE.bazel',
        'model/BUILD.bazel',
        'BUILD.bazel',
        'model/src/lib.rt',
        'model/specs/Lib.antt',
        'model/proofs/Lib.antt',
        'src/main.rt'
    ]) {
        const dst = join('verification', f)
        if (lstatSync(dst, { throwIfNoEntry: false })) continue
        let parent = dirname(dst)
        while (parent !== '.') {
            if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink())
                usage('Unexpected symlink ' + parent)
            parent = dirname(parent)
        }
        mkdirSync(dirname(dst), { recursive: true })
        if (f.endsWith('.rt') || f.endsWith('.antt'))
            writeFileSync(
                dst,
                (f.endsWith('.rt') ? '//' : '--') +
                    ' Define the imported transition and its obligations here\n',
                { flag: 'wx' }
            )
        else cpSync(join(skeleton, f), dst, { force: false, errorOnExist: true })
    }
    report.next = 'Review rattle-tolk.json and add verification/scope.json and verification/obligations.json'
}

function compare(
    build: string,
    m: Manifest,
    schema: Schema,
    file: string,
    selected?: string,
    original?: Record<string, any>
) {
    start('compare')
    const cases = m.cases
    if (selected && !cases.some((c) => c.id === selected)) usage('Unknown case')
    const hashes = artifacts(build, schema, true)
    if (!run && canonical(hashes) !== canonical(report.code))
        throw new ToolError(5, 'BUNDLE_INTEGRITY', 'Recorded code hashes differ from the build')
    const traces = cases.map((c) => {
        report.case = c.id
        return readCase(build, c, m)
    })
    const normalized = traces.map((rows) =>
        rows.map((o) => {
            const msg = o.raw.inMessage!,
                info = msg.info,
                d = o.raw.description
            if (info.type !== 'internal' || d.type !== 'generic' || d.computePhase.type !== 'vm')
                throw new ToolError(5, 'TRACE_PHASE', o.lt)
            return {
                trace: o.traceIndex,
                lt: o.lt,
                parent: o.parent,
                children: o.children,
                code: o.code.hash().toString('hex'),
                pre: o.pre?.hash().toString('hex') ?? null,
                post: o.post.hash().toString('hex'),
                from: info.src.toRawString(),
                to: info.dest.toRawString(),
                body: msg.body.hash().toString('hex'),
                value: info.value.coins.toString(),
                bounce: info.bounce,
                bounced: info.bounced,
                exit: d.computePhase.exitCode,
                aborted: d.aborted,
                action: d.actionPhase?.resultCode ?? null,
                sends: o.actions.map((a) => [
                    a.dest.toRawString(),
                    a.bounce,
                    a.mode,
                    a.value.toString(),
                    a.body.hash().toString('hex')
                ])
            }
        })
    )
    const observations = sha(canonical(normalized))
    if (!run && report.observations !== observations)
        throw new ToolError(5, 'BUNDLE_INTEGRITY', 'Saved observations differ from the traces')
    report.observations = observations
    if (run) save(join(dir, 'observations.json'), normalized)
    const deployments = cases.map(() => new Map<string, string>())
    const plans = cases.map((c, i) => {
        report.case = c.id
        return prepareCase(c, m, schema, traces[i], hashes, deployments[i])
    })
    if (original) {
        const complete =
            original.traceCheck === 'matched' ? cases.length : cases.findIndex((c) => c.id === original.case)
        const coverage = Object.fromEntries(cases.slice(0, complete).map((c, i) => [c.id, plans[i].coverage]))
        if (complete < 0 || canonical(coverage) !== canonical(original.coverage))
            throw new ToolError(5, 'BUNDLE_INTEGRITY', 'Recorded coverage differs from the traces')
    }
    const tests = junitCases(join(build, 'junit'))
    try {
        requireAssertions(m, schema, report.getterAssertions, deployments, !run)
    } finally {
        if (run) save(join(dir, 'assertions.json'), report.getterAssertions)
    }
    report.additionalTests = tests
        .filter((test) => !cases.some((c) => c.test === test))
        .map((test) => ({ test, passed: true, modelCovered: false }))
    report.uncheckedAmounts = cases.flatMap((c) =>
        c.roots.flatMap((r, i) => (r.valueNano === undefined ? [c.id + '/roots/' + i] : []))
    )
    for (const [i, c] of cases.entries()) {
        if (selected && selected !== c.id) continue
        report.case = c.id
        report.coverage[c.id] = plans[i]((r) => callOracle(file, schema, r))
    }
    delete report.case
    report.traceCheck = 'matched'
    done()
}

function main() {
    for (const path of [
        '.rattle-tolk',
        '.rattle-tolk/models',
        '.rattle-tolk/runs',
        'verification',
        'rattle-tolk.json'
    ]) {
        if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
            usage('Unexpected project symlink ' + path)
    }
    const { positionals: args, values: opts } = parseArgs({
        args: process.argv.slice(3),
        allowPositionals: true,
        options: {
            json: { type: 'boolean' },
            template: { type: 'string' },
            check: { type: 'boolean' },
            update: { type: 'boolean' },
            case: { type: 'string' },
            dev: { type: 'boolean' }
        }
    })
    if (command === 'help' || command === '--help') {
        report.commands = [
            'doctor',
            'new PATH --template single|pair|evaa',
            'init .',
            'build',
            'generate [--check]',
            'lock --update',
            'prove',
            'test [--dev]',
            'check',
            'replay BUNDLE --case ID'
        ]
        return
    }
    if (!process.versions.node.startsWith('24.'))
        throw new ToolError(5, 'NODE_VERSION', 'Expected Node.js 24')
    if (
        (opts.dev && command !== 'test') ||
        (opts.check && command !== 'generate') ||
        (opts.update && command !== 'lock') ||
        (opts.case && command !== 'replay') ||
        (opts.template && command !== 'new')
    )
        usage('Unexpected option')
    if (command === 'new') {
        if (!opts.template || !['single', 'pair', 'evaa'].includes(opts.template) || args.length !== 1)
            usage('new PATH --template single|pair|evaa')
        const dest = resolve(args[0])
        if (lstatSync(dest, { throwIfNoEntry: false })) usage('Destination already exists')
        // The BUSL port lives in the matching source checkout, outside the CLI archive
        const research = opts.template === 'evaa'
        const release = research && existsSync(join(base, 'REVISION')) ? compiler(project) : undefined
        const root = release ? join(release.root, 'tools/tolk') : base
        const template = join(root, research ? 'research' : 'examples', opts.template)
        const lockPath = 'verification/toolchain.lock.json'
        const pin = release && readLock(join(template, lockPath))
        mkdirSync(dest)
        cpSync(template, dest, {
            recursive: true,
            filter: (f) =>
                !/\/(?:\.rattle|\.rattle-tolk|\.acton|bazel-[^/]+|build|wrappers|gen|node_modules|MODULE\.bazel\.lock)$/.test(
                    f
                )
        })
        if (release && pin)
            save(join(dest, lockPath), { ...pin, revision: release.revision, compiler: release.hash })
        report.project = dest
        return
    }
    if (command === 'init') {
        if (args.length > 1 || (args.length && args[0] !== '.')) usage('init .')
        initialize()
        return
    }
    if (command === 'doctor') {
        doctor()
        return
    }
    if (command === 'replay') {
        if (args.length !== 1 || !opts.case) usage('replay BUNDLE --case ID')
        start('replay')
        const saved = openBundle(project, resolve(args[0]))
        const manifest = loadManifest(saved.dir),
            build = join(saved.dir, 'build')
        const schema = resolveSchema(build, manifest)
        if (schemaDigest(schema).toString('hex') !== saved.report.interface)
            throw new ToolError(5, 'BUNDLE_SCHEMA', 'Unexpected interface')
        report.model = saved.report.model
        report.modelProof = saved.report.modelProof
        report.originalRun = saved.report.runId
        for (const k of [
            'versions',
            'revision',
            'obligations',
            'assumptions',
            'unchecked',
            'getterAssertions',
            'observations',
            'driver',
            'interface',
            'code',
            'dev',
            'manifest',
            'sources'
        ])
            report[k] = saved.report[k]
        done()
        compare(build, manifest, schema, saved.model.file, opts.case, saved.report)
        return
    }
    if (args.length || !['build', 'generate', 'lock', 'prove', 'test', 'check'].includes(command))
        usage('Run rattle-tolk help')
    if (command === 'lock' && !opts.update) usage('Use lock --update')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    run = true
    const snapshot = join(work, 'project')
    copyActon(project, snapshot)
    const m = loadManifest(snapshot)
    report.manifest = digest(join(snapshot, 'rattle-tolk.json'))
    start('build')
    const acton = spawnSync('which', ['acton'], { encoding: 'utf8' }).stdout.trim()
    const pins = json(join(base, 'fixtures/baseline.json'))
    if (!acton || digest(acton) !== pins.actonSha256)
        throw new ToolError(5, 'ACTON_VERSION', 'Expected the pinned Acton executable')
    report.versions = { node: process.version, acton: pins.acton, tolk: pins.tolk, bazel: '9.3.1' }
    const build = buildActon(snapshot, m)
    const schema = resolveSchema(build, m)
    validateFields(m, schema)
    for (const [i, c] of m.cases.entries())
        for (const [j, root] of c.roots.entries()) {
            if (!root.bodyBoc64) continue
            const contract = schema.contracts.find((t) => t.name === m.roles[root.to].contract)!
            const path = '/cases/' + i + '/roots/' + j + '/bodyBoc64'
            try {
                messageFields(contract, Cell.fromBase64(root.bodyBoc64), false)
            } catch (e) {
                if (e instanceof ToolError) throw e
                throw new ToolError(2, 'UNSUPPORTED', 'Invalid raw message', { path })
            }
        }
    report.interface = schemaDigest(schema).toString('hex')
    report.code = artifacts(build, schema)
    report.driver = treeDigest(join(base, 'src'), files(join(base, 'src')))
    report.sources = treeDigest(dirname(build), files(dirname(build), ['build', 'wrappers', 'gen']))
    done()
    if (command === 'build') return
    if (['prove', 'test', 'check'].includes(command) && !existsSync('verification/obligations.json'))
        throw new ToolError(
            3,
            'MODEL_MISSING',
            'Implement verification/model/src/lib.rt and verification/src/main.rt'
        )
    start('generate')
    generate(project, schema, command !== 'generate' || !!opts.check)
    done()
    if (command === 'generate') return
    start('lock')
    const input = inputs(
        project,
        m,
        schema,
        command === 'lock',
        command === 'lock' ? undefined : join(work, 'verification')
    )
    report.obligations = input.scope
    report.assumptions = [
        'The RTK1 adapter supplies the decoded fields and address comparisons',
        'The local emulator uses the selected network configuration'
    ]
    report.unchecked = [
        'Tolk equivalence',
        'Getter semantics outside the Acton assertions',
        'Network delivery and fees'
    ]
    if (command === 'lock') report.lock = input.lock
    report.revision = input.tool.revision
    done()
    if (command === 'lock') return
    retainInputs(input, dir)
    if (command !== 'test') {
        start('prove')
        prove(project, input, join(dir, 'bazel.log'))
        done()
    }
    start('model')
    const model = localModel(project, input.key, input.lock)
    done()
    report.model = model.proof
    report.dev = !!opts.dev
    report.modelProof = opts.dev ? 'unproved' : 'proved'
    if (command === 'prove') return
    start('test')
    testActon(build)
    report.getterAssertions = readAssertions(dirname(build), m, schema)
    capture(dir, build, schema)
    captured = true
    done()
    compare(join(dir, 'build'), m, schema, model.file)
    if (command === 'check') report.status = 'pass'
}

try {
    main()
} catch (e) {
    const err =
        e instanceof ToolError
            ? e
            : new ToolError(
                  stage === 'arguments' && e instanceof TypeError ? 2 : 5,
                  'TOOL_FAILURE',
                  String(e)
              )
    measure()
    report.status = 'fail'
    report.stages[stage] = 'failed'
    if (err.code === 'PROOF_REJECTED') report.modelProof = 'rejected'
    if (stage === 'compare') report.traceCheck = err.exit === 4 ? 'mismatch' : 'incomplete'
    const {
        case: id,
        traceIndex,
        lt,
        instance,
        message,
        causalPath,
        lastMatchingStep,
        uncheckedSuffix,
        shortestFailingPrefix,
        fullTrace,
        ...details
    } = err.details
    Object.assign(report, {
        case: id ?? report.case,
        traceIndex,
        lt,
        instance,
        message,
        causalPath,
        lastMatchingStep,
        uncheckedSuffix,
        shortestFailingPrefix,
        fullTrace,
        error: { code: err.code, stage, message: err.message, ...details }
    })
    process.exitCode = err.exit
} finally {
    rmSync(work, { recursive: true, force: true })
    if (run) {
        const relative = '.rattle-tolk/runs/' + runId
        report.report = relative + '/report.json'
        if (captured)
            report.replay =
                'rattle-tolk replay ' +
                relative +
                '/bundle.json --case ' +
                (report.case ?? Object.keys(report.coverage)[0])
        save(join(dir, 'report.json'), report)
        if (captured) bundle(dir, report)
        symlinkSync(runId, dir + '.link')
        renameSync(dir + '.link', join(dirname(dir), 'latest'))
    }
    console.log(JSON.stringify(report, null, process.argv.includes('--json') ? 0 : 2))
}
