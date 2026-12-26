#!/usr/bin/env node
import { deepStrictEqual } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { classify, decision, fixtures, read, root, sha, versions } from './claims.mjs'

const overrides = ['base', 'wider', 'narrower', 'maxWeak', 'sumWeak']
const refusals = new Set(['narrower_keep75', 'narrower_under100', 'max_weak', 'weak_total_of'])
const hash = file => sha(readFileSync(file))
const core = '@rattle//library/core:core'

function command(tool, args) {
    const run = spawnSync(tool, args, { cwd: root, encoding: 'utf8', timeout: 30000 })
    if (run.status !== 0) throw new Error(run.error?.message ?? run.stderr)
    return run.stdout.trim()
}

function tools(options) {
    const tag = read('.rattle-version').trim()
    const bazelVersion = read('.bazelversion').trim()
    const pin = JSON.parse(read('.rattle-build.json'))
    const prefix = process.env.RATTLE_PREFIX ?? join(homedir(), '.local')
    const source = realpathSync(options.source ?? join(prefix, 'share/rattle', tag, 'source'))
    const build = join(source, 'rattle/build')
    const revision = readFileSync(join(build, 'REVISION'), 'utf8').trim()
    const compiler = hash(join(build, 'rattle'))
    if (revision !== pin.revision || compiler !== pin.binarySha256)
        throw new Error('The installed compiler does not match ' + tag)
    if (command('git', ['-C', source, 'rev-parse', 'HEAD']) !== revision ||
        command('git', ['-C', source, 'status', '--porcelain', '--', 'rattle', 'antt', 'x86-model']))
        throw new Error('The installed build inputs differ from ' + tag)
    const bazel = options.bazel ?? process.env.PATH.split(':').map(dir => join(dir, 'bazel')).find(existsSync)
    if (!bazel || command(resolve(bazel), ['--version']) !== 'bazel ' + bazelVersion)
        throw new Error('Expected Bazel ' + bazelVersion)
    return {
        revision, tag, compiler, source, bazel: resolve(bazel), bazelVersion, bazelHash: hash(bazel),
        node: process.version, checkout: command('git', ['rev-parse', '--verify', 'HEAD']),
        modified: Boolean(command('git', ['status', '--porcelain', '--', '.']))
    }
}

