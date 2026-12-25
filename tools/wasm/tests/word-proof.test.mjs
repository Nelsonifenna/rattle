import assert from 'node:assert/strict'
import { execFileSync as exec, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync as read, rmSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const load = (name) => import(pathToFileURL(join(home, name)))
const { root, verifyTerm } = await load('proofs/entry.mjs')
const { applicationProject, checker } = await load('proofs/project.mjs')
const { mirFiles, sha } = await load('driver.mjs')
const { buildTerm, describe } = await load('proofs/artifact.mjs')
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
    const output = 'independent check'
    const projectDir = join(dir, output)
    assert.deepEqual(cli('verify', '--emit-antt', output), result)
    const saved = JSON.parse(read(certificate))
    assert.deepEqual(Object.keys(saved.modules), ['Kit.antt', 'Proof.antt', 'Lib.antt'])
    for (const [file, hash] of Object.entries(saved.modules))
        assert.equal(sha(read(join(projectDir, 'src', file))), hash)
    assert.equal(JSON.stringify(saved).includes(dir), false)
    const claim = read(join(projectDir, 'src/Lib.antt'), 'utf8')
    assert.match(claim, /pub receipt : Artifact.Receipt requested files expected/)
    const checked = spawnSync(checker, ['check', '--no-cache', '-j', '1', '--step-limit', '500000000', 'src'], {
        cwd: projectDir,
        encoding: 'utf8'
    })
    if (checked.error) throw checked.error
    const report = checked.stdout + checked.stderr
    assert.equal(checked.status, 0, report)
    assert.match(report, /3 module\(s\), [0-9]+ declaration\(s\) admitted, 0 not/)
    // Never read a project back into the verifier or overwrite the directory.
    const empty = join(projectDir, 'src/Proof.antt')
    write(empty, '')
    assert.throws(() => cli('verify', '--emit-antt', output), /Choose a new directory/)
    assert.equal(read(empty).length, 0)
    const receipt = saved.receipt
    assert.deepEqual(receipt.commands, saved.build.commands)
    assert.deepEqual(receipt.flags, saved.build.flags)
    assert.equal(receipt.files.checker, saved.checker)
    assert.equal(receipt.files.libraries, saved.libraries)
    assert.equal(receipt.files.contract, sha(JSON.stringify(saved.contract)))
    for (const name of ['main.rt', 'ffi.json'])
        assert.equal(receipt.files[name], sha(read(join(dir, name))))
    for (const name of ['program.rtm', 'program.wasm', 'host.mjs', 'build.json'])
        assert.equal(receipt.files[name], sha(read(join(dir, '.rattle-wasm', name))))
    for (const edit of [
        (c) => c.contract.assumptions.pop(),
        (c) => delete c.receipt,
        (c) => delete c.modules,
        (c) => delete c.modules['Proof.antt'],
        (c) => (c.modules['Kit.antt'] = sha('changed libraries')),
        (c) => (c.modules['Lib.antt'] = sha('changed claim')),
        (c) => c.receipt.commands.generator.reverse(),
        (c) => delete c.receipt.files.compiler,
        (c) => (c.receipt.files['program.wasm'] = sha(Buffer.concat([wasm, Buffer.of(0)]))),
        (c) => (c.receipt.files.checker = sha('another checker'))
    ]) {
        const changed = structuredClone(saved)
        edit(changed)
        write(certificate, JSON.stringify(changed, null, 2) + '\n')
        assert.throws(() => cli('verify', '--emit-antt', 'rejected'), /Certificate differs/)
        assert.equal(existsSync(join(dir, 'rejected')), false)
    }

    write(join(dir, 'main.rt'), source.toString().replace('sequence.wrapping_add(count)', 'sequence ^ count'))
    build()
    assert.throws(() => cli('prove'), /No word-u32 certificate/)
    assert.equal(existsSync(certificate), false)
})

