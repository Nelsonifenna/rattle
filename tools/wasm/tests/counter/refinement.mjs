import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync as read, rmSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { growthPaths } from './growth.mjs'

// Make the same obligations as the installed verifier. Use a separate
// engine run to check every proposed allocation and retry before replay.
const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '../..'))
const load = (name) => import(pathToFileURL(join(home, name)))
const { root, checker, emitProject } = await load('proofs/project.mjs')
const { installedLibraries } = await load('proofs/libraries.mjs')
const { describe, attach } = await load('proofs/artifact.mjs')
const { counterProject, expectedOutput } = await load('proofs/counter.mjs')
const { schedules } = await load('proofs/routes.mjs')
const { inputs } = await load('proofs/certificate.mjs')
const { build, sha } = await load('driver.mjs')

export function prepare(dir) {
    const work = mkdtempSync(join(tmpdir(), 'counter-replay-'))
    try {
        const bundle = join(work, '.rattle-wasm')
        mkdirSync(bundle)
        const source = read(join(import.meta.dirname, 'main.rt'))
        const out = read(join(import.meta.dirname, 'expected.txt'))
        write(join(work, 'main.rt'), source)
        const report = build(source, bundle)
        const bytes = read(join(bundle, 'program.wasm'))
        const mir = read(join(bundle, 'program.rtm'))
        const contract = JSON.parse(read(join(root, 'contracts.json'))).counter
        assert.equal(contract.source, sha(source))
        assert.equal(report.source, contract.source)
        assert.equal(report.module, sha(bytes))
        assert.equal(report.mir, sha(mir))
        assert.deepEqual(expectedOutput(), out)
        assert.deepEqual(schedules(), growthPaths(bundle, bytes, out))
        const libraries = installedLibraries(mir, 'counter')
        const recipe = describe(work, 'counter', contract, sha(read(checker)), inputs(), libraries.digest)
        const kit = attach(libraries, recipe, recipe)
        const { application, paths, traces } = counterProject(work, work, contract.assumptions, kit)
        assert.equal(paths, 77)
        assert.equal(traces, 69)
        emitProject(dir, application)
        return { module: report.module, mir: report.mir, paths, traces }
    } finally {
        rmSync(work, { recursive: true, force: true })
    }
}

if (import.meta.main) {
    if (process.argv.length !== 3) throw Error('Usage: node refinement.mjs NEW_DIRECTORY')
    console.log(JSON.stringify(prepare(resolve(process.argv[2]))))
}
