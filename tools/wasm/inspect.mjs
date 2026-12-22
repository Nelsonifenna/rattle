import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const abi = [
    ['rattle', 'abort', '7f', ''],
    ['rattle', 'trap', '7f7f', ''],
    ['rattle', 'remainder', '7c7c', '7c'],
    ['sys', 'write', '7e7e7e', '7e'],
    ['sys', 'report', '7e7e', '7e']
]

export function inspect(bytes) {
    if (bytes.length > 8 * 1024 * 1024) throw Error('Module too large')
    const module = new WebAssembly.Module(bytes)
    const imports = WebAssembly.Module.imports(module)
    if (
        imports.length !== abi.length ||
        imports.some(
            ({ module, name, kind }, i) => kind !== 'function' || module !== abi[i][0] || name !== abi[i][1]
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
                if (bytes[at++] !== 0) throw Error('Unsupported import kind')
                const type = types[count()]
                if (!type || type[0] !== params || type[1] !== results)
                    throw Error('Changed signature for ' + name)
            }
        } else if (id === 5) {
            if (count() !== 1 || count() !== 1) throw Error('Expected one bounded private memory')
            pages = count()
            if (count() !== 4096 || pages < 129) throw Error('Unsupported memory bounds')
        } else if (id === 8) throw Error('Unexpected start section')
        else at = end
        if (at !== end) throw Error('Invalid section')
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
        if (/\|\s+(?:return_call|call|ref\.func)\s+1\b/.test(code)) throw Error('Generator fallback trap')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
    return { imports, pages }
}
