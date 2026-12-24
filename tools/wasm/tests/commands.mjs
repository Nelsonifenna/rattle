// Compare the installed commands with the interpreter on the same sources.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { caseSource, verifyCases } from './results.mjs'

const [cli, adapter, summary] = process.argv.slice(2).map((path) => resolve(path))
const { cases } = JSON.parse(readFileSync(summary))
verifyCases(cases)
delete process.env.RATTLE_WASM_STAGE
delete process.env.RATTLE_HOST_HOME
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const excluded = new Map([
    ['floats', 'Unsupported imports'],
    ['threads', 'Unsupported source in the standalone profile']
])

function invoke(cwd, binary, args) {
    const run = spawnSync(binary, args, { cwd, timeout: 60000, maxBuffer: 4 * 1024 * 1024 })
    if (run.error) throw run.error
    assert.equal(run.signal, null, run.stderr.toString())
    return run
}

function check(cwd, host, { suite, name, interpreter, node }) {
    const source = (suite === 'diagnostic' ? '#![dialect(Rust)]\n' : '') + caseSource(suite, name)
    writeFileSync(join(cwd, 'main.rt'), source)
    const result = invoke(cwd, cli, ['build', '--wasi', '--component', adapter])
    const p1 = '.rattle-wasm/program.wasi.wasm'
    const p2 = '.rattle-wasm/program.component.wasm'
    if (suite === 'diagnostic' && excluded.has(name)) {
        assert.equal(result.status, 2)
        assert.equal(result.stderr.toString().trim(), excluded.get(name))
        for (const file of [p1, p2]) assert.ok(!existsSync(join(cwd, file)))
        console.log(name, 'rejected', excluded.get(name))
        return 0
    }

    assert.equal(result.status, 0, result.stderr.toString())
    const build = JSON.parse(result.stdout)
    assert.equal(build.source, digest(source))
    assert.equal(build.wasi, digest(readFileSync(join(cwd, p1))))
    assert.equal(build.component, digest(readFileSync(join(cwd, p2))))

    const go = invoke(cwd, host, [p1, 'deny'])
    assert.equal(go.status, node.code, go.stderr.toString())
    assert.equal(digest(go.stdout), interpreter.stdout)
    // Let Rattle report its own stack limit before Wasmtime reaches the host limit.
    const options =
        name === 'overflow' ? ['-W', 'max-wasm-stack=4194304', '-W', 'async-stack-size=8388608'] : []
    const core = invoke(cwd, 'wasmtime', ['run', ...options, p1])
    const component = invoke(cwd, 'wasmtime', ['run', ...options, p2])
    for (const run of [core, component]) assert.equal(digest(run.stdout), interpreter.stdout)
    assert.equal(component.status, Number(node.code !== 0), component.stderr.toString())
    assert.deepEqual(component.stderr, go.stderr)
    if (name === 'coroutines') {
        assert.equal(node.code, 197)
        assert.equal(core.status, 1)
        assert.match(core.stderr.toString(), /invalid exit status/)
    } else {
        assert.equal(core.status, node.code, core.stderr.toString())
        assert.deepEqual(core.stderr, go.stderr)
    }
    console.log(name, 'wazero', go.status, 'Wasmtime', core.status, 'component', component.status)
    return 1
}

const work = mkdtempSync(join(tmpdir(), 'wasi commands '))
try {
    const host = join(work, 'preview1')
    execFileSync('go', ['build', '-mod=readonly', '-o', host, '.'], {
        cwd: join(import.meta.dirname, 'wasi-host')
    })
    let checked = 0
    for (const item of cases) {
        try {
            checked += check(mkdtempSync(join(work, item.name + '-')), host, item)
        } catch (error) {
            throw Error(item.suite + '/' + item.name, { cause: error })
        }
    }
    assert.equal(checked, 39)
    console.log('Both WASI formats matched stdout on all 39 supported inputs. Two builds failed as expected')
} finally {
    rmSync(work, { recursive: true, force: true })
}
