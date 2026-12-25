import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { mirFiles, sha } from '../driver.mjs'
import { list } from './deposit.mjs'

// A high one bit keeps every trailing zero. Pack a whole physical record,
// including its own ID, name length and payload length, in one numeral.
export const packed = (bytes) => '0x01' + Buffer.from(bytes).reverse().toString('hex')

export function vector(items) {
    if (!items.length) return '[]'
    const blocks = []
    for (let i = 0; i < items.length; i += 48) blocks.push('[ ' + items.slice(i, i + 48).join(', ') + ' ]')
    return '(' + blocks.join(' ++\n        ') + ')'
}

export function readTables(bytes, registry, declaration) {
    let pos = 0
    function take(n) {
        const at = pos
        pos += n
        assert.ok(pos <= bytes.length, 'Truncated MIR record')
        return bytes.subarray(at, pos)
    }
    function count() {
        const b = take(1)[0]
        return b < 255 ? b : take(4).readUInt32LE()
    }
    function table(functions) {
        const start = pos
        const n = count()
        const prefix = bytes.subarray(start, pos)
        const rows = []
        for (let i = 0; i < n; i++) {
            const at = pos
            const id = take(8).readBigUInt64LE()
            const label = take(count())
            const body = take(take(4).readUInt32LE())
            if (functions && registry) {
                const key = label.toString('hex')
                assert.ok(!registry.has(key), 'Duplicate MIR function name')
                registry.set(key, { id, body })
            } else if (!functions) declaration?.(id, label)
            rows.push(bytes.subarray(at, pos))
        }
        return { prefix, rows }
    }
    const header = take(58)
    const functions = table(true)
    const declarations = table(false)
    const tail = bytes.subarray(pos)
    assert.deepEqual(
        Buffer.concat([
            header,
            functions.prefix,
            ...functions.rows,
            declarations.prefix,
            ...declarations.rows,
            tail
        ]),
        bytes
    )
    return { header, functions, declarations, tail }
}

export function unit(bytes, declaration) {
    const { header, functions, declarations, tail } = readTables(bytes, undefined, declaration)
    const fields = [
        ['header', list(header)],
        ['function-count', list(functions.prefix)],
        ['functions', vector(functions.rows.map(packed))],
        ['declaration-count', list(declarations.prefix)],
        ['declarations', vector(declarations.rows.map(packed))],
        ['trailer', list(tail)]
    ]
    return '(record { ' + fields.map(([key, value]) => key + ' = ' + value).join('; ') + ' })'
}

export function libraries(files = mirFiles()) {
    const rows = files.map((file) => unit(read(file)))
    return `[ ${rows.join(',\n    ')} ]`
}

// Read the physical files again. The only variable text in the obligation
// comes from the bytes and the choice of the credit host contract.
export function libraryCheck(app, inputs, credit) {
    const query = credit ? '(some foreign-id)' : 'none'
    return `from RattleWasmOutput.Deposit use foreign-id
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.CounterLinks use Library
from RattleWasmOutput.MirInstalled use Certified, certify
from std.List use List, [], ◌∷◌, ◌++◌
from std.Option use some, none
from std.Path use refl

abbrev application : Bytes
application = ${list(app)}

abbrev inputs : List Library
inputs = ${inputs}

pub installed : Certified application inputs ${query}
installed = certify application inputs ${query} ((refl, refl), (refl, refl), ${credit ? 'refl' : 'tt'})
`
}

// Require the public result at the verifier's own bytes. Neither a
// successful scan nor a certificate for a different file will suffice.
export function libraryClaim(app, inputs, credit) {
    const query = credit ? '(some foreign-id)' : 'none'
    return `pub mod Kit
from Application.Kit use installed
from RattleWasmOutput.CounterLinks use Library as Input
from RattleWasmOutput.Deposit use foreign-id
from RattleWasmOutput.MirInstalled use Certified
from std.List use List, [], ◌∷◌, ◌++◌
from std.Option use some, none

abbrev files : List Input
files = ${inputs}

pub verified : Certified ${list(app)} files ${query}
verified = installed
`
}

export function installedLibraries(app, credit) {
    const inputs = libraries()
    const proof = libraryCheck(app, inputs, credit)
    const claim = libraryClaim(app, inputs, credit)
    return { proof, claim, digest: sha(JSON.stringify([proof, claim])) }
}
