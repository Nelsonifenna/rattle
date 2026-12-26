import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { classify, decision, fixtures, root, witness } from './claims.mjs'
import { evaluate } from './check.mjs'

const pass = { exit: 0, artifacts: { theorem: 'sample' }, output: '' }
const failure = {
    exit: 1,
    output: [
        'ERROR: Checking the theorem of //:narrower_keep75 failed: (Exit 1)',
        "error: `keep` has goals that its tactic doesn't prove",
        ' --> sources/keep75.rt:2:1',
        '    goal f-requires, line 5 : ⟦input < 50⟧ where input = 75'
    ].join('\n')
}

test('Tie a refusal to the actual condition and the client that calls the library', () => {
    const { clients, providers } = fixtures()
    const fixed = clients.find(c => c.id === 'narrower_keep75')
    const result = classify(failure, fixed, providers)
    assert.equal(result.status, 'FAIL')
    assert.equal(result.witness.input, 75)
    assert.equal(result.witness.runtimeObserved, false)
    for (const [before, after] of [
        ['< 50', '< 75'], ['= 75', '= 74'], ['line 5', 'line 6'], ['f-requires', 'returns'],
        ['narrower_keep75', 'base_keep75'], ['keep75.rt', 'other.rt']
    ]) {
        const output = failure.output.replace(before, after)
        assert.equal(classify({ exit: 1, output }, fixed, providers).status, 'INCONCLUSIVE', output)
    }
    const changed = structuredClone(providers)
    changed.narrower.clauses[0].text = 'input < 60'
    assert.equal(classify(failure, fixed, changed).status, 'INCONCLUSIVE')
})

test('An open goal or exhausted proof budget cannot establish a lost guarantee', () => {
    const { clients, providers } = fixtures()
    const fixed = clients.find(c => c.id === 'narrower_keep75')
    for (const result of [
        { exit: 3, output: failure.output },
        { exit: 1, output: failure.output + '\nproof budget exhausted' },
        { exit: 1, output: 'open goal returns' },
        { exit: 0, output: 'Analysis succeeded' }
    ]) assert.equal(classify(result, fixed, providers).status, 'INCONCLUSIVE')
    assert.equal(classify({ blocked: 'missing tool' }, fixed, providers).status, 'BLOCKED')
})

test('A provider, baseline or input problem blocks the affected clients', () => {
    for (const failed of ['provider-base', 'provider-narrower', 'base_keep75']) {
        const report = evaluate(fixtures(), id => id === failed ? failure : pass)
        const fixed = report.results.find(r => r.id === 'narrower_keep75')
        assert.equal(fixed.status, 'BLOCKED')
        assert.equal(report.decisions.narrower, 'BLOCKED')
        assert.equal(report.regression, 'BLOCKED')
    }
    const inputs = fixtures()
    const frozen = inputs.clients.find(c => c.id === 'narrower_under100')
    frozen.source = inputs.clients.find(c => c.id === 'changed_caller').source
    const report = evaluate(inputs, () => pass)
    assert.equal(report.results.find(r => r.id === frozen.id).status, 'BLOCKED')
    assert.equal(report.results.find(r => r.id === 'changed_caller').status, 'PASS')
})

test('A contract can permit a result the program never produced', () => {
    const { clients, providers } = fixtures()
    const find = id => witness(clients.find(c => c.id === id), providers)
    assert.equal(find('narrower_under100').input, 50)
    assert.equal(find('narrower_under50'), undefined)
    assert.equal(find('max_weak').permittedResult, 4)
    assert.equal(find('weak_total_of').total, 100)
    assert.equal(find('weak_total_of').permittedResult, 101)
    assert.equal(find('weak_sum10'), undefined)
    providers.sumWeak.clauses[0].text = providers.sum.clauses[0].text
    assert.equal(find('weak_total_of'), undefined)
})

test('Require the complete set of client checks even when every reported result passed', () => {
    const inputs = fixtures()
    const allPass = evaluate(inputs, () => pass)
    assert.equal(allPass.regression, 'FAIL')
    assert.equal(allPass.decisions.wider, 'PASS')
    inputs.clients = inputs.clients.filter(c => c.id !== 'wider_keep75')
    const incomplete = evaluate(inputs, () => pass)
    assert.equal(incomplete.regression, 'BLOCKED')
    assert.equal(incomplete.decisions.wider, 'BLOCKED')
    assert.equal(decision([]), 'BLOCKED')
    assert.equal(decision([{ status: 'INCONCLUSIVE' }]), 'INCONCLUSIVE')
})

test('Keep a missing compiler in the report and reject build options that skip checks', t => {
    const dir = mkdtempSync(join(tmpdir(), 'rattle-callers-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const out = join(dir, 'report')
    const run = args => spawnSync(process.execPath, ['check.mjs', ...args], { cwd: root, encoding: 'utf8' })
    assert.equal(run(['--source', join(dir, 'absent'), '--out', out]).status, 2)
    const result = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'))
    assert.equal(result.status, 'BLOCKED')
    assert.ok(result.reason.includes('absent'))
    for (const arg of ['--nobuild', '--build=false', '--output_groups=code'])
        assert.match(run([arg]).stderr, /Unknown option/)
})

test('Keep the contract inputs and the limits of each caller proof', () => {
    const report = evaluate(fixtures(), id => ({
        ...pass, artifacts: { ...pass.artifacts, contracts: id + '-contracts' }
    }))
    for (const result of report.results) {
        const scope = result.scope
        assert.equal(scope.target, '//:' + result.id)
        assert.equal(scope.assumes.core, '@rattle//library/core:core')
        assert.equal(scope.assumes.provider.contracts, 'provider-' + result.version + '-contracts')
        assert.equal(scope.assumes.provider.revision, result.after)
        assert.deepEqual(scope.omitted, ['other callers', 'linking', 'runtime output', 'compiled proof reuse'])
    }
})

test('Report unavailable output and invalid invocation as blocked without replacing a report', t => {
    const dir = mkdtempSync(join(tmpdir(), 'rattle-status-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const run = args => spawnSync(process.execPath, ['check.mjs', ...args], { cwd: root, encoding: 'utf8' })
    const out = join(dir, 'report')
    const report = join(out, 'results.json')
    assert.equal(run(['--source', join(dir, 'absent'), '--out', out]).status, 2)
    const previous = readFileSync(report)
    for (const args of [['--out', out], ['--out', join(report, 'child')], ['--nobuild']]) {
        const result = run(args)
        assert.equal(result.status, 2, result.stderr)
        assert.match(result.stderr, /^BLOCKED /)
        assert.deepEqual(readFileSync(report), previous)
    }
})
