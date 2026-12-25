import { readFileSync as read } from 'node:fs'
import { join } from 'node:path'
import { list } from './deposit.mjs'
import { applicationProject, root, verifyProject } from './project.mjs'
import { assembly, routes, scenario, schedules } from './routes.mjs'
import { buildTerm } from './artifact.mjs'
import { sha } from '../driver.mjs'
import { counterLinks } from './libraries.mjs'
import { split } from './image.mjs'

// Check what the edited guest actually does first. The consumer always
// asks for the original three writes to stdout with the same source and MIR.
export function counterTerms(source, mir, bytes, output, fd) {
    const { image, names, definitions } = split(bytes)
    const { inputs, table } = counterLinks(mir, names, definitions)
    const observed = fd === null ? 'trapped' : `prints ${fd} ${list(output)}`
    const producer = `from Prim.Native.Nat use ℕ
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterLinks use Binding
from RattleWasmOutput.CounterTrace use success, ${fd === null ? 'trapped' : 'prints'}
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev pub image : Image
image = ${image}

abbrev pub proposed : List Binding
proposed = ${table}

abbrev pub digest : List ℕ
digest = ${list(Buffer.from(sha(bytes), 'hex'))}

pub observed : success image ≡ ${observed}
observed = refl
`
    const consumer = `pub mod Proof
from Prim.Native.Nat use ℕ
from Application.Proof use image, digest, proposed
from RattleWasmOutput.Counter use check-add
from RattleWasmOutput.CounterCalls use Calls
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterLinks use Library, bindings
from RattleWasmOutput.CounterMain use HasMain, check-main
from RattleWasmOutput.CounterTrace use Execution
from RattleWasmOutput.CounterHost use Evidence
from std.List use List, [], ◌∷◌, ◌++◌
from std.Option use some
from std.Path use refl, ◌≡◌

abbrev file : Image
file = ${image}

pub bound : (image ≡ file) × (digest ≡ ${list(Buffer.from(sha(bytes), 'hex'))})
bound = (refl, refl)

abbrev input : List ℕ
input = ${list(source)}

abbrev application : List ℕ
application = ${list(mir)}

abbrev libraries : List Library
libraries = ${inputs}

abbrev out : List ℕ
out = ${list(output)}

pub verify-main : HasMain input application
verify-main = check-main input application (1, 7) (1, 7) (2, 1) refl refl refl

pub verify-links : bindings application libraries file ≡ some proposed
verify-links = refl

pub verify-calls : Calls input file proposed
verify-calls = (refl, refl)

pub verify-execution : Execution file out
verify-execution = refl

pub checked : Evidence input application libraries file proposed out
checked = record { method = check-add input application refl refl; main = verify-main; expected = (refl, refl);
    size = refl; bindings = refl; linked = verify-links; calls = verify-calls; execution = verify-execution }
`
    return { producer, consumer }
}

// The expected writes come from the Counter example. AnTT checks them
// against the source, both executables and every admitted host reply.
export function expectedOutput() {
    const examples = root === import.meta.dirname ? '../tests' : '../examples'
    return read(join(import.meta.dirname, examples, 'counter/expected.txt'))
}

function load(project, out) {
    const bundle = join(project, '.rattle-wasm')
    return counterTerms(
        read(join(project, 'main.rt')),
        read(join(bundle, 'program.rtm')),
        read(join(bundle, 'program.wasm')),
        out,
        1
    )
}

export function counterProject(project, scratch, terms, kit) {
    const out = expectedOutput()
    const { producer } = load(scratch, out)
    const { consumer } = load(project, out)
    const paths = schedules()
    const tree = routes(paths)
    const files = {}
    const put = (name, body) => {
        files[name + '.antt'] = body
    }
    put('Kit', kit.proof + `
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
from Application.Kit use installed, joined, booted, produced
from RattleWasmOutput.BuildRecipe use Build
from RattleWasmOutput.CounterReceipt use Receipt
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

abbrev expected : Build
expected = ${buildTerm(kit.receipt)}

abbrev terms : List (List ℕ)
terms = [ ${terms.map((s) => list(Buffer.from(s))).join(', ')} ]

pub receipt : Receipt input application libraries file proposed out terms expected produced
receipt = record {
    proof = checked-steps; host = refl; rebuilt = refl;
    commands = (refl, refl, refl, refl, refl, refl, refl)
}
`)
    return {
        application: { project: applicationProject(join(root, 'output')), files },
        paths: paths.length,
        traces: tree.witnesses.length,
        stdout: sha(out)
    }
}

export function checkCounter(project, scratch, terms, kit) {
    const { application, ...evidence } = counterProject(project, scratch, terms, kit)
    return { ...evidence, ...verifyProject(application, kit, { exhaustive: true }) }
}
