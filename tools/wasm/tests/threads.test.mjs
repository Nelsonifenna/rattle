import { verifyTerm } from '../proofs/entry.mjs'
import { list } from '../proofs/deposit.mjs'
import { Worker } from 'node:worker_threads'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { nested, exhausted } from './workers.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendOutput, execute, maxWorkers, spawner } from '../host.mjs'
import { build, run, sha } from '../driver.mjs'

// Observe the real compareExchange and finish the first job at a fixed point.
for (const schedule of ['idle before scan', 'busy throughout', 'idle after first probe']) {
    test('Scan a full worker pool with slot zero ' + schedule, (t) => {
        const pool = new Int32Array(new SharedArrayBuffer(97 * 4))
        pool[0] = 16
        for (let i = 0; i < 16; i++) pool[1 + 6 * i] = 3
        if (schedule === 'idle before scan') pool[1] = 1
        const seen = []
        const exchange = Atomics.compareExchange
        t.mock.method(Atomics, 'compareExchange', (array, index, expected, replacement) => {
            const previous = exchange(array, index, expected, replacement)
            if (array === pool) {
                seen.push(index)
                if (index === 1 && schedule === 'idle after first probe') Atomics.store(pool, 1, 1)
            }
            return previous
        })
        const spawn = spawner(pool, assert.fail, (reason) => {
            throw Error(reason)
        })
        const start = () => spawn(7, 9223372039002259457n, 32, 64)
        if (schedule === 'idle before scan') {
            assert.equal(start(), 1)
            assert.deepEqual(seen, [1])
            assert.deepEqual([...pool.slice(0, 7)], [16, 3, 7, -2147483647, -2147483648, 32, 64])
        } else {
            assert.throws(start, /^Error: worker-limit$/)
            assert.deepEqual(
                seen,
                Array.from({ length: 16 }, (_, i) => 1 + 6 * i)
            )
            assert.equal(pool[0], 17)
            assert.equal(pool[1], schedule === 'busy throughout' ? 3 : 1)
            assert.ok(pool.slice(2, 7).every((word) => word === 0))
        }
    })
}

// Exercise the guest entry, output buffer and idle loop on the real worker.
async function reuseBeforeDelivery(t, pool, { slot, spawn }) {
    const wat = readFileSync(new URL('./worker.wat', import.meta.url), 'utf8')
    const bytes = execFileSync('wat2wasm', ['--enable-threads', '-', '--output=-'], { input: wat })
    const module = new WebAssembly.Module(bytes)
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true })
    const control = new Int32Array(new SharedArrayBuffer(16))
    const output = new Uint8Array(new SharedArrayBuffer(8))
    const worker = new Worker(new URL('../host.mjs', import.meta.url), {
        workerData: 'rattle-guest',
        env: {},
        execArgv: []
    })
    t.after(() => worker.terminate())
    const unexpected = []
    worker.on('message', (message) => unexpected.push(message))
    worker.on('error', (error) => unexpected.push(error))
    worker.postMessage({
        module,
        memory,
        control,
        output,
        outputBytes: output.length,
        pool,
        slot,
        job: spawn
    })

    async function idle(expected) {
        const deadline = Date.now() + 5000
        while (Atomics.load(pool, 1 + slot * 6) !== 1 || Atomics.load(control, 1) !== expected.length) {
            assert.deepEqual(unexpected, [])
            assert.ok(Date.now() < deadline, 'Expected idle slot 15 after ' + expected)
            await delay(5)
        }
        assert.equal(Atomics.load(pool, 0), 16)
        assert.equal(Atomics.load(pool, 1 + 14 * 6), 0)
        assert.equal(Atomics.load(new Int32Array(memory.buffer), 4), expected.charCodeAt(expected.length - 1))
        assert.equal(Buffer.from(output.slice(0, expected.length)).toString(), expected)
        assert.deepEqual(unexpected, [])
    }

    await idle('B')
    const reuse = spawner(pool, assert.fail, assert.fail)
    assert.equal(reuse(67, 0n, 64, 128), 1)
    await idle('BC')
}

