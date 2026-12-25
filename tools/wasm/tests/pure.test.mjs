import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync as read,
    rmSync,
    writeFileSync as write
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const load = (name) => import(pathToFileURL(join(home, name)))
const { build, sha } = await load('driver.mjs')
const { root, verifyTerm } = await load('proofs/entry.mjs')
const { libraryTerm, libraryClaim } = await load('proofs/pure.mjs')
const terms = JSON.parse(read(join(root, 'contracts.json')))['pure-u32'].assumptions
const example = join(home, 'examples/seconds')

function project(t) {
    const dir = mkdtempSync(join(tmpdir(), 'rattle seconds '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    cpSync(example, dir, { recursive: true })
    const bundle = join(dir, '.rattle-wasm')
    const cli = (...args) =>
        JSON.parse(execFileSync(join(home, 'bin/rattle-wasm'), args, { cwd: dir, stdio: 'pipe' }))
    return { dir, bundle, cli }
}

test('Prove both time conversions, replay the installed certificate and reject stale evidence', (t) => {
    const { dir, bundle, cli } = project(t)
    const report = cli('build', '--library')
    const result = cli('prove')
    assert.equal(result.scope, 'pure-u32')
    assert.equal(result.proof, 'unchecked')
    assert.deepEqual(result.exports, ['whole_minutes', 'seconds_left'])
    assert.equal(result.module, report.module)
    assert.deepEqual(result.assumptions, terms)
    assert.deepEqual(cli('verify'), result)
    assert.equal(
        execFileSync(process.execPath, ['main.mjs'], { cwd: dir, encoding: 'utf8' }),
        '125s = 2m 5s\n'
    )

    const path = join(bundle, 'certificate.json')
    const certificate = JSON.parse(read(path))
    assert.equal(certificate.build.declarations, sha(read(join(dir, 'ffi.json'))))
    assert.equal(certificate.build.mir, sha(read(join(bundle, 'program.rtm'))))
    assert.match(certificate.obligation, /^[0-9a-f]{64}$/)
    assert.match(certificate.libraries, /^[0-9a-f]{64}$/)
    const digest = certificate.libraries
    certificate.libraries = '0'.repeat(64)
    write(path, JSON.stringify(certificate, null, 2) + '\n')
    assert.throws(() => cli('verify'), /Certificate differs/)
    certificate.libraries = digest
    certificate.contract.assumptions.pop()
    write(path, JSON.stringify(certificate, null, 2) + '\n')
    assert.throws(() => cli('verify'), /Certificate differs/)

    const file = join(dir, 'main.rt')
    write(file, read(file, 'utf8').replace('seconds % 60', 'seconds % 61'))
    assert.throws(() => cli('prove'), /Changed program.rtm/)
    assert.equal(existsSync(path), false)

    // One unsupported function must invalidate the whole library.
    write(file, read(file, 'utf8').replace('seconds % 61', 'seconds * 2'))
    cli('build', '--library')
    assert.throws(() => cli('prove'), /No pure-u32 certificate/)
    assert.equal(existsSync(path), false)
})

test('Reject zero divisors even when source, MIR and instructions agree', (t) => {
    const { dir, bundle, cli } = project(t)
    const source = join(dir, 'main.rt')
    const original = read(source, 'utf8')
    for (const op of ['/', '%']) {
        write(source, original.replace(op + ' 60', op + ' 0'))
        assert.equal(cli('build', '--library').traps, 0)
        assert.throws(() => cli('prove'), /No pure-u32 certificate/)
        assert.equal(existsSync(join(bundle, 'certificate.json')), false)
    }
})

function inputs(dir, bundle, source, abi) {
    mkdirSync(bundle)
    write(join(dir, 'ffi.json'), abi)
    build(source, bundle, 'library')
    return {
        source,
        abi,
        mir: read(join(bundle, 'program.rtm')),
        wasm: read(join(bundle, 'program.wasm')),
        terms
    }
}

test('Resolve user names and unsigned literals through every export of one library', (t) => {
    const { dir, bundle } = project(t)
    const functions = [
        ['same', 'u32', 'n'],
        ['constant', 'u32', '4294967295'],
        ['mask', 'u32', 'n & 255'],
        ['high', 'u32', 'n | 2147483648'],
        ['flip', 'u32', 'n ^ 4294967295'],
        ['minutes', 'u32', 'n / 60'],
        ['left', 'u32', 'n % 60'],
        ['next', 'u32', 'n + 1'],
        ['earlier', 'u32', 'n - 60'],
        ['zero', 'u32', 'n - 0'],
        ['last', 'u32', 'n + 4294967295'],
        ['byte', 'u8', 'n as u8'],
        ['signed', 'i32', 'n as i32']
    ]
    const source = Buffer.from(
        functions.map(([name, type, body]) => `pub fn ${name}(n:u32)->${type}{${body}}\n`).join('') +
            'fn main() {}\n'
    )
    const exports = functions.map(([name]) => ({ name, params: ['i32'], results: ['i32'] }))
    const actual = inputs(dir, bundle, source, Buffer.from(JSON.stringify({ imports: [], exports })))
    verifyTerm(libraryTerm(actual), libraryClaim(actual))
    const stop = () => {
        throw Error('Unexpected import')
    }
    const module = new WebAssembly.Module(actual.wasm)
    const f = new WebAssembly.Instance(module, {
        rattle: {
            abort(kind) {
                if (kind === 6) throw Error('Overflow')
                assert.equal(kind, 5)
                throw Error('LossyCast')
            },
            trap: stop,
            remainder: stop
        }
    }).exports
    for (const n of [0, 1, 59, 60, 125, 255, 256, 2147483647, 2147483648, 4294967295]) {
        assert.equal(f.same(n) >>> 0, n)
        assert.equal(f.constant(n) >>> 0, 4294967295)
        assert.equal(f.mask(n), n & 255)
        assert.equal(f.high(n) >>> 0, (n | 2147483648) >>> 0)
        assert.equal(f.flip(n) >>> 0, 4294967295 - n)
        assert.equal(f.minutes(n), Math.floor(n / 60))
        assert.equal(f.left(n), n % 60)
        assert.equal(f.zero(n) >>> 0, n)
        for (const [fn, expected] of [
            [f.next, n + 1],
            [f.earlier, n - 60],
            [f.last, n + 4294967295]
        ]) {
            if (expected >= 0 && expected <= 4294967295) assert.equal(fn(n) >>> 0, expected)
            else assert.throws(() => fn(n), /Overflow/)
        }
        for (const [cast, limit] of [
            [f.byte, 255],
            [f.signed, 2147483647]
        ])
            if (n <= limit) assert.equal(cast(n), n)
            else assert.throws(() => cast(n), /LossyCast/)
    }
})

function change(bytes, pattern, offset, value) {
    const position = bytes.indexOf(pattern)
    assert.notEqual(position, -1)
    assert.equal(bytes.lastIndexOf(pattern), position)
    const changed = Buffer.from(bytes)
    changed[position + offset] = value
    assert.notDeepEqual(changed, bytes)
    return changed
}

test('Bind both arithmetic guards to their bounds, arithmetic and overflow import', (t) => {
    const { dir, bundle } = project(t)
    const source = Buffer.from(
        'pub fn step(x: u32) -> u32 { x + 1 }\npub fn back(x: u32) -> u32 { x - 60 }\nfn main() {}\n'
    )
    const exports = ['step', 'back'].map((name) => ({ name, params: ['i32'], results: ['i32'] }))
    const original = inputs(dir, bundle, source, Buffer.from(JSON.stringify({ imports: [], exports })))
    verifyTerm(libraryTerm(original), libraryClaim(original))
    const plus = [65, 126, 75, 4, 64, 65, 6, 16, 0, 0, 11]
    const minus = [65, 60, 73, 4, 64, 65, 6, 16, 0, 0, 11]
    for (const [pattern, at, replacement] of [
        [plus, 1, 125],
        [minus, 2, 75],
        [plus, 6, 5],
        [[32, 0, 65, 60, 107, 33, 3], 4, 106]
    ]) {
        const wasm = change(original.wasm, Buffer.from(pattern), at, replacement)
        const input = { ...original, wasm }
        assert.ok(WebAssembly.validate(wasm))
        assert.throws(() => verifyTerm(libraryTerm(input), libraryClaim(input)), /TypeMismatch.*certificate/)
    }
})

test('Reject fresh proofs for changed source, duplicate ABI keys, MIR, exports, code or host terms', (t) => {
    const { dir, bundle } = project(t)
    const source = read(join(dir, 'main.rt'))
    const abi = read(join(dir, 'ffi.json'))
    const original = inputs(dir, bundle, source, abi)
    const { mir, wasm } = original
    const altered = [
        { source: Buffer.from(source.toString().replace('seconds % 60', 'seconds % 61')) },
        { abi: Buffer.from(abi.toString().replace('"imports"', '"imports": [], "imports"')) },
        { mir: change(mir, 'app::seconds_left', 5, 65) },
        { mir: change(mir, mir.subarray(-8), 0, mir.at(-8) ^ 1) },
        // Neither edit touches the function bodies. The engine accepts both.
        { wasm: change(wasm, Buffer.from([5, 6, 1, 1, 130, 1, 128, 32]), 4, 129) },
        { wasm: change(wasm, Buffer.from([5, 6, 1, 1, 130, 1, 128, 32]), 7, 31) },
        { wasm: change(wasm, Buffer.from([...Buffer.from('seconds_left'), 0, 16]), 13, 15) },
        { wasm: change(wasm, Buffer.from([32, 0, 65, 60, 112, 33, 3]), 4, 110) },
        { terms: terms.slice(0, -1) }
    ]
    for (const edit of altered) {
        const input = { ...original, ...edit }
        assert.ok(WebAssembly.validate(input.wasm))
        assert.throws(() => verifyTerm(libraryTerm(input), libraryClaim(input)), /TypeMismatch.*certificate/)
    }

    const proof = libraryTerm(original)
    const startup = `from RattleDenotation.Program use no_foreign_code
from RattleWasmOutput.MirStartup use Startup
from native.List use length
from std.Path use ◌≡◌
${proof}

abbrev started : Startup mir none
started = startup mir none (tt, λ _. refl)

pub blocks : length (started.loaded no_foreign_code).memory ≡ 1
blocks = refl
`
    verifyTerm(startup)
    const isolated = proof.replace('(λ p id x found. simp (found, pure-bind))', 'refl')
    assert.notEqual(isolated, proof)
    assert.throws(() => verifyTerm(isolated), /TypeMismatch.*certificate/)
    const noFrame = proof.replace('(λ st x. refl)', '(λ st x. tt)')
    assert.notEqual(noFrame, proof)
    assert.throws(() => verifyTerm(noFrame), /TypeMismatch.*certificate/)
    const noView = proof.replace('λ g v w. (refl, refl)', 'λ g v w. (refl, tt)')
    assert.notEqual(noView, proof)
    assert.throws(() => verifyTerm(noView), /TypeMismatch.*certificate/)

    // Change the limit and recompute the file checksums in AnTT. The file
    // still decodes, but the certificate must use the installed type depth.
    const deeper =
        `from RattleWasmOutput.MirFile use File, decode-file, encode-file
from RattleWasmOutput.MirTogether use depth
from std.Option use Option, some
from std.Path use ◌≡◌
` +
        proof
            .replace('abbrev mir : Bytes', 'abbrev input : Bytes')
            .replace('mir = ', 'input = ')
            .replace(
                'abbrev file : Bytes',
                `abbrev change : Option File → Bytes
change none = []
change (some f) = encode-file (record f { unit = record f.unit { max-type-depth = 129 } })

abbrev mir : Bytes
mir = change (decode-file input)

pub valid : depth mir ≡ some 129
valid = refl

abbrev file : Bytes`
            )
    verifyTerm(deeper.slice(0, deeper.indexOf('pub certificate :')))
    assert.throws(() => verifyTerm(deeper), /TypeMismatch.*certificate/)

    // Both byte strings express the same function. The consumer must still
    // require the source from this invocation, down to its last byte.
    const extraSpace = { ...original, source: Buffer.concat([source, Buffer.from(' ')]) }
    assert.throws(() => verifyTerm(libraryTerm(original), libraryClaim(extraSpace)), /TypeMismatch.*checked/)
})
