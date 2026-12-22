import { Worker } from 'node:worker_threads'
import { nested, exhausted } from './workers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendOutput, execute, maxWorkers } from '../host.mjs'
import { build, run, sha } from '../driver.mjs'

test('Publish only complete writes when a worker stops during a copy', () => {
    const control = new Int32Array(new SharedArrayBuffer(12))
    const output = new Uint8Array(new SharedArrayBuffer(8))
    const snapshot = () => Buffer.from(output.slice(0, Atomics.load(control, 1))).toString()
    appendOutput(control, output, Buffer.from('ok'))
    const interrupted = {
        set(chunk, start) {
            output[start] = chunk[0]
            assert.equal(snapshot(), 'ok')
            throw Error('interrupted')
        }
    }
    assert.throws(() => appendOutput(control, interrupted, Buffer.from('lost')), /interrupted/)
    assert.equal(snapshot(), 'ok')
    assert.equal(Atomics.load(control, 2), 0)
    appendOutput(control, output, Buffer.from('!'))
    assert.equal(snapshot(), 'ok!')
})

test('Run the shared memory diagnostic and check the interpreter digest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'threads-'))
    try {
        const source = Buffer.from(
            '#![dialect(Rust)]\n' +
                readFileSync(new URL('../vendor/diagnostic/threads/main.rs', import.meta.url))
        )
        assert.throws(() => build(source, dir), /Unsupported source/)
        const report = build(source, dir, 'threads')
        await assert.rejects(run(source, dir), /Unsupported imports/)
        const result = await run(source, dir, 'threads')
        assert.equal(result.reason, 'return')
        assert.equal(result.code, 0)
        // The diagnostic spawns over 30 jobs, including six concurrent threads
        const second = await execute(readFileSync(join(dir, 'program.wasm')), report.limits, true)
        assert.equal(second.reason, 'return')
        assert.deepEqual(second.stdout, result.stdout)
        assert.ok(second.workersStarted > 0 && second.workersStarted < maxWorkers)
        assert.equal(sha(result.stdout), '5f5e6e05de907b3e331b041a0eb3a5915424062e304c97d9ac19f6a1af657523')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('Join nested workers and stop the process on a child abort', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nested-'))
    try {
        for (const [body, reason] of [
            ['42u32', 'return'],
            ['panic!("child")', 'user-abort']
        ]) {
            const source = nested(body)
            build(source, dir, 'threads')
            const result = await run(source, dir, 'threads')
            assert.equal(result.reason, reason)
            if (reason === 'return') assert.equal(result.stdout.toString(), '42\n')
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('Stop a guest that exceeds the worker limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'worker-limit-'))
    try {
        const source = exhausted
        build(source, dir, 'threads')
        const result = await run(source, dir, 'threads')
        assert.equal(result.reason, 'worker-limit')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('Keep concurrent stdout writes intact and publish each one once', async (t) => {
    const control = new Int32Array(new SharedArrayBuffer(12))
    const output = new Uint8Array(new SharedArrayBuffer(4 * 256 * 32))
    const host = new URL('../host.mjs', import.meta.url)
    const source = `
        import { workerData } from 'node:worker_threads'
        import { appendOutput } from ${JSON.stringify(host.href)}
        const { control, output, id } = workerData
        for (let n = 0; n < 256; n++) {
            const chunk = new Uint8Array(32).fill(id)
            chunk[0] = n
            appendOutput(control, output, chunk)
        }`
    await Promise.all(
        [1, 2, 3, 4].map(
            (id) =>
                new Promise((resolve, reject) => {
                    const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), {
                        workerData: { control, output, id }
                    })
                    t.after(() => worker.terminate())
                    worker.on('error', reject)
                    worker.on('exit', (code) =>
                        code === 0 ? resolve() : reject(Error('Worker exited with ' + code))
                    )
                })
        )
    )
    assert.equal(Atomics.load(control, 1), output.length)
    const next = [0, 0, 0, 0]
    for (let i = 0; i < output.length; i += 32) {
        const id = output[i + 1]
        assert.equal(output[i], next[id - 1]++)
        assert.ok(output.subarray(i + 1, i + 32).every((byte) => byte === id))
    }
    assert.deepEqual(next, [256, 256, 256, 256])
})