// Pause A after the atomic increment. Let B finish before A can send.
for (const { allocated, reuse, contest } of [
    { allocated: 14 },
    { allocated: 15 },
    { allocated: 14, reuse: true },
    { allocated: 14, contest: true }
]) {
    const name = contest
        ? 'Claim the last idle slot once while slot 14 waits to send'
        : reuse
          ? 'Run and reuse slot 15 before slot 14 sends'
          : 'Pause a sender after reserving slot ' + allocated
    const entry = reuse || contest ? 66 : 22
    test(name, { timeout: 15000 }, async (t) => {
        const pool = new Int32Array(new SharedArrayBuffer(97 * 4))
        pool[0] = allocated
        for (let i = 0; i < allocated; i++) pool[1 + i * 6] = 3
        const gate = new Int32Array(new SharedArrayBuffer(4))
        const events = []
        const start = (owner, args, gate) => {
            const worker = new Worker(new URL('./spawn-worker.mjs', import.meta.url), {
                workerData: { pool, args, gate }
            })
            t.after(() => worker.terminate())
            worker.on('message', (message) => events.push([owner, ...message]))
            return worker
        }
        const a = start('A', [7, 9223372039002259457n, 32, 64], gate)
        await once(a, 'message')
        assert.deepEqual(events, [['A', 'reserve', allocated]])
        const b = start('B', [entry, 8589934595n, 64, 128])
        assert.deepEqual(await once(b, 'exit'), [0])
        if (reuse) {
            assert.deepEqual(events[2], ['B', 'send', { slot: 15, spawn: [66, 3, 2, 64, 128] }])
            await reuseBeforeDelivery(t, pool, events[2][2])
            assert.equal(Atomics.load(gate, 0), 0)
        }
        const extra = []
        if (contest) {
            assert.deepEqual(events[2], ['B', 'send', { slot: 15, spawn: [66, 3, 2, 64, 128] }])
            // Publish the idle state after B returns. Only the loser reaches the counter.
            const slot = 1 + 15 * 6
            Atomics.store(pool, slot, 1)
            const c = start('C', [67, 0n, 64, 128])
            const d = start('D', [68, 12884901892n, 64, 128])
            assert.deepEqual(await Promise.all([once(c, 'exit'), once(d, 'exit')]), [[0], [0]])
            const [loser] = events[3]
            assert.ok(loser === 'C' || loser === 'D')
            extra.push([loser, 'reserve', 16], [loser, 'stop', 'worker-limit'])
            assert.deepEqual(
                [...pool.slice(slot, slot + 6)],
                loser === 'C' ? [3, 68, 4, 3, 64, 128] : [3, 67, 0, 0, 64, 128]
            )
            assert.equal(Atomics.load(pool, slot - 6), 0)
        }
        const done = once(a, 'exit')
        Atomics.store(gate, 0, 1)
        Atomics.notify(gate, 0)
        assert.deepEqual(await done, [0])
        assert.deepEqual(events, [
            ['A', 'reserve', allocated],
            ['B', 'reserve', allocated + 1],
            allocated === 14
                ? ['B', 'send', { slot: 15, spawn: [entry, 3, 2, 64, 128] }]
                : ['B', 'stop', 'worker-limit'],
            ...extra,
            ['A', 'send', { slot: allocated, spawn: [7, -2147483647, -2147483648, 32, 64] }]
        ])
        assert.equal(pool[0], allocated + (contest ? 3 : 2))
    })
}

test('Discard a delayed spawn after supervisor shutdown', async (t) => {
    const starts = []
    t.mock.method(Worker.prototype, 'postMessage', function ({ slot }) {
        starts.push(slot)
        if (slot !== undefined) return
        this.emit('message', { reason: 'worker-limit' })
        this.emit('message', { slot: 15, spawn: [7, -2147483647, -2147483648, 32, 64] })
    })
    const empty = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)
    const result = await execute(empty, { timeoutMs: 5000, outputBytes: 16 }, true)
    assert.equal(result.reason, 'worker-limit')
    assert.deepEqual(starts, [undefined])
})

