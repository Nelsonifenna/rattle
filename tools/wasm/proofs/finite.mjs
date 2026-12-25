import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { join } from 'node:path'
import { run, sha } from '../driver.mjs'
import { buildTerm } from './artifact.mjs'
import { list } from './deposit.mjs'
import { split } from './image.mjs'
import { checkHeap } from './heap.mjs'
import { verifyLinked } from './project.mjs'

function observed(code, stdout) {
    assert.ok(Number.isInteger(code) && code >= 0 && code <= 255, 'Expected one return byte')
    return stdout.length
        ? { name: 'FiniteReport', args: code + ' ' + list(stdout) }
        : { name: 'FiniteEntry', args: String(code) }
}

// A real worker proposes a byte and stdout. AnTT has to find the return
// instruction and recover each write from the decoded guest memory.
export function targetTerm(bytes, code, stdout = Buffer.alloc(0)) {
    const { name, args } = observed(code, stdout)
    return `from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.${name} use Target
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev pub image : Image
image = ${split(bytes).image}

pub returns : Target ${args} image
returns = (refl, refl, ${stdout.length ? '(refl, refl)' : 'refl'})
`
}

// Ask about the original bytes. Use the same result for a separate
// execution from the linked MIR store, including all installed libraries.
function finiteClaim(mir, bytes, code, stdout, terms, receipt) {
    const { name, args } = observed(code, stdout)
    const source = stdout.length ? 'Accept mir files budget (leaf []) file' : 'Source ' + code + ' mir files'
    const imports = stdout.length
        ? `from RattleWasmOutput.FiniteImage use Accept
from RattleWasmOutput.FiniteReplay use leaf
from RattleWasmOutput.FiniteEntry use budget`
        : 'from RattleWasmOutput.FiniteEntry use Source'
    return `pub mod Kit
pub mod Proof
from Application.Kit use rebuilt-mir, files, installed, joined, booted, produced
from Application.Proof use image, returns
from RattleWasmOutput.BuildRecipe use Build
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.${name} use Target, Receipt, agree
from RattleWasmOutput.MirDecoder use Bytes
${imports}
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev mir : Bytes
mir = ${list(mir)}

abbrev file : Image
file = ${split(bytes).image}

pub same : (rebuilt-mir ≡ mir) × (image ≡ file)
same = (refl, refl)

abbrev terms : List Bytes
terms = [ ${terms.map((s) => list(Buffer.from(s))).join(', ')} ]

abbrev expected : Build
expected = ${buildTerm(receipt)}

pub target : Target ${args} file
target = returns

pub source : ${source}
source = ${stdout.length ? '(refl, refl, (booted, refl))' : '(booted, refl)'}

pub receipt : Receipt ${args} mir files file terms expected produced
receipt = record {
    proof = agree ${args} {mir = mir} {xs = files} {file = file} installed joined booted refl source target;
    host = refl; rebuilt = refl; commands = (refl, refl, refl, refl, refl, refl, refl)
}
`
}

export async function checkFinite(project, scratch, terms, kit) {
    const out = join(scratch, '.rattle-wasm')
    const { stdout, code, reason, growth } = await run(read(join(scratch, 'main.rt')), out, 'node', true)
    assert.equal(reason, 'return', 'Expected _start to return a byte. The worker stopped with ' + reason)
    const result = stdout.length ? { code, stdout: sha(stdout), outputBytes: stdout.length } : { code }
    if (kit.returned) {
        const previous = kit.returned
        assert.ok(
            previous.code === code &&
                previous.stdout === result.stdout &&
                previous.outputBytes === result.outputBytes &&
                (growth || (previous.paths === undefined && previous.traces === undefined)),
            'Certificate differs from fresh evidence'
        )
    }
    const rebuilt = read(join(out, 'program.wasm'))
    const original = join(project, '.rattle-wasm')
    const mir = read(join(original, 'program.rtm'))
    const bytes = read(join(original, 'program.wasm'))
    const proof = kit.proof + `
abbrev pub files : List Library
files = inputs

abbrev pub rebuilt-mir : Bytes
rebuilt-mir = ${list(read(join(out, 'program.rtm')))}
`
    try {
        const linked = { ...kit, proof }
        if (growth)
            return { ...result, ...checkHeap(bytes, mir, rebuilt, code, stdout, growth, terms, linked) }
        const term = targetTerm(rebuilt, code, stdout)
        const claim = finiteClaim(mir, bytes, code, stdout, terms, kit.receipt)
        return { ...result, ...verifyLinked(term, claim, linked, { replay: true }) }
    } catch (error) {
        const detail = error.message
        if (/ResourceLimit|ETIMEDOUT/.test(detail))
            throw Error('AnTT reached the check limit. The MIR translation remains unproved.\n' + detail, { cause: error })
        if (/TypeMismatch: in `returns`/.test(detail))
            throw Error('AnTT could not confirm this guest. Check the return byte, stdout, memory growth and host calls.\n' + detail, { cause: error })
        if (/TypeMismatch: in `(?:source|run\d+)`/.test(detail))
            throw Error('AnTT could not match the guest outcome and writes with a linked MIR run.\n' + detail, { cause: error })
        throw error
    }
}