function build(id, label, options, toolchain, out) {
    const args = ['--ignore_all_rc_files', '--max_idle_secs=60']
    if (options.outputBase) args.push('--output_base=' + resolve(options.outputBase))
    args.push('build', '--define=checked=off', '--lockfile_mode=error', '--jobs=2', '--noshow_progress',
        '--color=no', '--curses=no', '--override_module=rattle=' + join(toolchain.source, 'rattle'))
    if (options.offline) args.push('--repository_disable_download')
    args.push(label)
    const run = spawnSync(toolchain.bazel, args, {
        cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 3600000
    })
    const output = (run.stdout ?? '') + (run.stderr ?? '') + (run.error?.message ?? '')
    const log = id + '.log'
    writeFileSync(join(out, log), output, { flag: 'wx' })
    const result = { command: [toolchain.bazel, ...args], exit: run.status, log, output }
    if (run.error || run.signal) result.blocked = run.error?.message ?? run.signal
    if (run.status === 0) {
        const stem = label.slice(2).replace(':', '/').replace(/^\//, '')
        const files = ['contracts', 'typing', 'theorem']
        const artifacts = {}
        for (const kind of files) {
            const path = join(root, 'bazel-bin', stem + '.' + kind)
            if (!existsSync(path) || !statSync(path).size) {
                result.blocked = 'Missing ' + kind + ' for ' + label
                return result
            }
            artifacts[kind] = hash(path)
        }
        result.artifacts = artifacts
    }
    return result
}

export function evaluate(inputs, compile) {
    const providers = {}
    for (const [name, dir] of Object.entries(versions)) {
        const result = compile('provider-' + name, '//' + dir + ':provider')
        const { output, ...evidence } = result
        const status = result.exit === 0 && result.artifacts && !result.blocked ? 'PASS' : 'BLOCKED'
        providers[name] = { status, ...evidence }
    }
    const results = []
    for (const client of inputs.clients) {
        const { id, version, base, original, source, control } = client
        const reference = inputs.clients.find(c => c.id === original)
        const context = {
            id, version, control, call: source.call, client: source.sha256, proof: client.proof,
            before: inputs.providers[base].revision, after: inputs.providers[version].revision,
            oldClauses: inputs.providers[base].clauses, newClauses: inputs.providers[version].clauses,
            requirement: source.clauses,
            scope: {
                target: '//:' + id,
                assumes: {
                    core,
                    provider: {
                        target: '//' + versions[version] + ':provider',
                        revision: inputs.providers[version].revision,
                        contracts: providers[version].artifacts?.contracts ?? null
                    }
                },
                omitted: ['other callers', 'linking', 'runtime output', 'compiled proof reuse']
            }
        }
        let reason
        if (providers[base].status !== 'PASS' || providers[version].status !== 'PASS')
            reason = 'The provider proof failed.'
        else if (original !== id && results.find(r => r.id === original)?.status !== 'PASS')
            reason = 'The original client proof did not pass.'
        else if (id !== 'changed_caller' && (source.sha256 !== reference.source.sha256 || client.proof !== reference.proof))
            reason = 'The client or its proof changed.'
        if (reason) {
            results.push({ ...context, status: 'BLOCKED', reason })
            continue
        }
        const compiled = compile(id, context.scope.target)
        const { output, ...artifact } = compiled
        results.push({ ...context, ...artifact, ...classify(compiled, client, inputs.providers) })
    }
    const expected = new Set(['base', 'wider', 'narrower'].flatMap(version =>
        ['under50', 'under100', 'keep75'].map(name => version + '_' + name)))
    for (const id of ['changed_caller', 'max_strong', 'max_weak', 'max_restored',
        'strong_sum10', 'strong_total_of', 'weak_sum10', 'weak_total_of']) expected.add(id)
    const complete = results.every(item => expected.delete(item.id)) && expected.size === 0
    const decisions = Object.fromEntries(overrides.map(name => {
        const required = results.filter(item => !item.control && item.version === name)
        return [name, complete ? decision(required) : 'BLOCKED']
    }))
    const checks = results.map(({ id, status }) => {
        const expectedStatus = refusals.has(id) ? 'FAIL' : 'PASS'
        if (status === 'INCONCLUSIVE' || status === 'BLOCKED') return { status }
        return { status: status === expectedStatus ? 'PASS' : 'FAIL' }
    })
    const regression = complete ? decision(checks) : 'BLOCKED'
    return { providers, results, decisions, regression }
}

function outsideProject(path) {
    let dir = resolve(path)
    while (!existsSync(dir)) dir = dirname(dir)
    const parent = realpathSync(dir)
    if (parent === root || parent.startsWith(root + sep))
        throw new Error('Choose an output directory outside the caller project.')
}

function writeReport(options) {
    outsideProject(options.out ?? tmpdir())
    if (options.outputBase) outsideProject(options.outputBase)
    const out = options.out ? resolve(options.out) : mkdtempSync(join(tmpdir(), 'caller-check-'))
    if (options.out) {
        mkdirSync(dirname(out), { recursive: true })
        mkdirSync(out)
    }
    const report = {
        status: 'BLOCKED', mode: options.candidate ?? 'regression',
        directory: 'tools/contract-upgrade',
        revisionScheme: 'SHA-256 of the provider source, proof and BUILD file digests, in that order.',
        scope: 'Recheck each Rattle client and its AnTT proof against the provider and core contracts.',
        limits: ['No other callers or targets', 'No claim about linking or runtime output']
    }
    try {
        if (options.candidate && !overrides.includes(options.candidate))
            throw new Error('Unknown candidate ' + options.candidate)
        report.tools = tools(options)
        report.inputs = fixtures()
        const run = evaluate(report.inputs, (id, label) => build(id, label, options, report.tools, out))
        deepStrictEqual(fixtures(), report.inputs, 'Fixture inputs changed during the check')
        deepStrictEqual(tools(options), report.tools, 'The tools changed during the check')
        Object.assign(report, run)
        if (run.results.some(item => item.status === 'PASS' || item.status === 'FAIL')) {
            const path = join(root, 'bazel-bin/external/rattle+/library/core/core.contracts')
            const contracts = command('sha256sum', ['--', path]).split(' ')[0]
            if (!/^[a-f0-9]{64}$/.test(contracts)) throw new Error('Missing core contracts')
            report.core = { target: core, revision: report.tools.revision, contracts }
        }
        report.status = options.candidate ? run.decisions[options.candidate] : run.regression
        for (const item of run.results) {
            const place = item.call.file + ':' + item.call.line
            console.log(item.status, item.id, place, item.call.text, '–', item.reason)
            for (const goal of item.goals ?? (item.goal ? [item.goal] : [])) console.log('  ' + goal)
        }
    } catch (error) {
        report.reason = error.message
        console.error('BLOCKED', error.message)
    }
    const path = join(out, 'results.json')
    writeFileSync(path, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' })
    console.log(report.status, report.mode, path)
    return report.status
}

export function check(options) {
    try {
        return writeReport(options)
    } catch (error) {
        console.error('BLOCKED', error.message)
        return 'BLOCKED'
    }
}

if (import.meta.main) {
    try {
        const { values } = parseArgs({ options: {
            source: { type: 'string' }, bazel: { type: 'string' }, out: { type: 'string' },
            'output-base': { type: 'string' }, offline: { type: 'boolean' }, candidate: { type: 'string' }
        } })
        const status = check({ ...values, outputBase: values['output-base'] })
        process.exitCode = { PASS: 0, FAIL: 1, BLOCKED: 2, INCONCLUSIVE: 3 }[status] ?? 2
    } catch (error) {
        console.error('BLOCKED', error.message)
        process.exitCode = 2
    }
}
