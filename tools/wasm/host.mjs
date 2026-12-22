const node = typeof process !== 'undefined' && !!process.versions?.node
export const maxWorkers = 16
const threads = node ? await import('node:worker_threads') : null

async function invoke({ ffi, module, memory, job, outputBytes, control, output }, send) {
    let used = 0,
        written = 0,
        reason = 'return',
        code = 1
    const out = output ?? new Uint8Array(outputBytes)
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
        if (fd === 1n) {
            const start = control ? Atomics.add(control, 1, n) : used
            out.set(new Uint8Array(memory.buffer, Number(ptr), n), start)
            used += n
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
                spawn(...args) {
                    if (!control || Atomics.add(control, 2, 1) >= maxWorkers) stop('worker-limit')
                    send({ spawn: args })
                    return 1
                }
            },
            sys: { write, report: (p, n) => write(2n, p, n) }
        })
        memory = exports.memory
        Object.assign(api, { memory, callbacks: exports.callbacks })
        if (job) {
            exports.rattle_thread(...job)
            Atomics.sub(control, 2, 1)
            code = 0
        } else {
            if (control) exports.rattle_init()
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
    send({ reason, code, stdout: control ? undefined : out.slice(0, used) })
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
    const control = shared ? new Int32Array(new SharedArrayBuffer(12)) : undefined
    const output = shared ? new Uint8Array(new SharedArrayBuffer(outputBytes)) : undefined
    return new Promise((resolve) => {
        const workers = new Set()
        let done = false
        const timer = setTimeout(() => finish({ reason: 'timeout' }), timeoutMs)
        function finish({ reason, code = 1, stdout = new Uint8Array() }) {
            if (done) return
            done = true
            clearTimeout(timer)
            for (const worker of workers) worker.terminate()
            if (shared) stdout = output.slice(0, Atomics.load(control, 1))
            resolve({ reason, code, stdout: node ? Buffer.from(stdout) : stdout })
        }
        function start(job) {
            if (done) return
            const fail = () => finish({ reason: 'host-error' })
            try {
                const url = new URL('?guest', import.meta.url)
                const worker = node
                    ? new threads.Worker(url, { workerData: 'rattle-guest', env: {}, execArgv: [] })
                    : new Worker(url, { type: 'module' })
                workers.add(worker)
                function receive(msg) {
                    if (msg.spawn) return start(msg.spawn)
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
                worker.postMessage({ ffi, module, memory, control, output, job, outputBytes })
            } catch {
                fail()
            }
        }
        start()
    })
}
