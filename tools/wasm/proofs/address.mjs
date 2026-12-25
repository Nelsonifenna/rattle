import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync as read } from 'node:fs'
import { join } from 'node:path'
import { sha } from '../driver.mjs'
import { checkListing, inspect } from '../inspect.mjs'
import { list } from './deposit.mjs'
import { verifyTerm } from './entry.mjs'

// Take all proof inputs from the validated binary.
function instructions(file, bytes) {
    const listing = execFileSync('wasm-objdump', ['-d', file], {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 64 * 1024 * 1024
    })
    return checkListing(bytes, listing)
}

// The length of an unsigned immediate also selects the constructor for each continuation byte.
function unsigned(bytes, wide = false) {
    const suffix = wide ? '64' : ''
    let pos = 0
    function next() {
        assert.ok(pos < bytes.length && pos < 5, 'Invalid memory immediate')
        const byte = bytes[pos++]
        if (byte < 128) return { n: byte, proof: '(terminal' + suffix + ' omega omega λ last. omega)' }
        const high = next()
        return {
            n: high.n * 128 + byte - 128,
            proof: '(continued' + suffix + ' {high = ' + high.n + '} omega omega omega ' + high.proof + ')'
        }
    }
    return { ...next(), size: pos }
}

const integerLoad = (op) => op === 40 || op === 41 || (op >= 44 && op <= 53)
const integerStore = (op) => op === 54 || op === 55 || (op >= 58 && op <= 62)

function memoryArgument(memory) {
    const align = unsigned(memory)
    const offset = unsigned(memory.subarray(align.size), true)
    assert.equal(align.size + offset.size, memory.length, 'Unexpected memory instruction boundary')
    return {
        offset: offset.n,
        proof: ' refl omega (aligned ' + align.proof + ' omega omega ' + offset.proof + ' omega)'
    }
}

function instructionTerm(id, opcode, memory) {
    const { offset, proof } = memoryArgument(memory)
    const read = integerLoad(opcode)
    const type = read ? 'IntegerRead' : 'IntegerWrite'
    const rule = read ? 'integer-read' : 'integer-write'
    const bytes = '(' + [...memory, 'tail'].join(' ∷ ') + ')'
    return `
pub access${id} : (tail : List ℕ) → ${type} ${opcode} ${offset} ${bytes} tail
access${id} tail = ${rule} {op = ${opcode}} {offset = ${offset}} {bytes = ${bytes}} {tail = tail}${proof}
`
}

function fragment(bytes, rows, k) {
    const start = rows[k].start
    const at = (i) => rows[k + i]?.start
    const op = (i) => rows[k + i]?.opcode
    const local = (i) => unsigned(bytes.subarray(at(i) + 1, at(i + 1)))
    const i = local(0)
    const again = local(6)
    const load = op(8) === 33 && op(9) === 32 && integerLoad(op(10))
    const store = op(8) === 33 && op(9) === 32 && op(10) === 32 && integerStore(op(11))
    const last = load ? 10 : store ? 11 : 7
    const end = at(last + 1)
    assert.ok(end > start && end - start <= 48, 'Unexpected address sequence')
    const seq = (offset) => '(' + [...bytes.subarray(offset, end), 'tail'].join(' ∷ ') + ')'
    const guard = '(' + i.proof + ', ' + again.proof + ')'
    const prefix = '{i = ' + i.n + '} {read = ' + seq(at(6) + 1) + '}'
    let action = 'narrow'
    let term = 'guarded ' + prefix + ' ' + guard
    if (load || store) {
        const j = local(8)
        const reload = local(9)
        const memory = bytes.subarray(at(last) + 1, end)
        const { offset, proof: access } = memoryArgument(memory)
        const v = store ? local(10) : null
        const fields = {
            i: i.n,
            j: j.n,
            ...(store ? { v: v.n } : {}),
            op: op(last),
            offset,
            read: seq(at(6) + 1),
            save: seq(at(8) + 1),
            fetch: seq(at(9) + 1),
            ...(store ? { get: seq(at(10) + 1) } : {}),
            bytes: seq(at(last) + 1)
        }
        const args = Object.entries(fields)
            .map(([field, value]) => `{${field} = ${value}}`)
            .join(' ')
        action = store
            ? `(store-at ${j.n} ${v.n} ${op(last)} ${offset})`
            : `(load-at ${j.n} ${op(last)} ${offset})`
        const place = '(' + guard + ', ' + j.proof + ', ' + reload.proof + ')'
        if (store) {
            term = 'writing ' + args + ' ' + place + ' ' + v.proof + access
        } else term = 'reading ' + args + ' ' + place + access
    }
    return {
        index: i.n,
        action,
        start,
        end,
        kind: load ? 'load' : store ? 'store' : 'guard',
        hex: bytes.subarray(start, end).toString('hex'),
        statement: seq(start),
        term
    }
}

