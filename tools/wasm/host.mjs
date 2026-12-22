const node = typeof process !== 'undefined' && !!process.versions?.node
export const maxWorkers = 16
const threads = node ? await import('node:worker_threads') : null

// Adapted from mikamika06/rattle-wasm host/threads.mjs at eddf48289
// Keep the worker bound local to the run and reserve one slot per active guest thread
const IDLE = 1,
    CLAIMED = 2,
    RUN = 3
const slotIndex = (slot) => 1 + slot * 6

function spawner(pool, send, stop) {
    return (entry, argument, region, bytes) => {
        if (!pool) stop('host-error')
        const job = [
            entry,
            Number(BigInt.asIntN(32, argument)),
            Number(BigInt.asIntN(32, argument >> 32n)),
            region,
            bytes
        ]
        for (let slot = 0; slot < maxWorkers; slot++) {
            const at = slotIndex(slot)
            if (Atomics.compareExchange(pool, at, IDLE, CLAIMED) !== IDLE) continue
            job.forEach((value, index) => Atomics.store(pool, at + 1 + index, value))
            Atomics.store(pool, at, RUN)
            Atomics.notify(pool, at)
            return 1
        }
        const slot = Atomics.add(pool, 0, 1)
        if (slot >= maxWorkers) stop('worker-limit')
        send({ spawn: job, slot })
        return 1
    }
}

function serve(pool, slot, job, runJob) {
    const at = slotIndex(slot)
    for (;;) {
        const argument = (BigInt.asUintN(32, BigInt(job[2])) << 32n) | BigInt.asUintN(32, BigInt(job[1]))
        runJob(job[0], argument, job[3], job[4])
        Atomics.store(pool, at, IDLE)
        for (;;) {
            const state = Atomics.load(pool, at)
            if (state === RUN) break
            Atomics.wait(pool, at, state)
        }
        job = [1, 2, 3, 4, 5].map((index) => Atomics.load(pool, at + index))
    }
}

async function invoke({ ffi, module, memory, pool, slot, job, outputBytes, control, output }, send) {
    let written = 0,
        reason = 'return',
        code = 1
    function stop(why) {
        reason = why
        throw Error(why)
    }
    function write(fd, ptr, size) {
        if (
            (fd !== 1n && fd !== 2n) ||
            ptr < 0n ||
            size < 0n ||
            ptr + size > BigInt(memory.buffer.byteLength)
        )
            stop('host-error')
        if (size > BigInt(outputBytes)) stop('output-limit')
        const n = Number(size)
        const offset = control ? Atomics.add(control, 0, n) : written
        if (n > outputBytes - offset) stop('output-limit')
        written += n
        if (fd === 1n && n) {
            const chunk = new Uint8Array(memory.buffer, Number(ptr), n)
            if (!control) send({ chunk: chunk.slice() })
            else if (pool) output.set(chunk, Atomics.add(control, 1, n))
            else {
                const start = Atomics.load(control, 1)
                output.set(chunk, start)
                Atomics.store(control, 1, start + n)
            }
        }
        return size
    }
    try {
        const api = {}
        let functions
        if (ffi) {
            const bindings = await import('data:text/javascript;base64,' + ffi)
            functions = bindings.default(api)
            for (const entry of WebAssembly.Module.imports(module))
                if (entry.module === 'ffi' && typeof functions[entry.name] !== 'function') stop('host-error')
        }
        const { exports } = new WebAssembly.Instance(module, {
            ffi: functions,
            env: { memory },
            rattle: {
                abort: (kind) =>
                    stop(kind === 0 ? 'user-abort' : kind >= 1 && kind <= 4 ? 'overflow' : 'host-error'),
                trap: () => stop('trap'),
                remainder: (a, b) => a % b,
                spawn: spawner(pool, send, stop)
            },
            sys: { write, report: (p, n) => write(2n, p, n) }
        })
        memory = exports.memory
        Object.assign(api, { memory, callbacks: exports.callbacks })
        if (job) {
            serve(pool, slot, job, exports.rattle_thread)
        } else {
            if (pool) exports.rattle_init()
            code = exports._start() & 255
        }
    } catch (error) {
        if (reason === 'return')
            reason =
                error instanceof WebAssembly.RuntimeError
                    ? 'trap'
                    : error instanceof RangeError
                      ? 'overflow'
                      : 'host-error'
    }
    send({ reason, code })
}

if (node ? threads.workerData === 'rattle-guest' : new URL(import.meta.url).search === '?guest') {
    if (node)
        threads.parentPort.once('message', (data) =>
            invoke(data, (msg) => threads.parentPort.postMessage(msg))
        )
    else self.onmessage = (event) => invoke(event.data, (msg) => self.postMessage(msg))
}

export async function execute(bytes, { timeoutMs, outputBytes }, shared = false, ffi) {
    if (shared && typeof SharedArrayBuffer === 'undefined')
        throw Error('Shared memory requires cross-origin isolation')
    const module = await WebAssembly.compile(bytes)
    const memory = shared ? new WebAssembly.Memory({ initial: 1, maximum: 4096, shared: true }) : undefined
    const pool = shared ? new Int32Array(new SharedArrayBuffer(4 * slotIndex(maxWorkers))) : undefined
    const control =
        typeof SharedArrayBuffer !== 'undefined' ? new Int32Array(new SharedArrayBuffer(8)) : undefined
    const output = control ? new Uint8Array(new SharedArrayBuffer(outputBytes)) : undefined
    // Browsers without cross-origin isolation deliver each write by structured clone
    const received = control ? undefined : new Uint8Array(outputBytes)
    let used = 0
    return new Promise((resolve) => {
        const workers = new Set()
        let done = false
        const timer = setTimeout(() => finish({ reason: 'timeout' }), timeoutMs)
        function finish({ reason, code = 1 }) {
            if (done) return
            done = true
            clearTimeout(timer)
            for (const worker of workers) worker.terminate()
            const stdout = control ? output.slice(0, Atomics.load(control, 1)) : received.slice(0, used)
            resolve({
                reason,
                code,
                ...(shared ? { workersStarted: Math.min(maxWorkers, Atomics.load(pool, 0)) } : {}),
                stdout: node ? Buffer.from(stdout) : stdout
            })
        }
        function start(job, slot) {
            if (done) return
            const fail = () => finish({ reason: 'host-error' })
            try {
                const url = new URL('?guest', import.meta.url)
                const worker = node
                    ? new threads.Worker(url, { workerData: 'rattle-guest', env: {}, execArgv: [] })
                    : new Worker(url, { type: 'module' })
                workers.add(worker)
                function receive(msg) {
                    if (done) return
                    if (!control && msg.chunk) {
                        received.set(msg.chunk, used)
                        used += msg.chunk.length
                        return
                    }
                    if (msg.spawn) return start(msg.spawn, msg.slot)
                    workers.delete(worker)
                    worker.terminate()
                    if (!job || msg.reason !== 'return') finish(msg)
                }
                if (node) {
                    worker.on('message', receive)
                    worker.once('error', fail)
                    worker.once('exit', () => {
                        if (workers.has(worker)) fail()
                    })
                } else {
                    worker.onmessage = (e) => receive(e.data)
                    worker.onerror = fail
                }
                worker.postMessage({ ffi, module, memory, pool, slot, control, output, job, outputBytes })
            } catch {
                fail()
            }
        }
        start()
    })
}
