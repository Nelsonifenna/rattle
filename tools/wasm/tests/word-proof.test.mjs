import assert from 'node:assert/strict'
import { execFileSync as exec } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync as read, rmSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const load = (name) => import(pathToFileURL(join(home, name)))
const { root, verifyTerm } = await load('proofs/entry.mjs')
const { mirFiles } = await load('driver.mjs')
const { unit } = await load('proofs/libraries.mjs')
const { libraryTerm, libraryClaim } = await load('proofs/pure.mjs')
const terms = JSON.parse(read(join(root, 'contracts.json')))['word-u32'].assumptions

function project(t) {
    const dir = mkdtempSync(join(tmpdir(), 'packet sequence '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    cpSync(join(home, 'examples/sequence'), dir, { recursive: true })
    const bundle = join(dir, '.rattle-wasm')
    const cli = (...args) => JSON.parse(exec(join(home, 'bin/rattle-wasm'), args, { cwd: dir, stdio: 'pipe' }))
    function build() {
        const report = cli('build', '--library')
        assert.equal(report.traps, 0)
        return {
            source: read(join(dir, 'main.rt')),
            abi: read(join(dir, 'ffi.json')),
            wasm: read(join(bundle, 'program.wasm')),
            mir: read(join(bundle, 'program.rtm')),
            terms
        }
    }
    return { dir, cli, build, certificate: join(bundle, 'certificate.json') }
}

function call(wasm) {
    const stop = () => {
        throw Error('Unexpected import')
    }
    const module = new WebAssembly.Module(wasm)
    return new WebAssembly.Instance(module, { rattle: { abort: stop, trap: stop, remainder: stop } }).exports
}

test('Check the packet sequence at wraparound and replay the installed proof', (t) => {
    const { dir, cli, build, certificate } = project(t)
    const { wasm, source } = build()
    assert.equal(exec(process.execPath, ['main.mjs'], { cwd: dir, encoding: 'utf8' }), '4294967294 to 4, 6 packets\n')
    const f = call(wasm)
    const values = [0, 1, 2, 65535, 65536, 0x7fffffff, 0x80000000, 0xfffffffe, 0xffffffff]
    for (const x of values) {
        for (const y of values) {
            assert.equal(f.advance(x, y) >>> 0, (x + y) >>> 0)
            assert.equal(f.distance(x, y) >>> 0, (x - y) >>> 0)
            assert.equal(f.stride(x, y) >>> 0, Number(BigInt.asUintN(32, BigInt(x) * BigInt(y))))
        }
    }

    const result = cli('prove')
    assert.equal(result.scope, 'word-u32')
    assert.deepEqual(result.exports, ['advance', 'distance', 'stride'])
    assert.equal(result.proof, 'unchecked')
    assert.deepEqual(result.assumptions, terms)
    assert.deepEqual(cli('verify'), result)
    const saved = JSON.parse(read(certificate))
    saved.contract.assumptions.pop()
    write(certificate, JSON.stringify(saved, null, 2) + '\n')
    assert.throws(() => cli('verify'), /Certificate differs/)

    write(join(dir, 'main.rt'), source.toString().replace('sequence.wrapping_add(count)', 'sequence ^ count'))
    build()
    assert.throws(() => cli('prove'), /No word-u32 certificate/)
    assert.equal(existsSync(certificate), false)
})

function rewrite(input, before, after) {
    const out = Buffer.from(input.toString().replace(before, after))
    assert.ok(!out.equals(input))
    return out
}

function wat(wasm) {
    return exec('wasm2wat', ['--no-debug-names', '-'], { input: wasm, encoding: 'utf8' })
}

function assemble(source) {
    // The generator ends each module with a custom name section.
    const wasm = exec('wat2wasm', ['--debug-names', '-', '--output=-'], { input: source })
    assert.ok(WebAssembly.validate(wasm))
    return wasm
}

test('Read the second frame through a multi-byte call index', (t) => {
    const { build } = project(t)
    const input = build()
    const original = wat(input.wasm)
    // Keep the exports in place. Inserting 128 helpers moves all three
    // methods across the one-byte boundary without changing the result.
    const moved = original
        .replace(/call (18|19|20)\b/g, (_, i) => 'call ' + (128 + Number(i)))
        .replace('  (func (;18;)', '  (func)\n'.repeat(128) + '  (func (;18;)')
    assert.match(moved, /call 14[678]/)
    const wasm = assemble(moved)
    assert.equal(call(wasm).advance(4294967294, 6), 4)
    const shifted = { ...input, wasm }
    verifyTerm(libraryTerm(shifted), libraryClaim(shifted))
    assert.throws(() => verifyTerm(libraryTerm(shifted), libraryClaim(input)), /TypeMismatch.*checked/)
})

test('Reject changed parameters, method selection, code and manifest even with a fresh proof', (t) => {
    const { dir, build } = project(t)
    const input = build()
    const { source, abi, wasm } = input
    const reversed = rewrite(source, 'sequence.wrapping_add(count)', 'count.wrapping_add(sequence)')
    write(join(dir, 'main.rt'), reversed)
    const changed = build()
    assert.equal(call(changed.wasm).advance(4294967294, 6), 4)
    assert.ok(!changed.mir.equals(input.mir))
    const text = wat(wasm)
    const redirected = text.replace(/(\(func \(;15;\)[\s\S]*?call )(\d+)/, (_, start, i) =>
        start + (Number(i) === 18 ? 19 : 18))
    assert.notEqual(text, redirected)
    const edits = [
        { source: reversed },
        { source: rewrite(source, 'sequence.wrapping_add(count)', 'sequence.wrapping_add(sequence)') },
        { source: rewrite(source, 'count: u32', 'sequence: u32') },
        { source: rewrite(source, 'wrapping_mul', 'wrapping_sub') },
        { abi: rewrite(abi, '"imports"', '"imports": [], "imports"') },
        { abi: rewrite(abi, '"distance"', '"advance"') },
        { abi: rewrite(abi, '"i32", "i32"', '"i32"') },
        { mir: changed.mir },
        { wasm: assemble(redirected) },
        { wasm: assemble(text.replace(/i32\.mul(?=\s+local\.set 4)/, 'i32.sub')) },
        { wasm: changed.wasm },
        { terms: terms.slice(1) }
    ]
    for (const edit of edits) {
        const actual = { ...input, ...edit }
        assert.ok(WebAssembly.validate(actual.wasm))
        assert.throws(() => verifyTerm(libraryTerm(actual), libraryClaim(actual)), /TypeMismatch.*certificate/)
    }
})

test('Require the method in core even if another file defines the same symbol', () => {
    const [core, os] = mirFiles()
    // Move the real core file behind os. Looking through all files would
    // still give the same answer for each name and ID.
    const term = `from RattleWasmOutput.CounterLinks use Library
from RattleWasmOutput.WordMethod use InCore, plus
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev core : Library
core = ${unit(read(core))}

abbrev os : Library
os = ${unit(read(os))}

pub original : InCore plus [ core, os ]
original = refl

pub moved : InCore plus [ os, core ]
moved = refl
`
    assert.throws(() => verifyTerm(term), (error) => {
        assert.match(error.message, /TypeMismatch.*moved/)
        assert.doesNotMatch(error.message, /TypeMismatch.*original/)
        return true
    })
})
