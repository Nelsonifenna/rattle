import { nested, exhausted } from './workers.mjs'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { build, compile, sha } from '../driver.mjs'
import { execute } from '../host.mjs'
import { inspect } from '../inspect.mjs'

import { chromium, firefox } from 'playwright-core'
const dir = mkdtempSync(join(tmpdir(), 'rattle-browser-'))
const files = new Map([
    ['/', 'text/html'],
    ['/program.wasm', 'application/wasm'],
    ['/host.mjs', 'text/javascript'],
    ['/build.json', 'application/json']
])
let isolated = false
const diagnostic = Buffer.from(
    '#![dialect(Rust)]\n' +
        readFileSync(new URL('../vendor/diagnostic/threads/main.rs', import.meta.url), 'utf8').replace(
            'depth(6000)',
            'depth(600)'
        )
)
const checked = compile(diagnostic, 'shared600', dir)
assert.equal(checked.traps, 0)
assert.deepEqual(
    inspect(checked.bytes, true).imports.map(({ module, name }) => [module, name]),
    [
        ['rattle', 'abort'],
        ['rattle', 'trap'],
        ['rattle', 'remainder'],
        ['sys', 'write'],
        ['sys', 'report'],
        ['rattle', 'spawn'],
        ['env', 'memory']
    ]
)
const expectedShared = checked.interpret()
assert.match(expectedShared.outcome, /^returned 0$/)
const sharedDigest = sha(checked.bytes)
const sharedResult = await execute(checked.bytes, { timeoutMs: 10000, outputBytes: 1048576 }, true)
assert.equal(sharedResult.reason, 'return')
assert.equal(sharedResult.code, 0)
assert.deepEqual(sharedResult.stdout, expectedShared.stdout)
console.log('Node', process.version, 'shared600', sharedDigest, 'pass')
const workers = [['threads-bytes', checked.bytes, sha(expectedShared.stdout)]]
for (const [source, reason, code] of [
    [nested('42u32'), 'return', 0],
    [nested('panic!("child")'), 'user-abort', 1],
    [exhausted, 'worker-limit', 1]
]) {
    const report = build(source, dir, 'threads')
    const bytes = readFileSync(join(dir, 'program.wasm'))
    const actual = await execute(bytes, report.limits, true)
    assert.equal(actual.reason, reason)
    assert.equal(actual.code, code)
    if (reason === 'return') assert.equal(actual.stdout.toString(), '42\n')
    workers.push(['threads-bytes', bytes, sha(actual.stdout), reason + ' ' + code])
    console.log('Node', process.version, report.module, reason, code)
}
const server = createServer((req, res) => {
    const path = req.url.split('?')[0]
    if (!files.has(path)) return res.writeHead(404).end()
    res.writeHead(200, {
        'Content-Type': files.get(path),
        'Cache-Control': 'no-store',
        ...(isolated && {
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Embedder-Policy': 'require-corp'
        })
    })
    res.end(readFileSync(join(dir, path === '/' ? 'index.html' : path)))
})
try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    for (const [engine, executablePath] of [
        [chromium, process.env.CHROMIUM],
        [firefox, process.env.FIREFOX]
    ]) {
        const browser = await engine.launch({ executablePath })
        try {
            const page = await browser.newPage()
            page.on('pageerror', console.error)
            const cases = [
                [
                    'node',
                    readFileSync(new URL('./counter/main.rt', import.meta.url)),
                    sha(readFileSync(new URL('./counter/expected.txt', import.meta.url)))
                ],
                ...workers
            ]
            cases.push([
                'node',
                readFileSync(new URL('./casts/loss.rt', import.meta.url)),
                sha('before\n'),
                'lossy-cast 1'
            ])
            for (const name of ['overflow', 'division-by-zero', 'shift-out-of-range']) {
                cases.push([
                    'node',
                    readFileSync(new URL(`./arithmetic/${name}.rt`, import.meta.url)),
                    sha('before\n'),
                    `${name} 1`
                ])
            }
            cases.push([
                'node',
                Buffer.from('fn main() { for _ in 0..10000 { println!("hello"); } }'),
                sha('hello\n'.repeat(10000))
            ])
            cases.push([
                'node',
                Buffer.from('fn main() { println!("hello"); loop {} }'),
                sha('hello\n'),
                'timeout 1'
            ])
            for (const [profile, source, expected, status = 'return 0'] of cases) {
                isolated = profile === 'threads-bytes'
                if (profile === 'threads-bytes') {
                    const report = { module: sha(source), profile: 'threads' }
                    writeFileSync(join(dir, 'program.wasm'), source)
                    writeFileSync(join(dir, 'build.json'), JSON.stringify(report))
                } else build(source, dir, profile)
                await page.goto('http://127.0.0.1:' + server.address().port)
                await page.waitForFunction(
                    () => document.querySelector('#status').textContent !== 'Loading',
                    null,
                    { timeout: 15000 }
                )
                assert.equal(await page.textContent('#status'), status)
                assert.equal(sha(await page.textContent('#output')), expected)
                console.log(engine.name(), browser.version(), profile, sha(source), status, 'pass')
            }
        } finally {
            await browser.close()
        }
    }
} finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
}