test('Reject partial export options and assumptions added to a mounted AnTT project', (t) => {
    const { dir, cli } = project(t)
    for (const args of [
        ['prove', '--emit-antt', 'out'],
        ['verify', '--emit-antt'],
        ['verify', '--emit-antt', ''],
        ['verify', '--emit-antt', 'out', 'extra'],
        ['verify', '--library']
    ])
        assert.throws(() => cli(...args), /Usage/)
    assert.equal(existsSync(join(dir, 'out')), false)

    const imported = join(dir, 'imported')
    mkdirSync(imported)
    const config = (path, project) => write(join(path, 'antt-project.json'), JSON.stringify(project))
    config(dir, { name: 'RattleWasmOutput', mounts: { SomeLibrary: 'imported' } })
    const dependency = { name: 'SomeLibrary' }
    config(imported, dependency)
    assert.equal(applicationProject(dir).mounts.SomeLibrary, imported)
    config(imported, { ...dependency, axioms: ['Prim.Axiom.lem'] })
    assert.throws(() => applicationProject(dir), /Expected no axioms in SomeLibrary/)
    config(imported, { ...dependency, mounts: { RattleWasmOutput: '.' } })
    assert.throws(() => applicationProject(dir), /Conflicting AnTT mount/)
    config(imported, { ...dependency, 'native-extensions': ['list'] })
    assert.throws(() => applicationProject(dir), /Unexpected native extension/)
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

test('Check the argument order and the full list of build inputs in AnTT', (t) => {
    const { dir, build } = project(t)
    build()
    const receipt = describe(dir, 'word-u32', { assumptions: terms }, sha('kernel'), sha('proofs'), sha('MIR'))
    const actual = buildTerm(receipt)
    const type = `from RattleWasmOutput.BuildRecipe use Build, Matches
from RattleWasmOutput.Source use ascii
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev original : Build
original = ${actual}

abbrev Valid : Build → Type 0
Valid b = Matches b (ascii "word-u32") (ascii "library")
    [ ascii "advance", ascii "distance", ascii "stride" ] [ ascii "ffi.json" ]

pub correct : Valid original
correct = (refl, refl, refl, refl, refl, refl, refl)
`
    verifyTerm(type)
    const edits = {
        scope: (b) => (b.scope = 'pure-u32'),
        profile: (b) => (b.profile = 'ffi'),
        flags: (b) => b.flags.reverse(),
        interface: (b) => (b.commands.compiler[6] = 'stage/os.interface'),
        order: (b) => b.commands.generator.splice(0, 4, '--export', 'distance', '--export', 'advance'),
        stack: (b) => (b.commands.generator[b.commands.generator.indexOf('8388608')] = '4194304'),
        libraries: (b) => (b.commands.generator[b.commands.generator.indexOf('stage/core.rtm')] = 'stage/os.rtm'),
        omitted: (b) => delete b.files.proofs,
        extra: (b) => (b.files['unused.rt'] = sha('unused'))
    }
    const cases = Object.entries(edits).map(([name, edit]) => {
        const b = structuredClone(receipt)
        edit(b)
        return [name, buildTerm(b)]
    })
    // Bypass the JS length check and send short and out-of-range bytes to AnTT.
    const digest = Buffer.from(receipt.files.compiler, 'hex')
    const tail = digest.subarray(1).join(', ')
    cases.push(
        ['short', actual.replace(digest.join(', '), tail)],
        ['wide', actual.replace(digest.join(', '), '256, ' + tail)]
    )
    const invalid = cases.map(([name, body]) => `
pub wrong-${name} : Valid (${body})
wrong-${name} = (refl, refl, refl, refl, refl, refl, refl)
`).join('')
    const changed = structuredClone(receipt)
    changed.files.checker = sha('another kernel')
    const mismatch = `
pub wrong-agreement : original ≡ (${buildTerm(changed)})
wrong-agreement = refl
`
    assert.throws(() => verifyTerm(type + invalid + mismatch), (error) => {
        for (const [name] of cases) assert.match(error.message, new RegExp('TypeMismatch.*wrong-' + name))
        assert.match(error.message, /TypeMismatch.*wrong-agreement/)
        return true
    })
})
