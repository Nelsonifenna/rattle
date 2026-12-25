import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { branchReference, checkBranch, codeBocHex } from '../lib/branch-reference.ts'
import { controls, fragment, identify, locate, type Origin } from '../lib/fragment.ts'
import { model, read } from '../lib/data.ts'

const unknown = codeBocHex.replace('c02a', 'ff2a')
test('Stop before an unknown compare and keep the two verified instruction locations', () => {
    const full = locate(codeBocHex),
        partial = locate(unknown)
    assert.equal(full.stop, null)
    assert.deepEqual(
        full.prefix.map((r) => r.bitOffset),
        [0, 16, 24, 40, 48, 56, 64]
    )
    assert.deepEqual(
        partial.prefix.map((r) => r.instructionId),
        ['LDU', 'SWAP']
    )
    assert.equal(partial.stop?.bitOffset, 24)
    assert.equal(partial.stop?.nextByte, 255)
    assert.notEqual(full.codeCellHash, partial.codeCellHash)
    assert.equal(locate(codeBocHex.replace('9171', '9172')).stop?.bitOffset, 48)
    assert.equal(locate(codeBocHex.replace('d307', 'd306')).stop?.bitOffset, 0)
    assert.throws(() => locate(codeBocHex.slice(0, -2)), /ordinary single root/)
})

test('A byte equal to the immediate needs an independent declaration to be an operation tag', () => {
    const field: Origin = { source: 'input-slice', bitOffset: 0, bitWidth: 8, slot: 0 }
    assert.equal(identify(42, undefined, field).role, 'comparison-constant')
    assert.equal(identify(42, field).role, 'comparison-constant')
    assert.equal(identify(42, field, { ...field, bitOffset: 1 }).role, 'comparison-constant')
    assert.equal(identify(42, { ...field, slot: 1 }, field).role, 'comparison-constant')
    assert.equal(identify(42, field, field).role, 'declared-operation-tag')
})

test('The two VM traces leave the same three bits under distinct branch results', () => {
    const { rows } = branchReference()
    assert.deepEqual(
        rows.map((x) => [x.field, x.steps[5].bitOffset, x.returnedAt, x.result, x.gasUsed]),
        [
            [42, 48, 56, 1, 129],
            [43, 64, 72, 0, 129]
        ]
    )
    for (const row of rows) {
        assert.equal(row.suffix, 5)
        assert.equal(row.remainingBits, 3)
        assert.equal(row.steps[2].codeCellHash, locate(codeBocHex).codeCellHash)
    }
    const capture = read<Parameters<typeof checkBranch>[0]>(join(model, 'fixtures/branch-v1.json'))
    capture.lines = capture.lines.map((s) => s.replace('bits: 8..11', 'bits: 9..11'))
    assert.throws(() => checkBranch(capture), /Branch at bit 16/)
})

const checker = process.env.RATTLE_TVM_ANTT
if (checker)
    test('Bind the checked declaration to the exact input and reject a wrong operand and target', () => {
        const result = fragment(checker)
        assert.equal(result.status, 0)
        assert.notEqual(result.stepProof, 'unchecked')
        const partial = fragment(checker, unknown)
        assert.equal(partial.status, 5)
        assert.equal(partial.stop?.bitOffset, 24)
        assert.equal(partial.sourceField, 'unchecked')
        assert.equal(partial.stepProof, 'unchecked')
        assert.equal(partial.reference, 'not-run')
        assert.deepEqual(controls(checker), ['operand', 'target'])
    })
