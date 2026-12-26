import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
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
        ['keep75.rt', 'other.rt']
    ]) {
        const output = failure.output.replace(before, after)
        assert.equal(classify({ exit: 1, output }, fixed, providers).status, 'INCONCLUSIVE', output)
    }
    const changed = structuredClone(providers)
    changed.narrower.clauses[0].text = 'input < 60'
    assert.equal(classify(failure, fixed, changed).status, 'INCONCLUSIVE')
})

test('Accept either theorem of the caller and keep one witness when both fail', () => {
    const { clients, providers } = fixtures()
    const fixed = clients.find(c => c.id === 'narrower_keep75')
    const library = failure.output
    const tests = library.replace('keep75 failed', 'keep75.tests failed')
    for (const output of [tests, library + '\n' + tests, tests + '\n' + library]) {
        const result = classify({ exit: 1, output }, fixed, providers)
        assert.equal(result.status, 'FAIL', output)
        assert.equal(result.witness.input, 75)
    }
    const different = tests.replace('input = 75', 'input = 73')
    assert.equal(classify({ exit: 1, output: library + '\n' + different }, fixed, providers).status, 'INCONCLUSIVE')
})

test('Keep open goals and proof budgets separate from build failures', () => {
    const { clients, providers } = fixtures()
    const fixed = clients.find(c => c.id === 'narrower_keep75')
    const header = failure.output.split('\n')[0]
    for (const output of [
        failure.output + '\nproof budget exhausted',
        failure.output.replace('input = 75', 'input = 52'),
        header + '\nerror: proof budget exhausted'
    ]) assert.equal(classify({ exit: 1, output }, fixed, providers).status, 'INCONCLUSIVE', output)
    for (const result of [
        { blocked: 'missing tool' },
        { exit: 37, output: 'FATAL: bazel crashed due to an internal error' },
        { exit: 3, output: failure.output },
        { exit: 1, output: 'open goal returns' },
        { exit: 1, output: 'ERROR: No space left on device' },
        { exit: 1, output: header + '\nerror: compiler failed' },
        { exit: 1, output: failure.output.replace('narrower_keep75', 'base_keep75') },
        { exit: 1, output: failure.output.replace('keep75 failed', 'keep75.tests.extra failed') },
        { exit: 1, output: failure.output + '\n' + failure.output.replace('narrower_keep75', 'base_keep75') },
        { exit: 0, output: 'Analysis succeeded' }
    ]) assert.equal(classify(result, fixed, providers).status, 'BLOCKED', result.output)
})

test('Block the decision when another build action fails beside a rejected proof', () => {
    const { clients, providers } = fixtures()
    const fixed = clients.find(c => c.id === 'narrower_keep75')
    const library = failure.output
    const tests = library.replace('keep75 failed', 'keep75.tests failed')
    const footer = 'Target //:narrower_keep75 failed to build\nERROR: Build did NOT complete successfully'
    for (const other of [
        'ERROR: BUILD.bazel:3:14: Compiling the object of //:narrower_keep75 failed: (Exit 1)',
        'LLVM ERROR: IO failure on output stream: No space left on device',
        'ERROR: /work/BUILD:3:14: Linking //:narrower_keep75.tests failed: (Exit 1)',
        'ERROR: Build failed to start',
        'FATAL: bazel crashed due to an internal error',
        'error: compiler failed',
        'Target //:base_keep75 failed to build',
        tests.replace('Exit 1', 'Exit 37')
    ]) {
        for (const parts of [[other, library], [library, other], [library, other, tests]]) {
            const output = [...parts, footer].join('\n')
            const mixed = { exit: 1, output }
            const result = classify(mixed, fixed, providers)
            assert.equal(result.status, 'BLOCKED', output)
            assert.equal(result.witness, undefined)
            assert.match(result.reason, /narrower_keep75\.log/)
            const report = evaluate(fixtures(), id => id === fixed.id ? mixed : pass)
            assert.equal(report.regression, 'BLOCKED')
            assert.equal(report.decisions.narrower, 'BLOCKED')
        }
    }
    const output = [tests, 'Target //:narrower_keep75.tests failed to build', library, footer].join('\n')
    assert.equal(classify({ exit: 1, output }, fixed, providers).status, 'FAIL')
})

test('One crashed caller blocks the upgrade even if another caller lost a guarantee', () => {
    const crash = { exit: 37, output: 'FATAL: bazel crashed due to an internal error' }
    for (const id of ['wider_under50', 'narrower_under50']) {
        const report = evaluate(fixtures(), target => {
            if (target === id) return crash
            return target === 'narrower_keep75' ? failure : pass
        })
        assert.equal(report.results.find(r => r.id === id).status, 'BLOCKED')
        assert.equal(report.results.find(r => r.id === 'narrower_keep75').status, 'FAIL')
        assert.equal(report.decisions[id.split('_')[0]], 'BLOCKED')
        assert.equal(report.regression, 'BLOCKED')
    }
})

test('Reject reports inside the caller project before creating the first directory', t => {
    const temp = mkdtempSync(join(tmpdir(), 'caller-out-'))
    t.after(() => rmSync(temp, { recursive: true, force: true }))
    const link = join(temp, 'project')
    symlinkSync(root, link, 'dir')
    const folder = 'test-report-' + process.pid
    const child = join(root, folder)
    assert.equal(existsSync(child), false)
    t.after(() => rmSync(child, { recursive: true, force: true }))
    for (const parent of [root, link]) {
        const args = ['check.mjs', '--source', join(temp, 'absent'), '--out', join(parent, folder, 'nested')]
        const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
        assert.equal(result.status, 2)
        assert.match(result.stderr, /outside the caller project/)
        assert.equal(existsSync(child), false)
    }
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
