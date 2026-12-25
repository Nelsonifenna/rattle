import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync as read, writeFileSync as write } from 'node:fs'
import { join } from 'node:path'

// Use the engine to propose source schedules. AnTT independently runs
// the unmodified guest and the linked source for the claimed traces.
export function growthPaths(dir, bytes, expected, {
    pointer = 8454208n, lengths = [39, 40, 39], before = []
} = {}) {
    // Let the test host refuse an allocation even below the engine limit.
    const text = execFileSync('wasm2wat', ['-'], {
        input: bytes,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024
    })
    assert.equal(text.match(/\bmemory\.grow\b/g)?.length, 1)
    const grow = text.indexOf('memory.grow')
    assert.match(text.slice(text.lastIndexOf('  (func ', grow), grow), /^  \(func \$rt\.map_pages /)
    // A successful map can reuse pages released by unmap_pages.
    // The guest makes no growth request for those pages.
    const wat = join(dir, 'growth.wat')
    const wasm = join(dir, 'growth.wasm')
    write(
        wat,
        text
            .replace(
                /^(  \(func )/m,
                '  (import "test" "map" (func $map (param i64)))\n' +
                    '  (import "test" "grow" (func $grow (param i32 i64) (result i32)))\n$1'
            )
            .replace(/(  \(func \$rt\.map_pages .*\n    \(local .*\)\n)/, '$1    local.get 0 call $map\n')
            .replace('memory.grow', 'local.get 0 call $grow')
    )
    execFileSync('wat2wasm', [wat, '-o', wasm])
    const module = new WebAssembly.Module(read(wasm))
    const pending = [[]]
    const paths = []
    let printed = 0,
        refused = 0
    const fork = Symbol('grow')
    const abort = Symbol('abort')
    while (pending.length) {
        const answers = pending.pop()
        const writes = []
        const refusals = []
        const mappings = []
        let requested, returned = false
        let i = 0
        const { exports } = new WebAssembly.Instance(module, {
            rattle: {
                abort(kind) {
                    assert.equal(kind, 2)
                    throw abort
                },
                trap: assert.fail,
                remainder: assert.fail
            },
            test: {
                map(size) {
                    requested = size
                    mappings.push(true)
                },
                grow(pages, size) {
                    assert.equal(size, requested)
                    if (i === answers.length) {
                        assert.ok(i < 18)
                        pending.push([...answers, false], [...answers, true])
                        throw fork
                    }
                    if (answers[i++]) return exports.memory.grow(pages)
                    assert.ok(size > 0n && size <= 0xffffffffn)
                    mappings[mappings.length - 1] = false
                    refusals.push(Number(size))
                    return -1
                }
            },
            sys: {
                write(fd, ptr, n) {
                    assert.equal(fd, 1n)
                    if (pointer !== null) assert.equal(ptr, pointer)
                    writes.push(Buffer.from(new Uint8Array(exports.memory.buffer, Number(ptr), Number(n))))
                    return n
                },
                report: assert.fail
            }
        })
        try {
            assert.equal(exports._start(), 0)
            assert.deepEqual(
                writes.map((bytes) => bytes.length),
                lengths
            )
            assert.deepEqual(Buffer.concat(writes), expected)
            returned = true
            printed++
        } catch (error) {
            if (error === fork) continue
            if (error !== abort) throw error
            assert.deepEqual(writes, before)
            refused++
        }
        assert.equal(i, answers.length)
        paths.push({ answers, mappings, refusals, returned })
    }
    assert.deepEqual({ printed, refused }, { printed: 68, refused: 9 })
    return paths
}
