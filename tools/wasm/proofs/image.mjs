import assert from 'node:assert/strict'
import { list } from './deposit.mjs'

// The shell reports 1 for both a user abort and a return of 1
export function ending(code, reason) {
    assert.ok(Number.isInteger(code) && code >= 0 && code <= 255, 'Expected one exit byte')
    assert.ok(reason === 'return' || reason === 'user-abort', 'The worker stopped with ' + reason)
    const variant = reason === 'return' ? 'normal' : 'panicked'
    return {
        term: variant === 'normal' ? '(normal ' + code + ')' : variant,
        use: 'from RattleWasmOutput.PrintedEntry use ' + variant
    }
}

// Preserve the length prefixes. AnTT reads the sections and checks the
// physical extent of every body before resolving any call by index.
export function split(bytes) {
    const module = new WebAssembly.Module(bytes)
    let pos = 8
    function count() {
        let n = 0
        for (let shift = 0; shift <= 28; shift += 7) {
            assert.ok(pos < bytes.length)
            const b = bytes[pos++]
            n += (b & 127) * 2 ** shift
            if (b < 128) return n
        }
        throw Error('Invalid section length')
    }
    function vector() {
        const n = count()
        const at = pos
        pos += n
        assert.ok(pos <= bytes.length)
        return bytes.subarray(at, pos)
    }
    const types = []
    const signatures = []
    const bodies = []
    let header
    let segments = Buffer.alloc(0)
    while (pos < bytes.length) {
        if (header && bytes[pos] !== 11) break
        const start = pos
        const id = bytes[pos++]
        const end = count() + pos
        assert.ok(end <= bytes.length)
        if (id === 1) {
            for (let n = count(); n; n--) {
                assert.equal(bytes[pos++], 0x60)
                types.push({ params: vector(), results: vector() })
            }
            assert.equal(pos, end)
        }
        if (id === 3) {
            for (let n = count(); n; n--) signatures.push(types[count()])
            assert.equal(pos, end)
        }
        if (id === 10) {
            const n = count()
            header = bytes.subarray(0, pos)
            for (let i = 0; i < n; i++) {
                const at = pos
                pos = count() + pos
                assert.ok(pos <= end)
                bodies.push(bytes.subarray(at, pos))
            }
            assert.equal(pos, end)
        }
        if (id === 11) {
            segments = bytes.subarray(start, end)
            pos = end
            break
        }
        pos = end
    }
    const tail = []
    for (; pos < bytes.length; pos += 2048) tail.push(bytes.subarray(pos, pos + 2048))
    assert.deepEqual(Buffer.concat([header, ...bodies, segments, ...tail]), bytes)
    assert.equal(signatures.length, bodies.length)
    const definitions = bodies.map((body, i) => ({ body, ...signatures[i] }))
    const chunks = (parts) => (parts.length ? '[ ' + parts.map(list).join(',\n        ') + ' ]' : '[]')
    const image = `(record { header = ${list(header)}; bodies = ${chunks(bodies)};
        data-section = ${segments.length ? list(segments) : '[]'}; names = ${chunks(tail)} })`
    const sections = WebAssembly.Module.customSections(module, 'name')
    const parts = { header, bodies, segments, tail }
    if (!sections.length) return { image, names: [], definitions, parts }
    assert.equal(sections.length, 1)
    bytes = Buffer.from(sections[0])
    pos = 0
    assert.equal(bytes[pos++], 1)
    assert.equal(count() + pos, bytes.length)
    const names = []
    for (let n = count(); n; n--) {
        assert.equal(count(), names.length)
        names.push(vector())
    }
    assert.equal(pos, bytes.length)
    assert.equal(names.length, bodies.length + WebAssembly.Module.imports(module).length)
    return { image, names, definitions, parts }
}
