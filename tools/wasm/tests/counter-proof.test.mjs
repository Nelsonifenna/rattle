import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync as read, rmSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const load = (name) => import(pathToFileURL(join(home, name)))
const { root, checker, verifyTerm } = await load('proofs/project.mjs')
const { build, sha } = await load('driver.mjs')
const { describe, attach, buildTerm } = await load('proofs/artifact.mjs')
const { installedLibraries } = await load('proofs/libraries.mjs')
const { inputs, certify } = await load('proofs/certificate.mjs')
const { list } = await load('proofs/deposit.mjs')
const { counterProject, expectedOutput } = await load('proofs/counter.mjs')
const contract = JSON.parse(read(join(root, 'contracts.json'))).counter

function project(t) {
    const dir = mkdtempSync(join(tmpdir(), 'counter receipt '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bundle = join(dir, '.rattle-wasm')
    mkdirSync(bundle)
    const source = read(new URL('./counter/main.rt', import.meta.url))
    write(join(dir, 'main.rt'), source)
    const report = build(source, bundle)
    assert.equal(report.source, contract.source)
    assert.equal(report.proof, 'unchecked')
    return { dir, bundle }
}

test('Reject a missing or stale Counter path before exporting the proof', async (t) => {
    const { dir, bundle } = project(t)
    const libraries = installedLibraries(read(join(bundle, 'program.rtm')), 'counter')
    const receipt = describe(dir, 'counter', contract, sha(read(checker)), inputs(), libraries.digest)
    const kit = attach(libraries, receipt, receipt)
    const { application, paths, traces, stdout } = counterProject(dir, dir, contract.assumptions, kit)
    const output = read(new URL('./counter/expected.txt', import.meta.url))
    assert.deepEqual(expectedOutput(), output)
    assert.equal(stdout, sha(output))
    assert.equal(paths, 77)
    assert.equal(traces, 69)
    const modules = Object.fromEntries(Object.entries(application.files).map(([name, text]) => [name, sha(text)]))
    assert.equal(Object.keys(modules).length, 73)
    const file = join(bundle, 'certificate.json')
    const target = join(dir, 'review')
    for (const name of ['Route0.antt', 'Route68.antt', 'Assembly.antt', 'Lib.antt']) {
        const changed = { ...modules }
        if (name === 'Route0.antt') delete changed[name]
        else changed[name] = sha('different')
        const previous = { scope: 'counter', contract, receipt, libraries: kit.digest, modules: changed }
        write(file, JSON.stringify(previous))
        await assert.rejects(certify(dir, true, target), /Certificate differs from fresh evidence/)
        assert.ok(!existsSync(target))
        assert.deepEqual(JSON.parse(read(file)), previous)
    }

    const source = read(join(dir, 'main.rt'), 'utf8').replace('(1, 7), (1, 7)', '(1, 7), (1, 8)')
    write(join(dir, 'main.rt'), source)
    build(Buffer.from(source), bundle)
    await assert.rejects(certify(dir, false), /Expected a u8 literal/)
    assert.ok(!existsSync(file))
})

test('Keep all four Counter assumptions and require the Node.js build recipe in AnTT', (t) => {
    const { dir } = project(t)
    const recipe = describe(dir, 'counter', contract, sha('kernel'), sha('proofs'), sha('libraries'))
    function claim(terms, build) {
        return `from RattleWasmOutput.BuildRecipe use Build
from RattleWasmOutput.CounterReceipt use Recipe, contract
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev original : Build
original = ${buildTerm(build)}

pub commands : Recipe original
commands = (refl, refl, refl, refl, refl, refl, refl)

pub assumptions : contract ≡ [ ${terms.map((s) => list(Buffer.from(s))).join(', ')} ]
assumptions = refl
`
    }
    const terms = contract.assumptions
    assert.equal(terms.length, 4)
    verifyTerm(claim(terms, recipe))
    assert.throws(() => verifyTerm(claim(terms.slice(0, -1), recipe)), /TypeMismatch.*assumptions/)
    assert.throws(() => verifyTerm(claim(terms, { ...recipe, profile: 'threads' })), /TypeMismatch.*commands/)
})
