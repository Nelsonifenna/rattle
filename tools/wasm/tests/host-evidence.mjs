import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, cpSync, readFileSync as read } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { split } from './host-image.mjs'

// Use the compiler, adapter and checker from the same unpacked archive.
const home = process.env.RATTLE_HOST_HOME || resolve(import.meta.dirname, '..')
const { build, sha } = await import(pathToFileURL(join(home, 'driver.mjs')))
const { verifyTerm } = await import(pathToFileURL(join(home, 'proofs/entry.mjs')))

export function fixture(t, name, profile) {
    const dir = mkdtempSync(join(tmpdir(), 'rattle-guest-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    cpSync(new URL('./' + name + '/', import.meta.url), dir, { recursive: true })
    const out = join(dir, '.rattle-wasm')
    mkdirSync(out)
    const result = build(read(join(dir, 'main.rt')), out, profile)
    const wasi = profile === 'wasi'
    const bytes = read(join(out, wasi ? 'program.wasi.wasm' : 'program.wasm'))
    assert.equal(sha(bytes), wasi ? result.wasi : result.module)
    return bytes
}

// The consumer reads the final binary independently of the producer.
// It requires the complete transcript, including the first failed call.
export function checkReport({ bytes, expected, model, imports, initial = '[]', produced = bytes }) {
    const source = split(produced).image
    const file = split(bytes).image
    const prelude = `from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.HostDialogue use Evidence, Report, verify, enter, leave, read, write,
    callback, resume, print, resize, returned, exited, fault, bad-slot, bad-pointer, bad-signature, host-failure
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl
${imports}`
    const proof = `${prelude}
abbrev input : Image
input = ${source}
abbrev report : Report
report = ${expected}
pub execution : Evidence ${model} ${initial} input report
execution = verify ${model} ${initial} input report refl
`
    const consumer = `pub mod Proof
from Application.Proof use execution
${prelude}
abbrev final-file : Image
final-file = ${file}
abbrev observed : Report
observed = ${expected}
pub checked : Evidence ${model} ${initial} final-file observed
checked = execution
`
    verifyTerm(proof, consumer, { stepLimit: 500_000_000 })
}

// Edit exactly one fixed-width instruction, signature or data segment.
export function change(bytes, oldHex, newHex) {
    const old = Buffer.from(oldHex, 'hex')
    const replacement = Buffer.from(newHex, 'hex')
    const i = bytes.indexOf(old)
    assert.ok(i >= 0)
    assert.equal(bytes.lastIndexOf(old), i)
    assert.equal(old.length, replacement.length)
    const copy = Buffer.from(bytes)
    replacement.copy(copy, i)
    assert.ok(WebAssembly.validate(copy))
    assert.notEqual(sha(bytes), sha(copy))
    return copy
}
