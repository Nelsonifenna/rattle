import assert from 'node:assert/strict'
import { test } from 'node:test'
import { read } from '../lib/data.ts'
import { checkInventory, coverageFile, fingerprint, summary, leanRows } from '../lib/inventory.ts'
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
        modelled: 0,
        compared: 12,
        checked: 0,
        positive: 11,
        controls: 5,
        untested: 0
    })
    assert.deepEqual(report.withoutPositive, ['PUSHNAN'])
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