// The first two helpers map and unmap pages. The region helpers return
// one local after unlocking. Locate them by body index, ignoring names.
export function mutexEvidence(bytes, rows) {
    const sites = []
    let text = ''
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).filter(
        (i) => i.kind === 'function'
    ).length
    const helpers = [
        [0, 'map-pages'],
        [1, 'unmap-pages'],
        [13, 'take-region'],
        [14, 'give-region']
    ]
    for (const [body, helper] of helpers) {
        const code = rows.filter((row) => row.body === body)
        const end = code.length - (body < 2 ? 1 : 2)
        assert.ok(end > 21 && code.at(-1).opcode === 11, 'Missing allocator lock in body ' + body)
        const take = code[0].start
        const enter = code[14].start
        const give = code[end - 7].start
        const exit = code[end].start
        const start = code[0].bodyStart
        const stop = code.at(-1).start + 1
        sites.push({ body, start, take, enter, give, exit, stop })
        text += `
pub allocator${body} : Mutex ${helper} ${imports} ${list(bytes.subarray(start, stop))}
allocator${body} = mutex {helper = ${helper}} {k = ${imports}} refl omega
`
    }
    return { sites, text }
}

// Recover a candidate copy plan. AnTT independently reads the entire
// initializer, including both page counts, memory.init and data.drop.
export function initialization(bytes, rows) {
    const { segments } = inspect(bytes, true)
    const code = rows.filter((row) => row.body === 17)
    assert.ok(segments.length && code.length === 11 + 5 * segments.length, 'Unexpected worker initializer')
    const start = code[0].bodyStart
    const stop = code.at(-1).start + 1
    const operand = (row) => unsigned(bytes.subarray(row.start + 1)).n
    const pages = operand(code[0])
    const writes = segments.map(({ length }, i) => [operand(code[10 + 5 * i]), length])
    const first = segments[0]
    assert.ok(first.length > 0 && first.length <= 4, 'Expected one heap cursor word')
    const cursor = list(bytes.subarray(first.start, first.start + first.length))
    const address = writes[0][0]
    let safe = 'done'
    for (let i = writes.length - 1; i > 0; i--) {
        const [d, n] = writes[i]
        safe = `(image {size = ${pages * 65536}} {d = ${d}} {n = ${n}} omega omega ${safe})`
    }
    const plan =
        writes.length === 1
            ? '[]'
            : '[ ' +
              writes
                  .slice(1)
                  .map(([d, n]) => '(' + d + ', ' + n + ')')
                  .join(', ') +
              ' ]'
    const body = list(bytes.subarray(start, stop))
    const lengths = '[ ' + segments.map((s) => s.length).join(', ') + ' ]'
    const text = `
pub initialized : Initialized ${body} ${lengths} ${pages} ${cursor} ${address} ${plan}
initialized = initialize {body = ${body}} {lengths = ${lengths}} {pages = ${pages}}
    {bytes = ${cursor}} {d = ${address}} {writes = ${plan}} refl omega omega omega omega refl ${safe}
`
    return { text, site: { body: 17, start, stop, pages, writes, cursorOffset: first.start } }
}

