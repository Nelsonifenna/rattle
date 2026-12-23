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
import { checkListing } from '../inspect.mjs'
import { addressEvidence, mutexEvidence } from '../proofs/address.mjs'
import { verifyTerm } from '../proofs/entry.mjs'

function project(t) {
    const dir = mkdtempSync(join(tmpdir(), 'address test '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

test('Reject a missing or misplaced WABT instruction before checking memory', (t) => {
    const dir = project(t)
    const wat = join(dir, 'listing.wat')
    const wasm = join(dir, 'listing.wasm')
    write(
        wat,
        `(module (memory 1 1 shared)
        (func (param i32)
          i32.const 40 drop
          i64.const -9223372036854775808 drop
          f32.const 1 drop f64.const 2 drop
          local.get 0 i32.load drop
          local.get 0 i32.atomic.load drop)
        (func (local i64) i32.const 0 i32.const 0 i32.const 1 memory.copy))`
    )
    execFileSync('wat2wasm', ['--enable-threads', wat, '-o', wasm])
    const bytes = read(wasm)
    new WebAssembly.Module(bytes)
    const listing = execFileSync('wasm-objdump', ['-d', wasm], { encoding: 'utf8' })
    const rows = checkListing(bytes, listing)
    assert.equal(rows.filter(({ opcode }) => opcode === 40).length, 1)
    const load = listing.split('\n').find((line) => line.includes('i32.load'))
    assert.ok(load)
    const immediate = bytes.indexOf(Buffer.from([65, 40, 26])) + 1
    assert.ok(immediate > 0)
    const moved = load.replace(/[0-9a-f]+:/, immediate.toString(16) + ':')
    for (const edit of ['', moved, load + '\n' + load])
        assert.throws(() => checkListing(bytes, listing.replace(load, edit)), /instruction offset mismatch/)
    assert.throws(
        () => checkListing(bytes, listing.replace(load, load.replace(': 28', ': 29'))),
        /opcode mismatch/
    )
    assert.throws(() => checkListing(bytes, listing + '\n' + load), /after the code section/)
})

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

test('Force the same memory effect on every Core path through a guard', (t) => {
    const dir = project(t)
    const wat = join(dir, 'guard.wat')
    const wasm = join(dir, 'guard.wasm')
    write(
        wat,
        `(module (memory (export "memory") 1)
      (func (export "put") (param i64 i64) (local i32)
        local.get 0 local.tee 0 i64.const 4294967295 i64.gt_u
        if unreachable end
        local.get 0 i32.wrap_i64 local.set 2 local.get 2 local.get 1
        i64.store16 offset=1)
      (func (export "get") (param i32) (result i64)
        local.get 0 i64.load16_s offset=1))`
    )
    execFileSync('wat2wasm', [wat, '-o', wasm])
    const { memory, put, get } = new WebAssembly.Instance(new WebAssembly.Module(read(wasm))).exports
    const bytes = new Uint8Array(memory.buffer)
    bytes.set([7, 8, 9])
    put(0n, 65534n)
    assert.equal(get(0), -2n)
    const before = bytes.slice()
    for (const address of [65534n, 4294967295n, 4294967296n]) {
        assert.throws(() => put(address, 42n), WebAssembly.RuntimeError)
        assert.deepEqual(bytes, before)
    }
    const evidence = addressEvidence(wasm)
    assert.equal(evidence.sites.length, 1)
    assert.deepEqual(
        evidence.offsets.map(([, hex]) => hex),
        ['3d0101', '320101']
    )
    const claim = (low, signed, after) => `
from RattleWasm.Machine use Store, Run, Config, Step, active, frame, faulted
from RattleWasm.Module use Module
from RattleWasmOutput.Predict use Exact, trap-result
from std.List use []
from std.Path use ◌≡◌
${evidence.text}
abbrev st : Store
st = record { globals = []; memory = [ 7, 8, 9 ] }

abbrev updated : Store
updated = record st { memory = [ 7, ${low}, 255 ] }

pub writes : (m : Module) → Exact m
    (active (frame 0 [ 61, 1, 1, 11 ] [ 65534, 0 ] [] []) [] st)
    (active (frame 0 [ 11 ] [] [] []) [] updated)
writes m = ((access0 [ 11 ] m 0 [] [] [] [] st 0 65534).0 omega).0

pub reads : (m : Module) → Exact m
    (active (frame 1 [ 50, 1, 1, 11 ] [ 0 ] [] []) [] updated)
    (active (frame 1 [ 11 ] [ ${signed} ] [] []) [] updated)
reads m = ((access1 [ 11 ] m 1 [] [] [] [] updated 0).0 omega).0

abbrev start : ℕ → Config
start x = active (frame 0 [ 34, 0, 66, 255, 255, 255, 255, 15, 86, 4, 64, 0, 11,
    32, 0, 167, 33, 2, 32, 2, 32, 1, 61, 1, 1, 11 ] [ x ] [ x, 42, 0 ] []) [] st

pub wide : (m : Module) (n : ℕ) (y : Config) → Run m n (start 4294967296) y →
    ((u : Config) → Step m y u → ⊥) → y ≡ faulted ${after}
wide m n y run stuck =
    trap-result (((site0 [ 11 ]).1.1 m 0 [] [ 4294967296, 42, 0 ] [] [] st omega 4294967296).1 omega)
        run stuck

pub beyond : (m : Module) (n : ℕ) (y : Config) → Run m n (start 1) y →
    ((u : Config) → Step m y u → ⊥) → y ≡ faulted st
beyond m n y run stuck =
    trap-result (((site0 [ 11 ]).2 m 0 [] [ 1, 42, 0 ] [] [] st omega omega 1 omega 42 refl).1 omega)
        run stuck
`
    const signed = '18446744073709551614'
    verifyTerm(claim(254, signed, 'st'))
    assert.throws(() => verifyTerm(claim(255, signed, 'st')), /TypeMismatch.*writes/)
    assert.throws(() => verifyTerm(claim(254, '65534', 'st')), /TypeMismatch.*reads/)
    assert.throws(() => verifyTerm(claim(254, signed, 'updated')), /TypeMismatch.*wide/)
})

test('Check all four allocator locks against the shared module', (t) => {
    const dir = project(t)
    const source = Buffer.from(
        '#![dialect(Rust)]\n' + read(new URL('../vendor/diagnostic/threads/main.rs', import.meta.url))
    )
    build(source, dir, 'threads')
    const file = join(dir, 'program.wasm')
    const bytes = read(file)
    const listing = execFileSync('wasm-objdump', ['-d', file], { encoding: 'utf8', maxBuffer: 128 << 20 })
    const rows = checkListing(bytes, listing)
    const evidence = mutexEvidence(bytes, rows)
    const check = (module) =>
        verifyTerm(`
from RattleWasmOutput.Mutex use Checked as Mutex, checked as mutex, map-pages, unmap-pages, take-region, give-region
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl
${mutexEvidence(module, rows).text}
`)
    assert.deepEqual(
        evidence.sites.map((s) => s.body),
        [0, 1, 13, 14]
    )
    check(bytes)
    const [map, unmap, take, give] = evidence.sites
    for (const [at, before, after, body] of [
        [map.enter + 1, 132, 128, 0], // Read the lock instead of the heap cursor.
        [map.take + 8, 0, 1, 0], // Compare with a held lock.
        [unmap.take + 18, 128, 132, 1], // Wait on a different word.
        [take.give + 6, 0, 1, 13], // Keep the lock held.
        [give.give + 17, 1, 0, 14] // Notify no worker.
    ]) {
        const changed = Buffer.from(bytes)
        assert.equal(changed[at], before)
        changed[at] = after
        assert.ok(WebAssembly.validate(changed))
        assert.throws(() => check(changed), new RegExp('TypeMismatch.*allocator' + body + '\\b'))
    }
})
