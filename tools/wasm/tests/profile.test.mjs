import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { build, run, sha } from '../driver.mjs'
import { execute } from '../host.mjs'
import { checkListing, inspect } from '../inspect.mjs'

const dir = mkdtempSync(join(tmpdir(), 'wasm test '))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const source = readFileSync(new URL('./counter/main.rt', import.meta.url))
function moduleWith(body, signature = 'i32', name = 'report', reverse = false, extra = '') {
    const file = join(dir, 'test.wat')
    const imports = [
        '(import "sys" "write" (func (param i64 i64 i64) (result i64)))',
        `(import "sys" "${name}" (func (param i64 i64) (result i64)))`
    ]
    if (reverse) imports.reverse()
    writeFileSync(
        file,
        `(module
      (import "rattle" "abort" (func (param ${signature})))
      (import "rattle" "trap" (func (param i32 i32)))
      (import "rattle" "remainder" (func (param f64 f64) (result f64)))
      ${imports.join('\n')}
      (memory (export "memory") 129 4096)
      ${extra}
      (func (export "_start") (result i32) ${body} i32.const 0))`
    )
    execFileSync('wat2wasm', [file, '-o', file + '.wasm'])
    return readFileSync(file + '.wasm')
}
test('Reject unsupported imports, signatures and unreachable fallback calls', () => {
    inspect(moduleWith('', 'i32', 'report', true))
    assert.throws(() => inspect(moduleWith('', 'i64')), /signature/)
    assert.throws(() => inspect(moduleWith('', 'i32', 'socket')), /imports/)
    assert.throws(() => inspect(moduleWith('unreachable i32.const 0 i32.const 0 call 1')), /fallback/)
})
test('Keep imported functions out of exports and callback slots', () => {
    const table = (index) =>
        moduleWith('', 'i32', 'report', false, '(table 2 funcref) (elem (i32.const 1) func ' + index + ')')
    inspect(table(5))
    assert.throws(() => inspect(table(1)), /import in callback table/)
    assert.throws(
        () => inspect(moduleWith('', 'i32', 'report', false, '(export "callback" (func 1))')),
        /re-export/
    )
})
test('Read the fallback index from the module even when the listing names a different target', () => {
    inspect(moduleWith('i32.const 16 nop drop'))
    const bytes = moduleWith('i32.const 0 i32.const 0 call 1')
    const listing = execFileSync('wasm-objdump', ['-d', join(dir, 'test.wat.wasm')], { encoding: 'utf8' })
    assert.match(listing, /call 1/)
    const rows = checkListing(bytes, listing.replace('call 1', 'call 0'))
    assert.equal(rows.find((row) => row.opcode === 16).target, 1)
})
for (const [reason, body] of Object.entries({
    trap: 'unreachable',
    'user-abort': 'i32.const 0 call 0',
    overflow: 'i32.const 1 call 0',
    'lossy-cast': 'i32.const 5 call 0',
    'division-by-zero': 'i32.const 7 call 0',
    'shift-out-of-range': 'i32.const 8 call 0',
    timeout: 'loop br 0 end',
    'host-error': 'i64.const 1 i64.const 4294967296 i64.const 1 call 3 drop',
    'output-limit': 'i64.const 1 i64.const 0 i64.const 42 call 3 drop'
}))
    test(reason, async () => {
        const bytes = moduleWith(body)
        inspect(bytes)
        const result = await execute(bytes, { timeoutMs: 1000, outputBytes: 8 })
        assert.equal(result.reason, reason)
    })
