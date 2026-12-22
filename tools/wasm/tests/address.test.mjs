import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
    mkdtempSync,
    rmSync,
    readFileSync as read,
    writeFileSync as write,
    mkdirSync,
    existsSync
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, sha } from '../driver.mjs'
import { inspectMemory } from '../proofs/certificate.mjs'
import { addressEvidence } from '../proofs/address.mjs'
import { verifyTerm } from '../proofs/entry.mjs'

function project(t) {
    const dir = mkdtempSync(join(tmpdir(), 'address test '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

test('Counter checks local address fragments without certifying the program', (t) => {
    const dir = project(t)
    const out = join(dir, '.rattle-wasm')
    mkdirSync(out)
    const source = read(new URL('./counter/main.rt', import.meta.url))
    write(join(dir, 'main.rt'), source)
    const report = build(source, out)
    const result = inspectMemory(dir)
    assert.equal(result.module, report.module)
    assert.equal(result.proof, 'unchecked')
    assert.equal(result.guardsOnly, 161)
    assert.equal(result.otherIntegerMemoryOperations, 1968)
    assert.deepEqual(
        [result.guards, result.loads, result.stores, result.integerMemoryOperations],
        [811, 487, 163, 2618]
    )
    assert.equal(existsSync(join(out, 'certificate.json')), false)
    const file = join(out, 'program.wasm')
    const bytes = read(file)
    const position = bytes.indexOf(Buffer.from([86, 4, 64, 0, 11, 32]))
    assert.ok(position > 0)
    bytes[position + 3] = 1
    assert.ok(WebAssembly.validate(bytes))
    write(file, bytes)
    write(join(out, 'build.json'), JSON.stringify({ ...report, module: sha(bytes) }, null, 2) + '\n')
    assert.throws(() => inspectMemory(dir), /Changed program.wasm/)
})

test('Check two-byte local indices and offsets and reject a missing address trap in AnTT', (t) => {
    const dir = project(t)
    const wat = join(dir, 'address.wat'),
        wasm = join(dir, 'address.wasm')
    write(
        wat,
        `(module
      (memory 1)
      (func (param i64) (result i32) (local ${'i64 '.repeat(128)} i32)
        local.get 0 local.tee 128 i64.const 4294967295 i64.gt_u
        if unreachable end
        local.get 128 i32.wrap_i64 local.set 129 local.get 129
        i32.load offset=128))`
    )
    execFileSync('wat2wasm', [wat, '-o', wasm])
    const original = addressEvidence(wasm)
    assert.equal(original.sites.length, 1)
    assert.equal(original.sites[0][2], 'load')
    verifyTerm(original.text)
    const wrongOffset = original.text.replace('(load-at 129 40 128)', '(load-at 129 40 127)')
    assert.notEqual(wrongOffset, original.text)
    assert.throws(() => verifyTerm(wrongOffset), /TypeMismatch|NoProofFound|expected/)
    const bytes = read(wasm)
    const pos = bytes.indexOf(Buffer.from([86, 4, 64, 0, 11, 32]))
    assert.ok(pos > 0)
    bytes[pos + 3] = 1
    write(wasm, bytes)
    const changed = addressEvidence(wasm)
    assert.throws(() => verifyTerm(changed.text), /TypeMismatch|NoProofFound|expected/)
})

test('Check standalone integer loads and stores from stack operands', (t) => {
    const dir = project(t)
    const wat = join(dir, 'operands.wat')
    const wasm = join(dir, 'operands.wasm')
    write(
        wat,
        `(module (memory 1)
      (func (param i32 i64) (result i64)
        local.get 0 local.get 1 i64.store16 offset=255
        local.get 0 i64.load16_s offset=255))`
    )
    execFileSync('wat2wasm', [wat, '-o', wasm])
    const evidence = addressEvidence(wasm)
    assert.equal(evidence.sites.length, 0)
    assert.equal(evidence.operations, 2)
    assert.match(evidence.text, /IntegerWrite 61 255/)
    assert.match(evidence.text, /IntegerRead 50 255/)
    verifyTerm(evidence.text)
})