// Delay worker startup until both reservations have returned.
for (const schedule of ['idle before scan', 'idle after first probe', 'compete for last slot']) {
    test('Reserve the last worker slot with ' + schedule, (t) => {
        const pool = new Int32Array(new SharedArrayBuffer(97 * 4))
        pool[0] = 15
        for (let i = 0; i < 15; i++) pool[1 + 6 * i] = 3
        const events = []
        const exchange = Atomics.compareExchange
        const add = Atomics.add
        let competing = false
        t.mock.method(Atomics, 'compareExchange', (array, index, expected, replacement) => {
            const previous = exchange(array, index, expected, replacement)
            if (array === pool) {
                events.push(['probe', index, previous])
                if (index === 1 && schedule === 'idle after first probe') Atomics.store(pool, 1, 1)
            }
            return previous
        })
        t.mock.method(Atomics, 'add', (array, index, value) => {
            if (array === pool && index === 0 && schedule === 'compete for last slot' && !competing) {
                competing = true
                assert.equal(spawn(22, 8589934595n, 64, 128), 1)
            }
            const previous = add(array, index, value)
            if (array === pool && index === 0) events.push(['reserve', previous])
            return previous
        })
        const spawn = spawner(
            pool,
            (message) => events.push(['send', message]),
            (reason) => {
                throw Error(reason)
            }
        )
        const start = () => spawn(7, 9223372039002259457n, 32, 64)
        const misses = Array.from({ length: 16 }, (_, i) => ['probe', 1 + 6 * i, i === 15 ? 0 : 3])
        if (schedule === 'idle before scan') {
            Atomics.store(pool, 1, 1)
            assert.equal(start(), 1)
            assert.deepEqual(events, [['probe', 1, 1]])
            assert.deepEqual([...pool.slice(0, 7)], [15, 3, 7, -2147483647, -2147483648, 32, 64])
        } else if (schedule === 'idle after first probe') {
            assert.equal(start(), 1)
            assert.deepEqual(events, [
                ...misses,
                ['reserve', 15],
                ['send', { spawn: [7, -2147483647, -2147483648, 32, 64], slot: 15 }]
            ])
            assert.equal(pool[0], 16)
            assert.equal(pool[1], 1)
        } else {
            assert.throws(start, /^Error: worker-limit$/)
            assert.deepEqual(events, [
                ...misses,
                ...misses,
                ['reserve', 15],
                ['send', { spawn: [22, 3, 2, 64, 128], slot: 15 }],
                ['reserve', 16]
            ])
            assert.equal(pool[0], 17)
            assert.equal(pool[91], 0)
        }
    })
}

test('Publish only complete writes when a worker stops during a copy', () => {
    const control = new Int32Array(new SharedArrayBuffer(16))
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
    assert.equal(Atomics.load(control, 2), 2)
    assert.equal(Atomics.load(control, 3), 2)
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

test('Keep concurrent stdout writes intact and publish each one once', { timeout: 260000 }, async (t) => {
    const control = new Int32Array(new SharedArrayBuffer(16))
    const output = new Uint8Array(new SharedArrayBuffer(4 * 256 * 32))
    const tickets = new Uint32Array(new SharedArrayBuffer(4 * 256 * 4))
    const host = new URL('../host.mjs', import.meta.url)
    const source = `
        import { workerData } from 'node:worker_threads'
        import { appendOutput } from ${JSON.stringify(host.href)}
        const { control, output, tickets, id } = workerData
        for (let n = 0; n < 256; n++) {
            const chunk = new Uint8Array(32).fill(id)
            chunk[0] = n
            tickets[(id - 1) * 256 + n] = appendOutput(control, output, chunk)
        }`
    await Promise.all(
        [1, 2, 3, 4].map(
            (id) =>
                new Promise((resolve, reject) => {
                    const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), {
                        workerData: { control, output, tickets, id }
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
    assert.equal(Atomics.load(control, 2), tickets.length)
    assert.equal(Atomics.load(control, 3), tickets.length)
    const next = [0, 0, 0, 0]
    for (let i = 0; i < output.length; i += 32) {
        const id = output[i + 1]
        assert.equal(output[i], next[id - 1]++)
        assert.equal(tickets[(id - 1) * 256 + output[i]], i / 32)
        assert.ok(output.subarray(i + 1, i + 32).every((byte) => byte === id))
    }
    assert.deepEqual(next, [256, 256, 256, 256])
    checkPrefix(tickets, output.slice(0, 4 * 32))
})

// Reconstruct the calls from their tickets independently of the observed buffer.
// Replay one legal schedule with all four calls queued before the first copy.
function checkPrefix(tickets, bytes) {
    const names = ['a', 'b', 'c', 'd']
    const writes = names.map((name, ticket) => {
        const index = tickets.indexOf(ticket)
        const id = 1 + Math.floor(index / 256)
        const chunk = Buffer.alloc(32, id)
        chunk[0] = index % 256
        return `abbrev ${name} : Write
${name} = record { thread = ${id}; bytes = ${list(chunk)} }`
    })
    let run = '(initial [])'
    for (const w of names) run = `(reserve ${w} ${run})`
    for (const [i, w] of names.entries()) {
        const tail = names.slice(i + 1)
        run = `(commit {tail = ${tail.length ? `[ ${tail.join(', ')} ]` : '[]'}} ${w} [] refl ${run})`
    }
    function claim() {
        return `from RattleWasmOutput.Output use Write, Log, initial, reserve, commit, valid
from RattleDenotation.Platform use Event
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl
${writes.join('\n')}
pub checked : (events : List Event) × Log [ a, b, c, d ] ${list(bytes)} events
checked = let ok = valid ${run} in (ok.events, ok.logged)
`
    }
    verifyTerm(claim())
    bytes[bytes.length - 1] ^= 1
    assert.throws(() => verifyTerm(claim()), /TypeMismatch/)
}
