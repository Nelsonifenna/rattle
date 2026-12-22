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
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})
