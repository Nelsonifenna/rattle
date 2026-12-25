import assert from 'node:assert/strict'
import { mkdirSync, readFileSync as read, writeFileSync as write } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { counterTerms } from './image.mjs'
import { growthPaths } from './growth.mjs'
import { assembly, routes, scenario } from './routes.mjs'

// Generate a standalone project. The entry and all seven libraries
// come from the same build as the unmodified guest.
const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '../..'))
const load = (name) => import(pathToFileURL(join(home, name)))
const { root, applicationProject } = await load('proofs/project.mjs')
const { installedLibraries } = await load('proofs/libraries.mjs')
const { build, sha } = await load('driver.mjs')

export function prepare(dir) {
    mkdirSync(dir, { mode: 0o700 })
    const bundle = join(dir, 'bundle')
    mkdirSync(bundle)
    const source = read(join(import.meta.dirname, 'main.rt'))
    const out = read(join(import.meta.dirname, 'expected.txt'))
    const report = build(source, bundle)
    const bytes = read(join(bundle, 'program.wasm'))
    const mir = read(join(bundle, 'program.rtm'))
    assert.equal(report.source, sha(source))
    assert.equal(report.module, sha(bytes))
    assert.equal(report.mir, sha(mir))
    const { producer, consumer } = counterTerms(source, mir, bytes, out, 1)
    const { proof } = installedLibraries(mir, 'counter')
    const paths = growthPaths(bundle, bytes, out)
    const tree = routes(paths)
    assert.equal(tree.witnesses.length, 69)
    const src = join(dir, 'src')
    mkdirSync(src)
    const put = (file, text) => write(join(src, file + '.antt'), text, { flag: 'wx' })
    write(join(dir, 'antt-project.json'), JSON.stringify(applicationProject(join(root, 'output')), null, 2) + '\n')
    put('Kit', proof + `
abbrev pub mir : Bytes
mir = application

abbrev pub files : List Library
files = inputs
`)
    put('Proof', producer)
    put('Assembly', assembly(tree))
    const modules = []
    const imports = []
    // Keep the witness tasks separate. The kernel can check independent
    // traces in parallel and release the working memory after each one.
    for (const [i, witness] of tree.witnesses.entries()) {
        const name = 'Route' + i
        put(name, scenario(out, witness, i))
        modules.push('pub mod ' + name)
        imports.push('from Application.' + name + ' use path' + i)
    }
    put('Lib', `pub mod Kit
pub mod Assembly
${modules.join('\n')}
from Application.Kit use installed, joined, booted
from Application.Assembly use assemble
${imports.join('\n')}
from RattleWasmOutput.CounterRefinement use Certificate, certify
from RattleWasmOutput.CounterSteps use Checked, check
from RattleWasmOutput.CounterSource use program
from RattleWasmOutput.CounterPaths use Paths
from RattleWasmOutput.CounterTrace use schedule, prints
${consumer}
pub all-paths : Paths (program libraries joined.application) [] (schedule (prints 1 out))
all-paths = assemble (program libraries joined.application) out ${tree.witnesses.map((_, i) => 'path' + i).join(' ')}

pub checked-run : Certificate input application libraries file proposed out
checked-run = certify checked installed joined booted all-paths

pub checked-steps : Checked input application libraries file proposed out
checked-steps = check checked-run
`)
    return { module: report.module, mir: report.mir, paths: paths.length, traces: tree.witnesses.length }
}

if (import.meta.main) {
    if (process.argv.length !== 3) throw Error('Usage: node refinement.mjs NEW_DIRECTORY')
    console.log(JSON.stringify(prepare(resolve(process.argv[2]))))
}
