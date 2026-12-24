import { build, sha } from '../driver.mjs'
import { openSync, closeSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { WASI } from 'node:wasi'
import { toWasi, wasiBindings } from '../wasi.mjs'

const dir = mkdtempSync(join(tmpdir(), 'rattle-wasi-test-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const goHost = join(dir, 'preview1')
const goDir = join(import.meta.dirname, 'wasi-host')
execFileSync('go', ['build', '-mod=readonly', '-o', goHost, '.'], { cwd: goDir })
const runtime = execFileSync('go', ['list', '-m', 'github.com/tetratelabs/wazero'], {
    cwd: goDir,
    encoding: 'utf8'
}).trim()

test('Match all 46 imported Preview 1 signatures with wazero', () => {
    const bindings = JSON.parse(execFileSync(goHost, ['--signatures']))
    const names = Object.keys(bindings)
    assert.equal(names.length, 46)
    assert.deepEqual(wasiBindings(names), Object.values(bindings))
})

function compare(file, grant, code, stdout, stderr) {
    const run = spawnSync(goHost, [file, grant, join(file, '../..')], { encoding: 'utf8', timeout: 15000 })
    assert.equal(run.status, code, run.stderr)
    assert.equal(run.stdout, stdout)
    assert.equal(run.stderr, stderr)
    console.log(
        JSON.stringify({
            node: process.version,
            runtime,
            module: sha(readFileSync(file)),
            grant,
            code,
            stdout,
            stderr
        })
    )
}

test('Both Preview 1 hosts return short counts on separate streams and exit 23', () => {
    const wat = join(dir, 'short.wat')
    const file = join(dir, 'short.wasm')
    writeFileSync(
        wat,
        `(module
      (import "rattle" "abort" (func (param i32)))
      (import "rattle" "trap" (func (param i32 i32)))
      (import "rattle" "remainder" (func (param f64 f64) (result f64)))
      (import "sys" "report" (func $report (param i64 i64) (result i64)))
      (import "sys" "write" (func $write (param i64 i64 i64) (result i64)))
      (memory (export "memory") 129 4096)
      (data (i32.const 65536) "ERRout")
      (func (export "_start") (result i32)
        i64.const 65536 i64.const 3 call $report i64.const 2 i64.ne if unreachable end
        i64.const 1 i64.const 65539 i64.const 3 call $write i64.const 2 i64.ne if unreachable end
        i32.const 23))`
    )
    execFileSync('wat2wasm', [wat, '-o', file])
    const bytes = toWasi(readFileSync(file))
    writeFileSync(file, bytes)
    const out = join(dir, 'out'),
        err = join(dir, 'err')
    const stdout = openSync(out, 'w'),
        stderr = openSync(err, 'w')
    try {
        const wasi = new WASI({ version: 'preview1', returnOnExit: true, stdout, stderr })
        const imports = wasi.getImportObject()
        const write = imports.wasi_snapshot_preview1.fd_write
        imports.wasi_snapshot_preview1.fd_write = (fd, p, n, o) => {
            const memory = new DataView(instance.exports.memory.buffer)
            assert.equal(n, 1)
            assert.equal(memory.getUint32(p + 4, true), 3)
            memory.setUint32(p + 4, 2, true)
            return write(fd, p, n, o)
        }
        const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), imports)
        assert.equal(wasi.start(instance), 23)
    } finally {
        closeSync(stdout)
        closeSync(stderr)
    }
    assert.equal(readFileSync(out, 'utf8'), 'ou')
    assert.equal(readFileSync(err, 'utf8'), 'ER')
    compare(file, 'short', 23, 'ou', 'ER')
})

test('converts an inspected profile module for Node WASI preview1', () => {
    const report = build(readFileSync(new URL('./counter/main.rt', import.meta.url)), dir, 'wasi')
    assert.match(report.wasi, /^[0-9a-f]{64}$/)
    const converted = readFileSync(join(dir, 'program.wasi.wasm'))
    const module = new WebAssembly.Module(converted)
    assert.deepEqual(
        WebAssembly.Module.imports(module).map(({ module, name }) => [module, name]),
        [
            ['wasi_snapshot_preview1', 'proc_exit'],
            ['wasi_snapshot_preview1', 'fd_write']
        ]
    )
    const out = join(dir, 'stdout')
    const stdout = openSync(out, 'w')
    const wasi = new WASI({
        stdout,
        returnOnExit: true,
        version: 'preview1',
        args: [],
        env: {},
        preopens: {}
    })
    const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi.wasiImport })
    try {
        assert.equal(wasi.start(instance), 0)
    } finally {
        closeSync(stdout)
    }
    assert.deepEqual(readFileSync(out), readFileSync(new URL('./counter/expected.txt', import.meta.url)))
})

for (const name of [
    'casts/loss',
    'arithmetic/overflow',
    'arithmetic/division-by-zero',
    'arithmetic/shift-out-of-range'
]) {
    test(`Keep the first line in both Preview 1 hosts when ${name} faults`, () => {
        build(readFileSync(new URL(`./${name}.rt`, import.meta.url)), dir, 'wasi')
        const file = join(dir, 'program.wasi.wasm')
        const out = join(dir, 'before')
        const stdout = openSync(out, 'w')
        try {
            const wasi = new WASI({ stdout, returnOnExit: true, version: 'preview1', args: [], env: {} })
            const instance = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file)), {
                wasi_snapshot_preview1: wasi.wasiImport
            })
            assert.equal(wasi.start(instance), 1)
        } finally {
            closeSync(stdout)
        }
        assert.equal(readFileSync(out, 'utf8'), 'before\n')
        compare(file, 'deny', 1, 'before\n', '')
    })
}

