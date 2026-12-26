import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const root = import.meta.dirname
export const read = path => readFileSync(join(root, path), 'utf8')
export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
export const digest = path => sha(readFileSync(join(root, path)))

export const versions = {
    base: 'providers/base', wider: 'providers/wider', narrower: 'providers/narrower',
    max: 'max/providers/strong', maxWeak: 'max/providers/weak',
    sum: 'sum/providers/strong', sumWeak: 'sum/providers/weak'
}

function describe(file) {
    const source = read(file)
    const clauses = []
    let call
    const lines = source.split('\n')
    for (const [i, line] of lines.entries()) {
        const match = line.match(/^\s+(requires|ensures) \{ (.*) \}$/)
        if (match) clauses.push({ kind: match[1], text: match[2], file, line: i + 1 })
        if (line.trim().startsWith('provider::f(')) call = { file, line: i + 1, text: line.trim() }
    }
    return { file, sha256: sha(source), clauses, call }
}

export function fixtures() {
    const providers = {}
    for (const [name, dir] of Object.entries(versions)) {
        const source = describe(dir + '/src/lib.rt')
        const proof = digest(dir + '/proofs/Lib.antt')
        const build = digest(dir + '/BUILD.bazel')
        providers[name] = { ...source, proof, build, revision: sha([source.sha256, proof, build].join('\n')) }
    }
    const proof = digest('proofs/Lib.antt')
    const clients = []
    function client(id, file, version, base, original, control = false) {
        const source = describe(file)
        if (!source.call) throw new Error('Missing client call in ' + file)
        clients.push({ id, source, proof, version, base, original, control })
    }
    for (const version of ['base', 'wider', 'narrower']) {
        for (const name of ['under50', 'keep75', 'under100']) {
            client(version + '_' + name, 'sources/' + name + '.rt', version, 'base', 'base_' + name)
        }
    }
    client('changed_caller', 'sources/weakened-under100.rt', 'narrower', 'base', 'base_under100', true)
    client('max_strong', 'max/keep.rt', 'max', 'max', 'max_strong')
    client('max_weak', 'max/keep.rt', 'maxWeak', 'max', 'max_strong')
    client('max_restored', 'max/keep.rt', 'max', 'max', 'max_strong', true)
    for (const name of ['sum10', 'total_of']) {
        const file = 'sum/' + name + '.rt'
        client('strong_' + name, file, 'sum', 'sum', 'strong_' + name)
        client('weak_' + name, file, 'sumWeak', 'sum', 'strong_' + name)
    }
    const settings = Object.fromEntries(['check.mjs', 'claims.mjs', 'check.test.mjs',
        'BUILD.bazel', 'callers.bzl', 'MODULE.bazel', 'MODULE.bazel.lock',
        '.bazelversion', '.rattle-version', '.rattle-build.json', 'max/BUILD.bazel', 'sum/BUILD.bazel']
        .map(file => [file, digest(file)]))
    return { providers, clients, settings }
}

// These four witnesses describe the fixtures below. A different clause needs its own argument.
function matches(source, requires, ensures) {
    const clauses = source.clauses
    const expected = [...requires.map(text => ['requires', text]), ...ensures.map(text => ['ensures', text])]
    return clauses.length === expected.length &&
        clauses.every(({ kind, text }, i) => kind === expected[i][0] && text === expected[i][1])
}

export function witness(client, providers) {
    const { id, source, version, base } = client
    const before = providers[base]
    const after = providers[version]
    const call = source.call.text
    if (id === 'narrower_keep75' || id === 'narrower_under100') {
        const fixed = id === 'narrower_keep75'
        const input = fixed ? 75 : 50
        if (!matches(before, ['input < 100'], ['input ≤ result']) ||
            !matches(after, ['input < 50'], ['input ≤ result']) ||
            !matches(source, fixed ? [] : ['input < 100'], fixed ? ['75 ≤ result'] : ['input ≤ result']) ||
            call !== (fixed ? 'provider::f(75)' : 'provider::f(input)') ||
            !(input < 100 && !(input < 50))) return
        return { input, goal: 'f-requires', condition: 'input < 50', binding: fixed ? 'input = 75' : 'input = args.input',
            reason: 'The original call accepts ' + input + '. The new precondition requires ' + input + ' < 50.' }
    }
    if (id === 'max_weak') {
        const bounds = '(x ≤ result) × (y ≤ result)'
        const inputs = [2, 3]
        const result = 4
        if (!matches(before, [], [bounds, '(result ≡ x) ⊎ (result ≡ y)']) || !matches(after, [], [bounds]) ||
            !matches(source, [], ['result ≡ 3']) || call !== 'provider::f(2, 3)' ||
            !inputs.every(n => n <= result) || inputs.includes(result) || result === Math.max(...inputs)) return
        return { inputs, permittedResult: result, goal: 'returns', condition: 'result ≡ 3', binding: 'result = f.result',
            reason: 'The weaker contract permits 4 for max(2, 3). The caller requires 3.' }
    }
    if (id === 'weak_total_of') {
        const sum = 'a + b + c + d + e + f + g + h'
        const condition = 'result ≡ ' + sum
        const names = sum.split(' + ')
        const inputs = [100, 0, 0, 0, 0, 0, 0, 0]
        const total = inputs.reduce((a, b) => a + b)
        const result = total + 1
        if (!matches(before, [], [condition]) || !matches(after, [], [sum + ' < 100 → ' + condition]) ||
            !matches(source, [], [condition]) || call !== 'provider::f(' + names.join(', ') + ')' ||
            total < 100 || result === total || result > 65535) return
        const binding = [...names.map(n => n + ' = args.' + n), 'result = f.result'].join(', ')
        return { inputs, total, permittedResult: result, goal: 'returns', condition, binding,
            reason: 'The weaker contract permits 101 when the inputs total 100. The caller requires 100.' }
    }
}

export function classify(result, client, providers) {
    if (result.blocked) return { status: 'BLOCKED', reason: result.blocked }
    if (result.exit === 0 && result.artifacts) return { status: 'PASS', reason: 'The client proof passed.' }
    const expected = witness(client, providers)
    const call = client.source.call
    const lines = result.output.split('\n')
    const goals = lines.filter(line => /^ +goal /.test(line))
    const errors = lines.filter(line => line.startsWith('error: '))
    const budget = /exhausted|timed out|memory limit|proof budget|out of fuel/i.test(result.output)
    if (!budget && expected && result.exit === 1 && errors.length === 1 && goals.length === 1 &&
        errors[0] === "error: `keep` has goals that its tactic doesn't prove" &&
        lines.some(line => line.includes('Checking the theorem of //:' + client.id + ' failed:')) &&
        lines.some(line => line.startsWith(' --> ' + call.file + ':')) &&
        goals[0].trim() === 'goal ' + expected.goal + ', line ' + call.line + ' : ⟦' + expected.condition + '⟧ where ' + expected.binding) {
        return { status: 'FAIL', reason: expected.reason, witness: { ...expected, runtimeObserved: false }, goal: goals[0].trim() }
    }
    return { status: 'INCONCLUSIVE', reason: 'The proof stopped without a matching witness.', goals: goals.map(s => s.trim()) }
}

export function decision(results) {
    if (!results.length || results.some(r => r.status === 'BLOCKED')) return 'BLOCKED'
    if (results.some(r => r.status === 'FAIL')) return 'FAIL'
    return results.every(r => r.status === 'PASS') ? 'PASS' : 'INCONCLUSIVE'
}
