import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync as read, rmSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { cases, names } from './exports/cases.mjs'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const { compile, sha } = await import(pathToFileURL(join(home, 'driver.mjs')))
const source = read(new URL('./exports/lib.rt', import.meta.url), 'utf8')
const signature = (name, width, count) => ({ name, params: Array(count).fill(width), results: [width] })
const declarations = [
    signature('maximum', 'i32', 0),
    signature('add', 'i32', 2),
    signature('gcd', 'i32', 2),
    signature('lesser', 'i32', 2),
    signature('fib', 'i32', 1),
    signature('offset', 'i64', 1),
    signature('mul64', 'i64', 2)
]

function answers(dir) {
    // Let the parameter type select the sign. A u32 to i32 cast can fault in Rattle.
    const calls = cases.map(([name, ...args]) => `    println!("{}", ${name}(${args.join(', ')}));`)
    const main = `${source}\nfn main() {\n${calls.join('\n')}\n}\n`
    const app = compile(Buffer.from(main), 'app', dir)
    const { stdout, outcome } = app.interpret()
    assert.equal(outcome, 'returned 0')
    assert.deepEqual(app.native(), stdout)
    // Pin the decimal answers, one per line. A shared change in all three engines must fail too.
    assert.equal(sha(stdout), 'e56c36fbeec40e43092087d483a768ea080e7cdfa957d1419190ba3975a52018')
    const lines = stdout.toString().trimEnd().split('\n')
    assert.equal(lines.length, cases.length)
    return lines
}

test('Match all 549 calls to seven WASM exports with Linux and the MIR interpreter', async (t) => {
    assert.equal(cases.length, 549)
    assert.deepEqual(
        declarations.map(({ name }) => name),
        names
    )
    const dir = mkdtempSync(join(tmpdir(), 'export checks '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const reference = join(dir, 'reference')
    mkdirSync(reference)
    write(join(dir, 'main.rt'), source + '\nfn main() {}\n')
    write(join(dir, 'ffi.json'), JSON.stringify({ imports: [], exports: declarations }))
    const report = JSON.parse(
        execFileSync(join(home, 'bin/rattle-wasm'), ['build', '--library'], { cwd: dir })
    )
    const bytes = read(join(dir, '.rattle-wasm/program.wasm'))
    assert.equal(report.module, sha(bytes))
    assert.equal(report.traps, 0)
    assert.equal(report.proof, 'unchecked')
    assert.deepEqual(report.exports, declarations)
    const fail = () => assert.fail('Unexpected host call')
    const { instance } = await WebAssembly.instantiate(bytes, {
        rattle: { abort: fail, trap: fail, remainder: fail }
    })
    const api = instance.exports
    assert.deepEqual(Object.keys(api).sort(), [...names, 'memory', '_start', 'rattle_map'].sort())
    const expected = answers(reference)
    for (const [i, [name, ...args]] of cases.entries()) {
        const raw = api[name](...args)
        const result =
            name === 'mul64'
                ? BigInt.asUintN(64, raw)
                : ['add', 'gcd', 'fib', 'maximum'].includes(name)
                  ? raw >>> 0
                  : raw
        assert.equal(String(result), expected[i], `${name}(${args.join(', ')})`)
    }
})
