import assert from 'node:assert/strict'
import { test } from 'node:test'
import { read } from '../lib/data.ts'
import {
    checkInventory,
    checkRow,
    instructionEvidence,
    coverageFile,
    fingerprint,
    summary,
    leanRows
} from '../lib/inventory.ts'
import { lock } from '../lib/sources.ts'
import { captureFile, checkVectors, type Corpus } from '../lib/vectors.ts'

const rows = read<Parameters<typeof summary>[0]>(coverageFile)
test('counts successful programs, exception controls and proof roots separately', () => {
    const report = checkInventory()
    assert.equal(report.fingerprint, 'e7d96efc8276c0dc5393ccdc40cfdad3bf53078a0874ad36a0ff018a1b83bb0c')
    assert.equal(Object.keys(report.families).length, 17)
    assert.deepEqual(report.profile, {
        ids: 12,
        decoded: 12,
        stepRules: 12,
        encodings: 282,
        modelled: 12,
        compared: 12,
        checked: 12,
        positive: 12,
        controls: 12,
        untested: 0
    })
    assert.deepEqual(report.withoutPositive, [])
    assert.deepEqual(report.all, { ...report.profile, ids: 919, untested: 907 })
    assert.equal(report.proof, 'not-run')
    assert.equal(report.acceptance, 'pending')
})

test('an additional instruction without a test increases the reported gap', () => {
    const untested = rows.find((row) => row.limitation === 'outside-profile')!
    const before = summary(rows)
    const after = summary([...rows, { ...untested, id: 'UNTESTED' }])
    assert.deepEqual(after.all, { ...before.all, ids: 920, untested: 908 })
    assert.deepEqual(after.profile, before.profile)
})

test('the inventory fingerprint binds donor order and field widths', () => {
    assert.equal(fingerprint(rows), lock.inventorySha256)
    assert.notEqual(fingerprint([...rows].reverse()), lock.inventorySha256)
    assert.notEqual(fingerprint([{ ...rows[0], skipLen: 8 }, ...rows.slice(1)]), lock.inventorySha256)
    const line =
        '  { id := { name := "ADD" }, family := "arithmetic", prefixBits := 160, checkLenBits := 8, skipLenBits := 8 },'
    assert.throws(() => leanRows([line, line].join('\n')), /Duplicate Lean ID/)
    assert.throws(() => leanRows(line), /index count/)
})

test('missing or altered runs cannot supply instruction coverage', () => {
    const corpus = read<Corpus>(captureFile)
    assert.equal(checkVectors(corpus).size, 12)
    const altered = structuredClone(corpus)
    altered.captures.V01.fift.stdout = altered.captures.V01.fift.stdout.replace('int:42', 'int:41')
    assert.throws(() => checkVectors(altered), /V01/)
    delete altered.captures.V01
    assert.throws(() => checkVectors(altered), /Vector count/)
    corpus.binaries.lean = '0'.repeat(64)
    assert.throws(() => checkVectors(corpus), /binary mismatch/)
})

test('The ledger separates decoding from reached examples and general instruction proofs', () => {
    const evidence = instructionEvidence()
    const tiny = rows.find((row) => row.id === 'PUSHINT_4')!
    const signed = rows.find((row) => row.id === 'PUSHINT_8')!
    const dup = rows.find((row) => row.id === 'DUP')!
    // m007 reaches DUP before SUB fails. Underflow in m013 and a
    // one-short budget in m015 both prevent the later DUP.
    assert.ok(dup.controls.includes('m007'))
    assert.ok(!dup.controls.includes('m013') && !dup.controls.includes('m015'))
    assert.equal(tiny.decoder?.encodings.length, 16)
    assert.equal(signed.decoder?.encodings.length, 256)
    assert.equal(dup.step?.constructor, 'tvm.Program.duplicate')
    assert.ok(dup.step?.roots.includes('TvmConsumer.P03.input'))
    assert.ok(dup.step?.roots.includes('TvmConsumer.P04.handler'))
    assert.ok(dup.step?.roots.includes('TvmConsumer.P05.checked'))
    const outside = rows.find((row) => row.limitation === 'outside-profile')!
    for (const forged of [
        { ...outside, step: dup.step },
        { ...tiny, step: signed.step },
        { ...tiny, step: undefined },
        { ...tiny, step: { ...tiny.step!, target: 'tvm.Program.next' } },
        { ...dup, step: { ...dup.step!, roots: dup.step!.roots.slice(0, -1) } },
        { ...dup, step: { ...dup.step!, roots: ['TvmConsumer.Batch.checked'] } },
        { ...dup, proofRoots: dup.step!.roots },
        { ...dup, proofRoots: dup.proofRoots.slice(1) },
        { ...outside, proofRoots: dup.proofRoots },
        { ...tiny, decoder: signed.decoder },
        { ...tiny, decoder: { ...tiny.decoder!, roots: tiny.decoder!.roots.slice(1) } },
        { ...tiny, decoder: { ...tiny.decoder!, encodings: tiny.decoder!.encodings.slice(1) } },
        { ...dup, controls: [...dup.controls, 'm013'] },
        { ...dup, proofRoots: ['TvmConsumer.Batch.checked'] },
        { ...dup, antt: null }
    ])
        assert.throws(() => checkRow(forged, evidence), /Unsupported evidence/)
})
