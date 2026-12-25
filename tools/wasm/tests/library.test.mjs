import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, sha } from '../driver.mjs'

test('Call a library without a JS binding file and reject ABI drift', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'credit test '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bundle = join(dir, '.rattle-wasm')
    mkdirSync(bundle)
    const input = (name) => readFileSync(new URL('../examples/credit/' + name, import.meta.url))
    const source = input('main.rt')
    const manifest = input('ffi.json')
    const declarations = join(dir, 'ffi.json')
    writeFileSync(declarations, manifest)
    const report = build(source, bundle, 'library')
    assert.equal(report.declarations, sha(manifest))
    assert.deepEqual(report.commands.generator.slice(0, 4), ['--export', 'credit', '--crate-name', 'app'])
    assert.ok(!report.commands.generator.includes('--show'))
    const bytes = readFileSync(join(bundle, 'program.wasm'))
    assert.equal(report.module, sha(bytes))
    const calls = []
    const fail = () => assert.fail('unexpected host call')
    const { instance } = await WebAssembly.instantiate(bytes, {
        rattle: { abort: fail, trap: fail, remainder: fail },
        ffi: {
            'app::limit': (account) => {
                calls.push(account)
                return 100n
            }
        }
    })
    const { credit } = instance.exports
    assert.equal(credit(3n, 55n, 45n), 100n)
    assert.equal(credit(4n, 105n, 1n), 105n)
    assert.equal(credit(5n, 1n, (1n << 64n) - 1n), 1n)
    assert.deepEqual(calls, [3n, 4n, 5n])
    for (const [edit, reason] of [
        [(m) => (m.exports[0].params[0] = 'i32'), /export signature/],
        [(m) => (m.imports[0].params[0] = 'i32'), /signature/],
        [(m) => (m.exports[0].name = 'absent'), /non-generic function/],
        [(m) => m.exports.push(m.exports[0]), /Invalid library/],
        [(m) => (m.exports[0].name = '_start'), /Invalid library/]
    ]) {
        const changed = JSON.parse(manifest)
        edit(changed)
        writeFileSync(declarations, JSON.stringify(changed))
        assert.throws(() => build(source, bundle, 'library'), reason)
    }
})
