import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { expectedExit, verifyCases } from './results.mjs'

test('Keep the interpreter fault in the report and reject unknown outcomes', () => {
    for (const [outcome, reason] of [
        ['aborted: UserAbort', 'user-abort'],
        ['aborted: StackOverflow', 'overflow'],
        ['faulted: LossyCast', 'lossy-cast'],
        ['faulted: Overflow', 'overflow'],
        ['faulted: DivisionByZero', 'division-by-zero'],
        ['faulted: ShiftOutOfRange', 'shift-out-of-range']
    ])
        assert.deepEqual(expectedExit(outcome), { reason, code: 1 })
    assert.deepEqual(expectedExit('returned 197'), { reason: 'return', code: 197 })
    for (const bad of [
        'faulted: Unknown',
        'aborted: Overflow',
        'returned',
        'returned 0 later',
        'returned 1.5'
    ])
        assert.throws(() => expectedExit(bad), /Unknown interpreter outcome/)
})

test('Validate the report and reject independent case mutations', () => {
    const cases = JSON.parse(readFileSync('wasm-summary.json')).cases
    verifyCases(cases)
    const edits = [
        [
            (rows) => {
                rows[0].source = rows[1].source
            },
            /reference\/bank: source digest mismatch/
        ],
        [
            (rows) => {
                rows.find((row) => row.name === 'threads').node.code = 0
            },
            /diagnostic\/threads: unexpected thread execution/
        ],
        [
            (rows) => {
                rows[0].name = 'unknown'
            },
            /reference\/bank: missing or failed expected case/
        ],
        [
            (rows) => {
                delete rows[0].mir
            },
            /reference\/bank: missing mir digest/
        ],
        [
            (rows) => {
                rows[0].node.reason = 'trap'
            },
            /reference\/bank: unexpected Node result/
        ],
        [
            (rows) => {
                rows.at(-1).firstDifference.request = 3
            },
            /counter\/mutant: wrong first Counter difference/
        ],
        [
            (rows) => {
                delete rows[0].interpreter
            },
            /reference\/bank: missing interpreter result/
        ],
        [
            (rows) => {
                delete rows[0].node
            },
            /reference\/bank: missing Node result/
        ],
        [
            (rows) => {
                rows[0].traps = 1
            },
            /reference\/bank: unexpected fallback trap count/
        ],
        [
            (rows) => {
                rows[0].interpreter.stdout = '0'.repeat(64)
            },
            /reference\/bank: interpreter stdout mismatch/
        ],
        [
            (rows) => {
                rows.at(-2).native.code = 1
            },
            /counter\/original: native result mismatch/
        ],
        [
            (rows) => {
                rows.at(-2).firstDifference = {}
            },
            /counter\/original: wrong first Counter difference/
        ]
    ]
    for (const [edit, reason] of edits) {
        const changed = structuredClone(cases)
        edit(changed)
        assert.throws(() => verifyCases(changed), reason)
    }
})

test('Require the complete ordered case set', () => {
    const rows = JSON.parse(readFileSync('wasm-summary.json')).cases
    assert.equal(rows.length, 41)
    const incomplete = structuredClone(rows)
    incomplete.pop()
    assert.throws(() => verifyCases(incomplete), /Expected all 41/)
    const duplicate = structuredClone(rows)
    duplicate[0] = duplicate[1]
    assert.throws(() => verifyCases(duplicate), /reference\/bank: missing or failed expected case/)
})