export function guardTerm(f, name) {
    return `
pub ${name} : (tail : List ℕ) → Checked ${f.index} ${f.action} ${f.statement} tail
${name} tail = checked (${f.term})
`
}

export function addressEvidence(file, threaded = false) {
    const bytes = read(file)
    new WebAssembly.Module(bytes)
    const rows = instructions(file, bytes)
    const init = threaded ? initialization(bytes, rows) : { text: '', site: null }
    const locks = threaded ? mutexEvidence(bytes, rows) : { sites: [], text: '' }
    const patterns = new Map()
    const sites = []
    const accesses = new Map()
    const offsets = []
    for (let k = 0; k < rows.length; k++) {
        const { opcode } = rows[k]
        if (integerLoad(opcode) || integerStore(opcode)) {
            const start = rows[k].start
            const end = rows[k + 1]?.start
            assert.ok(end > start && end - start <= 11, 'Expected a wasm32 memory instruction')
            const hex = bytes.subarray(start, end).toString('hex')
            if (!accesses.has(hex))
                accesses.set(hex, instructionTerm(accesses.size, opcode, bytes.subarray(start + 1, end)))
            offsets.push([start, hex])
        }
        if (opcode !== 34 || rows[k + 1]?.opcode !== 66) continue
        const limit = bytes.subarray(rows[k + 1].start, rows[k + 2]?.start).toString('hex')
        if (
            limit !== '42ffffffff0f' &&
            !(rows[k + 2]?.opcode === 86 && rows[k + 6]?.opcode === 32 && rows[k + 7]?.opcode === 167)
        )
            continue
        const f = fragment(bytes, rows, k)
        if (!patterns.has(f.hex)) patterns.set(f.hex, { ...f, id: patterns.size })
        sites.push([f.start, f.end, f.kind, patterns.get(f.hex).id])
    }
    assert.ok(sites.length || offsets.length, 'No address guard or integer access found')
    const text =
        `from Prim.Native.Nat use ℕ
from RattleWasm.Binary use terminal, continued, terminal64, continued64
from RattleWasm.Typing use aligned
from RattleWasmOutput.Initialize use Checked as Initialized, checked as initialize, image, done
from RattleWasmOutput.Mutex use Checked as Mutex, checked as mutex, map-pages, unmap-pages, take-region, give-region
from RattleWasmOutput.Address use Checked, checked, narrow, load-at, store-at, guarded, reading, writing
from RattleWasmOutput.Address use IntegerRead, IntegerWrite, integer-read, integer-write
from std.List use List, ◌∷◌, [], ◌++◌
from std.Path use refl
` +
        Array.from(patterns.values(), (f) => guardTerm(f, 'site' + f.id)).join('') +
        Array.from(accesses.values()).join('') +
        locks.text +
        init.text
    return {
        text,
        rows,
        fragments: Array.from(patterns.values()),
        sites,
        offsets,
        locks: locks.sites,
        init: init.site,
        patterns: patterns.size,
        operations: offsets.length,
        module: sha(bytes)
    }
}

export function checkMemory(out, report) {
    const { text, sites, offsets, locks, init, patterns, operations, module } = addressEvidence(
        join(out, 'program.wasm'),
        report.profile === 'threads'
    )
    assert.equal(module, report.module)
    verifyTerm(text)
    const counts = (kind) => sites.filter((s) => s[2] === kind).length
    return {
        scope: 'address-fragments',
        proof: 'unchecked',
        module,
        mir: report.mir,
        allocatorLocks: locks,
        initializer: init,
        guards: sites.length,
        loads: counts('load'),
        stores: counts('store'),
        integerMemoryOperations: operations,
        guardsOnly: counts('guard'),
        otherIntegerMemoryOperations: operations - counts('load') - counts('store'),
        patterns,
        locations: sha(JSON.stringify({ sites, offsets, locks, init })),
        obligation: sha(text)
    }
}
