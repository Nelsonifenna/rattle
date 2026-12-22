import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execute } from '../host.mjs'
import { build, run } from '../driver.mjs'

test('Call a Rattle callback through a declared host function', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ffi-'))
    const dir = join(root, '.rattle-wasm')
    try {
        mkdirSync(dir)
        const input = (name) => readFileSync(new URL('./ffi/' + name, import.meta.url))
        const source = input('main.rt')
        for (const name of ['ffi.json', 'ffi.mjs']) writeFileSync(join(root, name), input(name))
        assert.throws(() => build(source, dir), /Unsupported/)
        build(source, dir, 'ffi')
        const result = await run(source, dir, 'ffi')
        assert.equal(result.reason, 'return')
        assert.equal(result.stdout.toString(), '42 7\n')
        const looping = Buffer.from(source.toString().trimEnd().slice(0, -1) + 'loop {} }')
        build(looping, dir, 'ffi')
        const timed = await execute(
            readFileSync(join(dir, 'program.wasm')),
            { timeoutMs: 1000, outputBytes: 8 },
            false,
            input('ffi.mjs').toString('base64')
        )
        assert.equal(timed.reason, 'timeout')
        assert.equal(timed.stdout.toString(), '42 7\n')
        build(source, dir, 'ffi')
        const declarations = JSON.parse(input('ffi.json'))
        writeFileSync(join(root, 'ffi.json'), JSON.stringify(declarations.slice(1)))
        await assert.rejects(run(source, dir, 'ffi'), /Unsupported imports/)
        writeFileSync(join(root, 'ffi.json'), input('ffi.json'))
        writeFileSync(join(root, 'ffi.mjs'), 'throw Error()')
        await assert.rejects(run(source, dir, 'ffi'), /Bundle mismatch/)
        writeFileSync(join(root, 'ffi.json'), input('ffi.json').toString().replace('i64', 'i32'))
        await assert.rejects(run(source, dir, 'ffi'), /signature/)
        writeFileSync(join(root, 'ffi.json'), input('ffi.json'))
        for (const body of [
            input('ffi.mjs').toString().replace("'app::swap':", "'app::extra': () => 0n, 'app::swap':"),
            "export default () => ({'app::swap': () => 0n})",
            "export default () => Object.assign(Object.create({'app::apply': () => 1n}), {'app::swap': () => 0n})",
            "export default () => ({'app::swap': 1, 'app::apply': () => 42n})",
            "export default () => ({get 'app::swap'(){throw Error()}, 'app::apply': () => 42n})"
        ]) {
            writeFileSync(join(root, 'ffi.mjs'), body)
            build(source, dir, 'ffi')
            const attempted = await run(source, dir, 'ffi')
            assert.equal(attempted.reason, 'ffi-binding-error')
            assert.equal(attempted.stdout.length, 0)
        }
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})

test('Read a guest value and reject invalid pointers and callback table indices', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'ffi-pointer-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const dir = join(root, '.rattle-wasm')
    mkdirSync(dir)
    const input = (name) => readFileSync(new URL('./ffi-pointer/' + name, import.meta.url))
    for (const name of ['ffi.json', 'ffi.mjs']) writeFileSync(join(root, name), input(name))
    const source = input('main.rt')
    build(source, dir, 'ffi')
    const result = await run(source, dir, 'ffi')
    assert.equal(result.reason, 'return')
    assert.equal(result.stdout.toString(), '42\n')
    const { default: probe } = await import('./ffi-pointer/ffi.mjs')
    const { default: callback } = await import('./ffi/ffi.mjs')
    const memory = new WebAssembly.Memory({ initial: 1 })
    const callbacks = new WebAssembly.Table({ initial: 1, element: 'anyfunc' })
    const read = probe({ memory })['app::probe']
    const apply = callback({ memory, callbacks })['app::apply']
    for (const ptr of [-1n, 65529n, 1n << 62n]) {
        assert.throws(() => read(ptr), /pointer/)
        assert.throws(() => apply(ptr, 1n), /pointer/)
    }
    assert.throws(() => apply(0n, 1n), /callback/)
    new DataView(memory.buffer).setBigUint64(0, 1n, true)
    assert.throws(() => apply(0n, 1n), /callback/)
})
