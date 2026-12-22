import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export function verifyCases(cases) {
    const rows = readFileSync(new URL('../../../spec/wasm/pilot.tsv', import.meta.url), 'utf8')
        .trim()
        .split('\n')
        .slice(1)
        .map((s) => s.split('\t'))
    rows.push(['counter', 'original', 'returned 0'], ['counter', 'mutant', 'returned 0'])
    assert.equal(rows.length, 41)
    assert.equal(new Set(rows.map(([suite, name]) => suite + '/' + name)).size, 41)
    assert.equal(cases.length, 41)
    for (const [i, [suite, name, outcome, stdout, , traps]] of rows.entries()) {
        const c = cases[i]
        assert.deepEqual(
            [c.suite, c.name, c.status, c.interpreter.outcome, c.traps],
            [suite, name, 'pass', outcome, Number(traps || 0)]
        )
        for (const digest of [c.source, c.mir, c.module, c.interpreter.stdout])
            assert.match(digest, /^[0-9a-f]{64}$/)
        if (stdout) assert.equal(c.interpreter.stdout, stdout)
        if (['floats', 'threads', 'generics'].includes(name)) {
            assert.equal(c.node.reason, name === 'generics' ? 'fallback-trap' : 'unsupported-import')
            continue
        }
        assert.equal(c.node.stdout, c.interpreter.stdout)
        const reason =
            outcome === 'aborted: UserAbort'
                ? 'user-abort'
                : outcome === 'aborted: StackOverflow'
                  ? 'overflow'
                  : 'return'
        assert.equal(c.node.reason, reason)
        assert.equal(c.node.code, reason === 'return' ? Number(outcome.split(' ')[1]) : 1)
        if (suite === 'counter') {
            assert.deepEqual(c.native, { code: 0, stdout: c.node.stdout })
            if (name === 'mutant')
                assert.deepEqual(c.firstDifference, {
                    request: 1,
                    expected: 'request=1 accepted=true last=1 count=7',
                    actual: 'request=1 accepted=true last=2 count=7'
                })
            else assert.equal(c.firstDifference, null)
        }
    }
}
