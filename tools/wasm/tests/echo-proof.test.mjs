import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
    cpSync,
    existsSync,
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
const { sha } = await load('driver.mjs')
const { root, verifyTerm } = await load('proofs/entry.mjs')
const { echoTerm, echoClaim } = await load('proofs/echo.mjs')
const terms = JSON.parse(read(join(root, 'contracts.json'))).echo.assumptions

function project(t) {
    const dir = mkdtempSync(join(tmpdir(), 'rattle echo '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const files = process.env.RATTLE_HOST_HOME ? join(home, 'examples/echo') : join(home, 'tests/echo')
    cpSync(files, dir, { recursive: true })
    const bundle = join(dir, '.rattle-wasm')
    const cli = (...args) =>
        execFileSync(join(home, 'bin/rattle-wasm'), args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' })
    const build = JSON.parse(cli('build', '--ffi'))
    return { dir, bundle, cli, build }
}

test('Prove the installed Echo call and check the same source, host and libraries on replay', (t) => {
    const { dir, bundle, cli, build } = project(t)
    assert.equal(cli('run', '--ffi'), '')
    const result = JSON.parse(cli('prove'))
    assert.deepEqual(result, { scope: 'echo', module: build.module, proof: 'unchecked', assumptions: terms })
    assert.equal(terms.length, 4)
    assert.deepEqual(JSON.parse(cli('verify')), result)

    const path = join(bundle, 'certificate.json')
    const original = read(path)
    const saved = JSON.parse(original)
    assert.deepEqual(saved.build, build)
    assert.equal(build.mir, sha(read(join(bundle, 'program.rtm'))))
    assert.equal(build.module, sha(read(join(bundle, 'program.wasm'))))
    assert.equal(saved.contract.source, build.source)
    assert.equal(saved.contract.binding, build.ffi)
    assert.equal(saved.contract.declarations, build.declarations)
    assert.match(saved.libraries, /^[0-9a-f]{64}$/)
    assert.match(saved.obligation, /^[0-9a-f]{64}$/)
    for (const edit of [
        (c) => (c.scope = 'u8-entry'),
        (c) => (c.libraries = '0'.repeat(64)),
        (c) => c.contract.assumptions.splice(2, 1)
    ]) {
        const changed = JSON.parse(original)
        edit(changed)
        write(path, JSON.stringify(changed, null, 2) + '\n')
        assert.throws(() => cli('verify'), /Certificate differs/)
    }

    for (const [file, replace, reason] of [
        ['main.rt', (text) => text.replace('echo(1.0)', 'echo(2.0)'), /No translation theorem/],
        ['ffi.json', (text) => text + '\n', /Changed echo ABI/],
        ['ffi.mjs', (text) => text.replace('=> value', '=> 0'), /Changed echo binding/]
    ]) {
        const name = join(dir, file)
        const text = read(name, 'utf8')
        write(path, original)
        write(name, replace(text))
        assert.throws(() => cli('verify'), reason)
        assert.throws(() => cli('prove'), reason)
        assert.ok(!existsSync(path))
        write(name, text)
    }
})

test('Require the Echo contract, initial blocks and store at every step in AnTT', (t) => {
    const { dir, bundle } = project(t)
    const input = {
        wasm: read(join(bundle, 'program.wasm')),
        abi: read(join(dir, 'ffi.json')),
        host: read(join(dir, 'ffi.mjs')),
        src: read(join(dir, 'main.rt')),
        mir: read(join(bundle, 'program.rtm'))
    }
    const term = echoTerm(input, terms)
    const claim = echoClaim(input, terms)
    verifyTerm(term, claim)
    const weaker = terms.filter((_, i) => i !== 2)
    assert.throws(
        () => verifyTerm(echoTerm(input, weaker), echoClaim(input, weaker)),
        /TypeMismatch.*certificate/
    )
    for (const [original, replacement] of [
        ['startup mir (some foreign-id)', 'startup mir (some 0)'],
        ['data-ok = λ _. ((refl,', 'data-ok = λ _. ((tt,'],
        ['instructions = (callee {t = 12}', 'instructions = (callee {t = 3}']
    ]) {
        const edit = term.replace(original, replacement)
        assert.notEqual(edit, term)
        assert.throws(() => verifyTerm(edit, claim), /TypeMismatch.*certificate/)
    }
    const changed = { ...input, host: Buffer.concat([input.host, Buffer.from('\n')]) }
    assert.throws(() => verifyTerm(term, echoClaim(changed, terms)), /TypeMismatch.*checked/)
})
