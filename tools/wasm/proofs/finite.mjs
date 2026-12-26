import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { join } from 'node:path'
import { run, sha } from '../driver.mjs'
import { buildTerm } from './artifact.mjs'
import { list } from './deposit.mjs'
import { ending, split } from './image.mjs'
import { checkHeap } from './heap.mjs'
import { verifyLinked } from './project.mjs'

function observed(bytes, code, stdout, reason) {
    const end = ending(code, reason)
    if (reason === 'return' && !stdout.length) {
        // An empty stdout can hide diagnostics or zero-length writes
        const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes))
        if (!imports.some((row) => row.module === 'sys' && (row.name === 'write' || row.name === 'report')))
            return { name: 'FiniteEntry', args: String(code), use: '' }
    }
    return { name: 'FiniteReport', args: end.term + ' ' + code + ' ' + list(stdout), use: end.use + '\n' }
}

// The worker proposes a reason, status and stdout. AnTT must recover
// the last instruction and every write from the decoded guest.
export function targetTerm(bytes, code, stdout = Buffer.alloc(0), reason = 'return') {
    const { name, args, use } = observed(bytes, code, stdout, reason)
    return `from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.${name} use Target
${use}from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev pub image : Image
image = ${split(bytes).image}

pub returns : Target ${args} image
returns = ${name === 'FiniteReport' ? '(refl, (refl, refl, (refl, refl)))' : '(refl, refl, refl)'}
`
}

// Ask about the original bytes. Use the same result for a separate
// execution from the linked MIR store, including all installed libraries.
function finiteClaim(mir, bytes, code, stdout, reason, terms, receipt) {
    const { name, args, use } = observed(bytes, code, stdout, reason)
    const report = name === 'FiniteReport'
    const source = report ? 'Accept mir files budget (leaf []) file' : 'Source ' + code + ' mir files'
    const imports = report
        ? `${use}from RattleWasmOutput.FiniteImage use Accept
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
source = ${report ? '(refl, refl, (booted, refl))' : '(booted, refl)'}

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
    assert.ok(reason === 'return' || reason === 'user-abort', 'The worker stopped with ' + reason)
    const result = { reason, code, ...(stdout.length ? { stdout: sha(stdout), outputBytes: stdout.length } : {}) }
    if (kit.returned) {
        const previous = kit.returned
        assert.ok(
            previous.reason === reason &&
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
            return { ...result, ...checkHeap(bytes, mir, rebuilt, code, stdout, growth, terms, linked, reason) }
        const term = targetTerm(rebuilt, code, stdout, reason)
        const claim = finiteClaim(mir, bytes, code, stdout, reason, terms, kit.receipt)
        return { ...result, ...verifyLinked(term, claim, linked, { replay: true }) }
    } catch (error) {
        const detail = error.message
        if (/ResourceLimit|ETIMEDOUT/.test(detail))
            throw Error('AnTT reached the check limit. The MIR translation remains unproved.\n' + detail, { cause: error })
        if (/TypeMismatch: in `returns\d*`/.test(detail))
            throw Error('AnTT could not confirm this guest. Check the exit reason, code, stdout, memory growth and host calls.\n' + detail, { cause: error })
        if (/TypeMismatch: in `(?:source|run\d+)`/.test(detail))
            throw Error('AnTT could not match the guest outcome and writes with a linked MIR run.\n' + detail, { cause: error })
        throw error
    }
}
