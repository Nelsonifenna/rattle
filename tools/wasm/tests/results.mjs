import { counterTrace, mutate } from './counter/check.mjs'
import { isDeepStrictEqual } from 'node:util'
import { createHash as sha256 } from 'node:crypto'
import { readFileSync } from 'node:fs'

const pilot = readFileSync(new URL('../../../spec/wasm/pilot.tsv', import.meta.url), 'utf8')
const hex = /^[0-9a-f]{64}$/

export function caseSource(suite, name) {
    const file =
        suite === 'counter'
            ? './counter/main.rt'
            : suite === 'reference'
              ? '../../../rattle/tests/first_programs/' + name + '/src/main.rt'
              : '../vendor/diagnostic/' + name + '/main.rs'
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    return name === 'mutant' ? mutate(source) : source
}

export const expectedCases = () => {
    const rows = pilot
        .trim()
        .split('\n')
        .slice(1)
        .map((line) => line.split('\t'))
    rows.push(['counter', 'original', 'returned 0', '', '', '0'])
    rows.push(['counter', 'mutant', 'returned 0', '', '', '0'])
    if (
        rows.length !== 41 ||
        new Set(rows.map(([suite, name]) => suite + '/' + name)).size !== 41 ||
        rows.filter(([suite]) => suite === 'reference').length !== 26 ||
        rows.filter(([suite]) => suite === 'diagnostic').length !== 13 ||
        rows.filter(([suite]) => suite === 'counter').length !== 2
    )
        throw Error('Invalid expected WASM cases')
    return rows
}

const stops = new Map([
    ['aborted: UserAbort', 'user-abort'],
    ['aborted: StackOverflow', 'overflow'],
    ['faulted: LossyCast', 'lossy-cast'],
    ['faulted: Overflow', 'overflow'],
    ['faulted: DivisionByZero', 'division-by-zero'],
    ['faulted: ShiftOutOfRange', 'shift-out-of-range']
])

export function expectedExit(outcome) {
    const reason = stops.get(outcome)
    if (reason) return { reason, code: 1 }
    if (typeof outcome === 'string' && /^returned (0|[1-9][0-9]*)$/.test(outcome)) {
        const code = Number(outcome.slice('returned '.length))
        if (Number.isSafeInteger(code)) return { reason: 'return', code }
    }
    throw Error('Unknown interpreter outcome ' + outcome)
}

function requireDigest(value, fail, label) {
    if (typeof value !== 'string' || !hex.test(value)) fail('missing ' + label + ' digest')
}

export function verifyCases(cases) {
    if (!Array.isArray(cases) || cases.length !== 41) throw Error('Expected all 41 WASM cases')
    const rows = expectedCases()
    for (let i = 0; i < rows.length; i++) {
        const [suite, name, outcome, stdout] = rows[i]
        const where = suite + '/' + name
        const fail = (reason) => {
            throw Error(where + ': ' + reason)
        }
        const item = cases[i]
        if (!item || item.suite !== suite || item.name !== name || item.status !== 'pass')
            fail('missing or failed expected case')

        for (const key of ['source', 'mir', 'module']) requireDigest(item[key], fail, key)
        if (item.source !== createHash(caseSource(suite, name))) fail('source digest mismatch')
        if (!Number.isInteger(item.traps) || item.traps !== 0) fail('unexpected fallback trap count')

        const interpreter = item.interpreter
        if (!interpreter || typeof interpreter !== 'object') fail('missing interpreter result')
        if (interpreter.outcome !== outcome) fail('unexpected interpreter outcome')
        requireDigest(interpreter.stdout, fail, 'interpreter stdout')
        if (stdout && interpreter.stdout !== stdout) fail('interpreter stdout mismatch')

        const node = item.node
        if (!node || typeof node !== 'object') fail('missing Node result')
        if (name === 'threads') {
            if (!isDeepStrictEqual(node, { reason: 'unsupported-import' }))
                fail('unexpected thread execution')
            continue
        }
        const { reason, code } = expectedExit(outcome)
        if (node.reason !== reason) fail('unexpected Node result')
        requireDigest(node.stdout, fail, 'Node stdout')
        if (node.stdout !== interpreter.stdout) fail('Node stdout mismatch')
        if (node.code !== code) fail('unexpected Node exit code')

        if (suite === 'reference') {
            const reference = readFileSync(
                new URL(`../../../rattle/tests/first_programs/${name}/expected.txt`, import.meta.url)
            )
            const expected = createHash(reference)
            if (interpreter.stdout !== expected) fail('reference stdout mismatch')
        }

        if (suite === 'counter') {
            const native = item.native
            if (!native || native.code !== 0 || native.stdout !== node.stdout) fail('native result mismatch')
            const trace = counterTrace(name)
            const difference =
                name === 'mutant'
                    ? {
                          request: 1,
                          expected: 'request=1 accepted=true last=1 count=7',
                          actual: 'request=1 accepted=true last=2 count=7'
                      }
                    : null
            if (!isDigestOf(node.stdout, trace)) fail('Counter output differs from expected trace')
            if (!isDeepStrictEqual(item.firstDifference, difference)) fail('wrong first Counter difference')
        }
    }
}

function createHash(bytes) {
    return sha256('sha256').update(bytes).digest('hex')
}

function isDigestOf(actual, bytes) {
    return actual === createHash(bytes)
}