test('rejects a module with a live unsupported remainder call', () => {
    const wat = join(dir, 'live-remainder.wat')
    const wasm = join(dir, 'live-remainder.wasm')
    writeFileSync(
        wat,
        `(module
      (import "rattle" "abort" (func $abort (param i32)))
      (import "rattle" "trap" (func $trap (param i32 i32)))
      (import "rattle" "remainder" (func $rem (param f64 f64) (result f64)))
      (import "sys" "write" (func $write (param i64 i64 i64) (result i64)))
      (import "sys" "report" (func $report (param i64 i64) (result i64)))
      (memory (export "memory") 129 4096)
      (func (export "_start") (result i32) f64.const 3 f64.const 2 call $rem drop i32.const 0))`
    )
    execFileSync('wat2wasm', [wat, '-o', wasm])
    assert.throws(() => toWasi(readFileSync(wasm)), /Unsupported live imports/)
})

test('Return short writes and errors to the guest and preserve stderr', () => {
    const wat = join(dir, 'write.wat')
    writeFileSync(
        wat,
        `(module
      (import "rattle" "abort" (func (param i32)))
      (import "rattle" "trap" (func (param i32 i32)))
      (import "rattle" "remainder" (func (param f64 f64) (result f64)))
      (import "sys" "report" (func $report (param i64 i64) (result i64)))
      (import "sys" "write" (func $write (param i64 i64 i64) (result i64)))
      (memory (export "memory") 129 4096)
      (func (export "_start") (result i32)
        i64.const 65536 i64.const 5 call $report i64.const 2 i64.ne if unreachable end
        i64.const 1 i64.const 65536 i64.const 3 call $write i64.const -1 i64.ne if unreachable end
        i32.const 23))`
    )
    execFileSync('wat2wasm', [wat, '-o', wat + '.wasm'])
    const module = new WebAssembly.Module(toWasi(readFileSync(wat + '.wasm')))
    const calls = []
    const instance = new WebAssembly.Instance(module, {
        wasi_snapshot_preview1: {
            proc_exit(code) {
                throw Error('exit ' + code)
            },
            fd_write(fd, ptr, count, out) {
                const view = new DataView(instance.exports.memory.buffer)
                calls.push([fd, view.getUint32(ptr, true), view.getUint32(ptr + 4, true), count])
                if (fd === 1) return 8
                view.setUint32(out, 2, true)
                return 0
            }
        }
    })
    assert.throws(() => instance.exports._start(), /exit 23/)
    assert.deepEqual(calls, [
        [2, 65536, 5, 1],
        [1, 65536, 3, 1]
    ])
})

test('Use only declared WASI imports and read a file only with a preopen', () => {
    const project = mkdtempSync(join(tmpdir(), 'wasi-project-'))
    try {
        const bundle = mkdtempSync(join(project, 'out-'))
        const source = readFileSync(new URL('./wasi/main.rt', import.meta.url))
        const names = JSON.parse(readFileSync(new URL('./wasi/wasi.json', import.meta.url)))
        const manifest = join(project, 'wasi.json')
        assert.throws(() => build(source, bundle, 'wasi'), /Unsupported source/)
        writeFileSync(manifest, JSON.stringify(['unknown']))
        assert.throws(() => build(source, bundle, 'wasi'), /Unknown WASI/)
        writeFileSync(manifest, JSON.stringify(names.slice(1)))
        assert.throws(() => build(source, bundle, 'wasi'), /Unsupported imports/)
        writeFileSync(manifest, JSON.stringify(names))
        const report = build(source, bundle, 'wasi')
        assert.deepEqual(report.wasiImports.sort(), [...names, 'fd_write', 'proc_exit'].sort())
        const module = new WebAssembly.Module(readFileSync(join(bundle, 'program.wasi.wasm')))
        assert.ok(
            WebAssembly.Module.imports(module).every((entry) => entry.module === 'wasi_snapshot_preview1')
        )
        writeFileSync(join(project, 'note.txt'), 'hello')
        for (const allow of [false, true]) {
            const out = join(project, 'stdout')
            const stdout = openSync(out, 'w')
            const wasi = new WASI({
                version: 'preview1',
                returnOnExit: true,
                stdout,
                args: ['program', 'demo'],
                env: allow ? { DEMO: 'yes' } : {},
                preopens: allow ? { '/input': project } : {}
            })
            try {
                assert.equal(wasi.start(new WebAssembly.Instance(module, wasi.getImportObject())), 0)
            } finally {
                closeSync(stdout)
            }
            compare(
                join(bundle, 'program.wasi.wasm'),
                allow ? 'allow' : 'deny',
                0,
                readFileSync(out, 'utf8'),
                ''
            )
            assert.equal(
                readFileSync(out, 'utf8'),
                allow
                    ? 'args 2\nenvironment 1\npreopen true\nread 5 bytes\n'
                    : 'args 2\nenvironment 0\npreopen false\n'
            )
        }
    } finally {
        rmSync(project, { recursive: true, force: true })
    }
})
