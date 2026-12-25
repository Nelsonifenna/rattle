import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { join } from 'node:path'
import { sha } from '../driver.mjs'
import { list } from './deposit.mjs'
import { applicationClaim, strings, verifyTerm } from './entry.mjs'

// The ABI chooses which theorem to try. The theorem reads the raw bytes
// and checks every name, type and operation again.
export function libraryScope(exports) {
    assert.ok(Array.isArray(exports) && exports.length, 'Expected a nonempty library')
    return exports.some((e) => e.params?.length === 2) ? 'word-u32' : 'pure-u32'
}

// Only decimal bytes and the number of declarations enter the proof term.
// AnTT reads the source and ABI, resolves each MIR symbol and decodes each export.
function inputs({ source, abi, mir, wasm, terms }) {
    const { imports, exports } = JSON.parse(abi)
    const words = libraryScope(exports) === 'word-u32'
    assert.deepEqual(imports, [], 'A certified arithmetic library cannot import host functions')
    const data = [source, abi, mir, wasm].map((buffer) => {
        assert.ok(Buffer.isBuffer(buffer) && buffer.length, 'Missing library input')
        return list(buffer)
    })
    return { data, terms: strings(terms), count: exports.length, words, type: words ? 'WordEvidence' : 'Library' }
}

export function libraryTerm(input) {
    const { data, terms, count, words, type } = inputs(input)
    const bindings = ['src', 'abi', 'mir', 'file'].map(
        (name, i) => `abbrev ${name} : Bytes\n${name} = ${data[i]}`
    )
    const plain = 'λ p id x found. simp (found, pure-bind)'
    const frame = '((λ st x. refl), λ g v w. (refl, refl))'
    const row = words
        ? '(refl, refl, refl, refl, refl, (refl, refl, refl), (refl, refl, refl), '
        : `((refl, refl), refl, refl, refl, refl, refl, (${plain}), ${frame}, `
    const rows = row.repeat(count) + 'tt' + ')'.repeat(count)
    const imports = words
        ? 'from RattleWasmOutput.WordLink use WordEvidence, check'
        : 'from RattleTrees.Proofs.Tree use pure-bind\nfrom RattleWasmOutput.PureLink use Library, check'
    return `${imports}
from RattleWasmOutput.CounterMemory use Bytes
from RattleWasmOutput.MirStartup use startup
from RattleWasmOutput.GuestStartup use start as instantiate
from std.Bool use false
from std.Option use none
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl

${bindings.join('\n\n')}

abbrev assumptions : List Bytes
assumptions = ${terms}

pub certificate : ${type} src abi mir file assumptions ${count}
certificate = check src abi mir file assumptions ${count} refl refl
    (startup mir none (tt, λ _. refl))
    (instantiate false none file ((refl, refl, refl), tt)) ${words ? '(λ _. refl)' : 'refl'}
    refl refl refl refl
    ${rows}
`
}

// Check the theorem against the user's files even when the producer supplies
// a valid proof about a different build.
export function libraryClaim(input, kit) {
    const { data, terms, count, type } = inputs(input)
    return applicationClaim(type, `${data.join('\n    ')}\n    ${terms} ${count}`, kit)
}

function load(project, terms) {
    const bundle = join(project, '.rattle-wasm')
    return {
        source: read(join(project, 'main.rt')),
        abi: read(join(project, 'ffi.json')),
        mir: read(join(bundle, 'program.rtm')),
        wasm: read(join(bundle, 'program.wasm')),
        terms
    }
}

export function checkLibrary(project, scratch, terms, kit) {
    const input = load(scratch, terms)
    const producer = libraryTerm(input)
    const consumer = libraryClaim(load(project, terms), kit)
    try {
        // A bad export can fail before we decode all seven libraries.
        // The final check still reads the complete application and kit.
        if (kit) verifyTerm(producer)
        verifyTerm(producer, consumer, { kit: kit?.proof })
    } catch (error) {
        if (!/TypeMismatch.*certificate/.test(error.message)) throw error
        if (libraryScope(JSON.parse(input.abi).exports) === 'word-u32')
            throw Error(
                'No word-u32 certificate. Each export must take two u32 arguments and return ' +
                    'left.wrapping_add(right), left.wrapping_sub(right) or left.wrapping_mul(right). ' +
                    'Check the names, types and order in ffi.json.\n' + error.message,
                { cause: error }
            )
        throw Error(
            'No pure-u32 certificate. Check the names, types and order of all exports in ffi.json. ' +
                'Expected one u32 input and an identity, a literal, & | ^ / % with a constant, ' +
                'or a cast to u8 or i32. Division and remainder need a nonzero divisor.\n' +
                error.message,
            { cause: error }
        )
    }
    return { obligation: sha(JSON.stringify([producer, consumer])) }
}
