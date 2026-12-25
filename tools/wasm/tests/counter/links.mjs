import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { join, resolve } from 'node:path'
import { list } from '../../proofs/deposit.mjs'

// A high one bit keeps every trailing zero. Pack a whole physical record,
// including its own ID, name length and payload length, in one numeral.
const packed = (bytes) => '0x01' + Buffer.from(bytes).reverse().toString('hex')

function vector(items) {
    if (!items.length) return '[]'
    const blocks = []
    for (let i = 0; i < items.length; i += 48) blocks.push('[ ' + items.slice(i, i + 48).join(', ') + ' ]')
    return '(' + blocks.join(' ++\n        ') + ')'
}

function unit(bytes, registry) {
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
            if (functions) {
                const key = label.toString('hex')
                assert.ok(!registry.has(key), 'Duplicate MIR function name')
                registry.set(key, { id, body })
            }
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