test('Report arithmetic overflow and reject an unknown fault code', async () => {
    const overflow = await execute(moduleWith('i32.const 6 call 0'), { timeoutMs: 1000, outputBytes: 8 })
    assert.equal(overflow.reason, 'overflow')
    assert.equal(overflow.code, 1)
    const result = await execute(moduleWith('i32.const 9 call 0'), { timeoutMs: 1000, outputBytes: 8 })
    assert.equal(result.reason, 'host-error')
})
test('Check source, module, host and report before execution', async () => {
    assert.throws(() => build(Buffer.from('fn main() { let n: u8 = false; }'), dir), /error/)
    assert.throws(() => build(Buffer.from('mod dependency;'), dir), /Unsupported/)
    const report = build(source, dir)
    const libs = ['core', 'os', 'access', 'global', 'alloc', 'heap', 'std']
    const { compiler, generator } = report.commands
    assert.deepEqual(compiler, [
        'mir', '--library-crates', 'core,os,access,heap,global,alloc,std', '--crate-name', 'app',
        ...libs.flatMap((name) => [
            '--interface', 'stage/' + name + '.interface',
            '--codegen-interface', 'stage/' + name + '.codegen-interface'
        ]),
        '--output', 'app.rtm', 'main.rt'
    ])
    assert.deepEqual(generator, [
        '--crate-name', 'app', '--stack-size', '8388608', '--output', 'program.wasm',
        ...libs.map((name) => 'stage/' + name + '.rtm'), 'app.rtm'
    ])
    const path = join(dir, 'build.json')
    const original = readFileSync(path)
    for (const commands of [
        { compiler: compiler.slice(1), generator },
        { compiler, generator: generator.toReversed() }
    ]) {
        writeFileSync(path, JSON.stringify({ ...report, commands }))
        await assert.rejects(run(source, dir), /Bundle mismatch/)
    }
    writeFileSync(path, original)
    await assert.rejects(run(Buffer.from('different'), dir))
    for (const name of ['program.wasm', 'program.rtm', 'host.mjs', 'build.json']) {
        const path = join(dir, name)
        const original = readFileSync(path)
        writeFileSync(path, 'edited')
        await assert.rejects(run(source, dir))
        writeFileSync(path, original)
    }
    assert.equal((await run(source, dir)).reason, 'return')
})

test('Check the full u64 swizzle index before using a lane address', async () => {
    const stage = process.env.RATTLE_WASM_STAGE
    const libs = ['core', 'os', 'access', 'global', 'alloc', 'heap']
    // Compile an isolated std fixture because only library crates may declare intrinsics
    execFileSync(
        join(stage, 'compiler'),
        [
            'mir',
            '--crate-name',
            'std',
            '--library-crates',
            [...libs, 'std'].join(','),
            ...libs.flatMap((n) => [
                '--interface',
                join(stage, n + '.interface'),
                '--codegen-interface',
                join(stage, n + '.codegen-interface')
            ]),
            '--output',
            'std.rtm',
            join(import.meta.dirname, 'swizzle.rt')
        ],
        { cwd: dir }
    )
    execFileSync(
        join(stage, 'generator'),
        [
            '--crate-name',
            'std',
            '--stack-size',
            '8388608',
            '--output',
            'swizzle.wasm',
            ...libs.map((n) => join(stage, n + '.rtm')),
            'std.rtm'
        ],
        { cwd: dir, stdio: 'pipe' }
    )
    const bytes = readFileSync(join(dir, 'swizzle.wasm'))
    inspect(bytes)
    const result = await execute(bytes, { timeoutMs: 1000, outputBytes: 8 })
    assert.equal(result.reason, 'return')
    assert.equal(result.code, 25)
})

test('Record stdout and its digest when the guest misses the deadline', async () => {
    const input = Buffer.from('fn main() { println!("hello"); loop {} }')
    build(input, dir)
    const result = await run(input, dir)
    assert.equal(result.reason, 'timeout')
    assert.equal(result.stdout.toString(), 'hello\n')
    assert.deepEqual(readFileSync(join(dir, 'stdout')), result.stdout)
    const report = JSON.parse(readFileSync(join(dir, 'run.json')))
    assert.equal(report.reason, 'timeout')
    assert.equal(report.stdout, sha(result.stdout))
})
