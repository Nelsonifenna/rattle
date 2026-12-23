import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const base = [
    ['rattle', 'abort', '7f', ''],
    ['rattle', 'trap', '7f7f', ''],
    ['rattle', 'remainder', '7c7c', '7c'],
    ['rattle', 'fused', '7c7c7c', '7c'],
    ['rattle', 'fused_single', '7d7d7d', '7d'],
    ['sys', 'write', '7e7e7e', '7e'],
    ['sys', 'report', '7e7e', '7e']
]

function signature(types) {
    const codes = new Map([
        ['i32', '7f'],
        ['i64', '7e'],
        ['f32', '7d'],
        ['f64', '7c']
    ])
    if (!Array.isArray(types) || types.some((type) => !codes.has(type)))
        throw Error('Unsupported FFI signature')
    return types.map((type) => codes.get(type)).join('')
}

export function inspect(bytes, shared = false, bindings = [], exposed = []) {
    if (bytes.length > 8 * 1024 * 1024) throw Error('Module too large')
    const module = new WebAssembly.Module(bytes)
    const imports = WebAssembly.Module.imports(module)
    const abi = base.slice(0, 3)
    const optional = base.slice(3)
    for (const { module, name } of imports) {
        const entry = optional.find(([m, n]) => m === module && n === name)
        if (!entry) continue
        if (abi.includes(entry)) throw Error('Unsupported imports')
        abi.push(entry)
    }
    if (shared) abi.push(['rattle', 'spawn', '7f7e7f7f', '7f'], ['env', 'memory'])
    if (!Array.isArray(bindings) || new Set(bindings.map((b) => b.name)).size !== bindings.length)
        throw Error('Invalid FFI declarations')
    for (const { name, params, results } of bindings) {
        if (typeof name !== 'string' || !name.startsWith('app::')) throw Error('Invalid foreign symbol')
        abi.push(['ffi', name, signature(params), signature(results)])
    }
    const order = new Map(imports.map(({ module, name }, i) => [module + ':' + name, i]))
    if (bindings.length) abi.sort((a, b) => order.get(a[0] + ':' + a[1]) - order.get(b[0] + ':' + b[1]))
    if (imports[0]?.kind !== 'function' || imports[1]?.name !== 'trap' || imports[1]?.module !== 'rattle')
        throw Error('Unexpected fallback index')
    if (
        imports.length !== abi.length ||
        imports.some(
            ({ module, name, kind }, i) =>
                kind !== (abi[i][2] === undefined ? 'memory' : 'function') ||
                module !== abi[i][0] ||
                name !== abi[i][1]
        )
    )
        throw Error('Unsupported imports')
    const imported = imports.filter((i) => i.kind === 'function').length
    let at = 8
    function count() {
        let n = 0
        for (let shift = 0; shift <= 28; shift += 7) {
            const b = bytes[at++]
            if (b === undefined) break
            n += (b & 127) * 2 ** shift
            if (b < 128) return n
        }
        throw Error('Invalid unsigned integer')
    }
    function vector() {
        const length = count()
        const start = at
        at += length
        return bytes.subarray(start, at).toString('hex')
    }
    const types = []
    const functions = []
    const published = new Map()
    const segments = []
    let pages
    while (at < bytes.length) {
        const id = bytes[at++]
        const end = count() + at
        if (id === 1) {
            for (let n = count(); n; n--) {
                if (bytes[at++] !== 0x60) throw Error('Unsupported type')
                types.push([vector(), vector()])
            }
        } else if (id === 2) {
            if (count() !== abi.length) throw Error('Unsupported imports')
            for (const [, name, params, results] of abi) {
                vector()
                vector()
                if (name === 'memory') {
                    if (bytes[at++] !== 2 || count() !== 3 || count() !== 1 || count() !== 4096)
                        throw Error('Unsupported shared memory')
                    pages = 1
                    continue
                }
                if (bytes[at++] !== 0) throw Error('Unsupported import kind')
                const type = types[count()]
                if (!type || type[0] !== params || type[1] !== results)
                    throw Error('Changed signature for ' + name)
            }
        } else if (id === 3) {
            for (let n = count(); n; n--) functions.push(count())
        } else if (id === 7) {
            for (let n = count(); n; n--) {
                const name = vector()
                const kind = bytes[at++],
                    index = count()
                if (kind === 0 && index < imported) throw Error('Unexpected re-export of an import')
                if (kind === 0) published.set(name, index)
            }
        } else if (id === 5) {
            if (shared || count() !== 1 || count() !== 1) throw Error('Expected one bounded private memory')
            pages = count()
            if (count() !== 4096 || pages < 129) throw Error('Unsupported memory bounds')
        } else if (id === 8) throw Error('Unexpected start section')
        else if (id === 9) {
            // The generator reserves slot zero and installs only locally defined functions.
            if (
                count() !== 1 ||
                count() !== 0 ||
                bytes[at++] !== 0x41 ||
                bytes[at++] !== 1 ||
                bytes[at++] !== 11
            )
                throw Error('Unsupported callback table')
            for (let n = count(); n; n--)
                if (count() < imported) throw Error('Unexpected import in callback table')
        } else if (shared && id === 11) {
            for (let n = count(); n; n--) {
                if (count() !== 1) throw Error('Expected passive worker data')
                const length = count()
                segments.push({ start: at, length })
                at += length
                if (at > end) throw Error('Truncated worker data')
            }
        } else at = end
        if (at !== end) throw Error('Invalid section')
    }
    if (shared) {
        for (const [name, body, params] of [
            ['rattle_init', 17, ''],
            ['rattle_thread', 16, '7f7e7f7f']
        ]) {
            const index = published.get(Buffer.from(name).toString('hex'))
            const type = types[functions[body]]
            if (index !== imported + body || !type || type[0] !== params || type[1] !== '')
                throw Error('Unexpected shared entry ' + name)
        }
    }
    for (const { name, params, results } of exposed) {
        const index = published.get(Buffer.from(name).toString('hex'))
        const type = types[functions[index - imported]]
        if (!type || type[0] !== signature(params) || type[1] !== signature(results))
            throw Error('Changed export signature for ' + name)
    }
    const exports = WebAssembly.Module.exports(module)
    if (
        !pages ||
        !exports.some((e) => e.name === 'memory' && e.kind === 'memory') ||
        !exports.some((e) => e.name === '_start' && e.kind === 'function')
    )
        throw Error('Missing program exports')
    // Disassemble instructions so a byte in a constant cannot be mistaken for a call
    const dir = mkdtempSync(join(tmpdir(), 'rattle-inspect-'))
    try {
        const path = join(dir, 'module.wasm')
        writeFileSync(path, bytes)
        const code = execFileSync('wasm-objdump', ['-d', path], {
            encoding: 'utf8',
            maxBuffer: 128 << 20,
            timeout: 15000
        })
        if (!code.includes('Code Disassembly:')) throw Error('No disassembly')
        if (checkListing(bytes, code).some((row) => row.target === 1)) throw Error('Generator fallback trap')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
    return shared ? { imports, pages, segments } : { imports, pages }
}

// Walk the code section independently of WABT. The engine has validated
// the module. Only accept immediate formats used by the generator.
export function checkListing(bytes, listing) {
    const rows = []
    for (const line of listing.split('\n')) {
        const match = /^\s*([0-9a-f]+):\s+([0-9a-f ]+)\|\s*(\S+)?/.exec(line)
        if (!match || !match[3] || match[3].startsWith('local[')) continue
        rows.push({ start: parseInt(match[1], 16), opcode: parseInt(match[2], 16) })
    }

    let pos = 8
    let end = bytes.length
    let row = 0
    function byte() {
        assert.ok(pos < end, 'Truncated WASM instruction or section')
        return bytes[pos++]
    }
    function u32() {
        let n = 0
        for (let shift = 0; shift <= 28; shift += 7) {
            const b = byte()
            n += (b & 127) * 2 ** shift
            if (b < 128) return n
        }
        throw Error('Invalid WASM index')
    }
    function memory() {
        const flags = u32()
        assert.ok(flags < 64, 'Expected one implicit wasm32 memory')
        u32()
    }
    function immediate(op) {
        if ([0, 1, 5, 11, 15, 26, 27].includes(op) || (op >= 0x45 && op <= 0xc4)) return
        if ((op >= 2 && op <= 4) || [12, 13, 63, 64, 65].includes(op) || (op >= 32 && op <= 36)) return u32()
        if (op === 14) {
            for (let n = u32() + 1; n; n--) u32()
            return
        }
        if (op === 17) {
            u32()
            return u32()
        }
        if (op >= 40 && op <= 62) return memory()
        if (op === 66) {
            for (let i = 0; i < 10; i++) if (byte() < 128) return
            throw Error('Invalid i64 immediate')
        }
        if (op === 67 || op === 68) {
            pos += op === 67 ? 4 : 8
            return
        }
        if (op === 0xfc) {
            const sub = u32()
            assert.ok(sub <= 11, 'Unsupported bulk instruction')
            if (sub === 8 || sub === 10) u32()
            if (sub >= 8) u32()
            return
        }
        if (op === 0xfe) {
            const sub = u32()
            assert.ok(sub <= 2 || (sub >= 16 && sub <= 78), 'Unsupported atomic instruction')
            return memory()
        }
        throw Error('Unsupported WASM opcode ' + op)
    }

    while (pos < bytes.length) {
        const id = byte()
        const sectionEnd = u32() + pos
        assert.ok(sectionEnd <= bytes.length, 'Truncated WASM section')
        if (id !== 10) {
            pos = sectionEnd
            continue
        }
        end = sectionEnd
        const bodies = u32()
        for (let body = 0; body < bodies; body++) {
            end = u32() + pos
            assert.ok(end <= sectionEnd, 'Truncated WASM body')
            const bodyStart = pos
            for (let groups = u32(); groups; groups--) {
                u32()
                assert.ok([124, 125, 126, 127].includes(byte()), 'Expected numeric locals')
            }
            while (pos < end) {
                const expected = rows[row++]
                assert.equal(expected?.start, pos, 'WABT instruction offset mismatch at byte ' + pos)
                expected.body = body
                expected.bodyStart = bodyStart
                const opcode = byte()
                assert.equal(expected.opcode, opcode, 'WABT opcode mismatch at byte ' + expected.start)
                if ([0x10, 0x12, 0xd2].includes(opcode)) expected.target = u32()
                else immediate(opcode)
            }
            assert.equal(pos, end, 'Instruction crosses a function boundary')
            end = sectionEnd
        }
        assert.equal(pos, sectionEnd, 'Unexpected code section bytes')
        end = bytes.length
    }
    assert.equal(row, rows.length, 'Unexpected WABT instruction after the code section')
    return rows
}
