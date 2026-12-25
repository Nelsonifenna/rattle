import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { join, resolve } from 'node:path'
import { list } from '../../proofs/deposit.mjs'

import { packed, readTables, vector } from '../../proofs/libraries.mjs'

export function declarationIn(bytes, name) {
    let source
    const library = unit(bytes, new Map(), (id, label) => {
        if (label.toString() !== name) return
        assert.equal(source, undefined, 'Duplicate MIR declaration ' + name)
        source = { id, label }
    })
    assert.ok(source, 'Missing MIR declaration ' + name)
    return { library, ...source }
}

function unit(bytes, registry, declaration) {
    const { header, functions, declarations, tail } = readTables(bytes, registry, declaration)
    return `(record { header = ${list(header)};
        function-count = ${list(functions.prefix)}; functions = ${vector(functions.rows.map(packed))};
        declaration-count = ${list(declarations.prefix)}; declarations = ${vector(declarations.rows.map(packed))};
        trailer = ${list(tail)} })`
}

export function libraryInputs(
    stage = process.env.RATTLE_WASM_STAGE || join(import.meta.dirname, '../../stage')
) {
    const libraries = ['core', 'os', 'access', 'global', 'alloc', 'heap', 'std']
    const registry = new Map()
    const units = libraries.map((name) => unit(read(resolve(stage, name + '.rtm')), registry))
    return { inputs: '[ ' + units.join(',\n    ') + ' ]', registry }
}

// A producer proposes the exact table. The consumer reads the eight MIR
// units and every WASM slot again in AnTT before accepting it.
export function counterLinks(app, names, definitions) {
    const { inputs, registry } = libraryInputs()
    unit(app, registry)
    const links = definitions.slice(11).map(({ body, params, results }, i) => {
        const slot = i + 16
        const name = names[slot]
        const entry = registry.get(name.toString('hex'))
        assert.ok(entry, 'No MIR function for ' + name)
        return `(record { slot = ${slot}; id = ${entry.id}; name = ${packed(name)}; mir = ${packed(entry.body)};
            signature = (${packed(params)}, ${packed(results)}); code = ${packed(body)} })`
    })
    return { inputs, table: vector(links) }
}
