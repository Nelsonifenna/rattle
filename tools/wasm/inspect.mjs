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
    if (imports[1]?.name !== 'trap' || imports[1]?.module !== 'rattle')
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
                if (kind === 0) published.set(name, index)
            }
        } else if (id === 5) {
            if (shared || count() !== 1 || count() !== 1) throw Error('Expected one bounded private memory')
            pages = count()
            if (count() !== 4096 || pages < 129) throw Error('Unsupported memory bounds')
        } else if (id === 8) throw Error('Unexpected start section')
        else at = end
        if (at !== end) throw Error('Invalid section')
    }
    const imported = imports.filter((i) => i.kind === 'function').length
    for (const { name, params, results } of exposed) {
        const index = published.get(Buffer.from(name).toString('hex'))
        const type = types[functions[index - imported]]
        if (!type || type[0] !== signature(params) || type[1] !== signature(results))
            throw Error('Changed export signature for ' + name)
    }
    const exports = WebAssembly.Module.exports(module)
    if (
        !pages ||
        (shared &&
            ['rattle_init', 'rattle_thread'].some(
                (name) => !exports.some((e) => e.name === name && e.kind === 'function')
            )) ||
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
        if (/\|\s+(?:return_call|call|ref\.func)\s+1\b/.test(code)) throw Error('Generator fallback trap')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
    return { imports, pages }
}
