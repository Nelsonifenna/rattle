import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { build, sha } from '../driver.mjs'

import { chromium, firefox } from 'playwright-core'
const dir = mkdtempSync(join(tmpdir(), 'rattle-browser-'))
const files = new Map([
    ['/', 'text/html'],
    ['/program.wasm', 'application/wasm'],
    ['/host.mjs', 'text/javascript'],
    ['/build.json', 'application/json']
])
let isolated = false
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
                [
                    'threads',
                    // Chromium exhausts its engine stack at the full Node fixture depth
                    Buffer.from(
                        '#![dialect(Rust)]\n' +
                            readFileSync(
                                new URL('../vendor/diagnostic/threads/main.rs', import.meta.url),
                                'utf8'
                            ).replace('depth(6000)', 'depth(600)')
                    ),
                    'd78c9992f787ba7b0d3763d6c586ed9996b383b69c09313dcbb413a790d36fa4'
                ]
            ]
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
                isolated = profile === 'threads'
                build(source, dir, profile)
                await page.goto('http://127.0.0.1:' + server.address().port)
                await page.waitForFunction(
                    () => document.querySelector('#status').textContent !== 'Loading',
                    null,
                    { timeout: 15000 }
                )
                assert.equal(await page.textContent('#status'), status)
                assert.equal(sha(await page.textContent('#output')), expected)
                console.log(engine.name(), browser.version(), profile, status, 'pass')
            }
        } finally {
            await browser.close()
        }
    }
} finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
}
