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

export function unit(bytes, declaration, registry) {
    const { header, functions, declarations, tail } = readTables(bytes, registry, declaration)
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

export function libraries(files = mirFiles(), registry) {
    const rows = files.map((file) => unit(read(file), undefined, registry))
    return `[ ${rows.join(',\n    ')} ]`
}

// A producer proposes the exact table. The consumer reads the eight MIR
// units and every WASM slot again in AnTT before accepting it.
export function counterLinks(app, names, definitions) {
    const registry = new Map()
    const inputs = libraries(mirFiles(), registry)
    readTables(app, registry)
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

// Check the octets and both linked lookups, then require the same
// physical record in the first library, core.rtm.
export const coreMethod = '((refl, refl, refl, refl), refl)'

// Use the same host ID in the library scan and in the call proof.
function hostQuery(scope) {
    if (['u8-entry', 'pure-u32', 'word-u32', 'counter', 'finite-mir'].includes(scope))
        return { imports: 'from std.Option use none', query: 'none', free: 'tt' }
    assert.ok(scope === 'credit' || scope === 'echo', 'Unknown host contract')
    const module = scope === 'echo' ? 'EchoSource' : 'Deposit'
    return {
        imports: `from std.Option use some\nfrom RattleWasmOutput.${module} use foreign-id`,
        query: '(some foreign-id)',
        free: 'refl'
    }
}

export function libraryCheck(app, inputs, scope, definitions = '') {
    const { imports, query, free } = hostQuery(scope)
    return `${imports}
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.CounterLinks use Library
from RattleWasmOutput.MirInstalled use Certified, certify
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev application : Bytes
application = ${list(app)}

${definitions}abbrev inputs : List Library
inputs = ${inputs}

pub installed : Certified application inputs ${query}
installed = certify application inputs ${query} ((refl, refl), (refl, refl), ${free})
`
}

// Require the public result at the verifier's own bytes. Neither a
// successful scan nor a certificate for a different file will suffice.
export function libraryClaim(app, inputs, scope) {
    const { imports, query } = hostQuery(scope)
    return `pub mod Kit
from Application.Kit use installed
from RattleWasmOutput.CounterLinks use Library as Input
${imports}
from RattleWasmOutput.MirInstalled use Certified
from std.List use List, [], ◌∷◌, ◌++◌

abbrev files : List Input
files = ${inputs}

pub verified : Certified ${list(app)} files ${query}
verified = installed
`
}

// Check the large reductions separately. Each one can release its
// working memory before the next library enters the kernel.
function member(bytes, i) {
    return `abbrev lib${i} : Library
lib${i} = ${unit(bytes)}

pub format${i} : Format (header lib${i}) lib${i}
format${i} = record {
    header = record {
        start = refl; format = refl; compiler = refl; versions = refl; depth = refl; count = refl;
        emit = refl; size = refl; revision = refl; version-size = refl; bytes = refl
    };
    functions = refl; declarations = refl; first-bytes = refl; second-bytes = refl;
    tail = refl; length = refl; trailer = refl; unique = refl; types = refl
}

pub checksum${i} : Checked lib${i}
checksum${i} = refl

pub typed${i} : Typed (unpack lib${i})
typed${i} = (refl, refl)

pub member${i} : Member lib${i}
member${i} = record { format = format${i}; checksum = checksum${i}; typed = typed${i} }

`
}

export function linkProof(app, files, scope) {
    const names = files.map((_, i) => 'lib' + i)
    const inputs = '[ ' + names.join(', ') + ' ]'
    const checked = files.reduceRight((rest, _, i) => `(member${i}, ${rest})`, 'tt')
    return `from RattleWasmOutput.MirArchive use Format, Checked
from RattleWasmOutput.MirPackage use header, unpack, Typed, Member, CheckedFiles, Link, check
${libraryCheck(app, inputs, scope, files.map(member).join(''))}
pub validated : CheckedFiles inputs
validated = ${checked}

pub joined : Link application inputs
joined = check application inputs installed.bytes validated
    ((refl, refl), record { build = refl; functions = refl; declarations = refl })
`
}

export function installedLibraries(app, scope) {
    const files = mirFiles().map((file) => read(file))
    const proof = `from RattleWasmOutput.MirBoot use Ready, Resolved, resolve
${linkProof(app, files, scope)}
resolved : Resolved application inputs
resolved = λ _. (refl, refl)

pub booted : Ready application inputs
booted = resolve application inputs resolved
`
    const claim = libraryClaim(app, libraries(), scope)
    return { proof, claim, digest: sha(JSON.stringify([proof, claim])) }
}
