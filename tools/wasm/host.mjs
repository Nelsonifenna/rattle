const node = typeof process !== 'undefined' && !!process.versions?.node
export const maxWorkers = 16
const threads = node ? await import('node:worker_threads') : null

// Adapted from mikamika06/rattle-wasm host/threads.mjs at eddf48289
// Keep the worker bound local to the run and reserve one slot per active guest thread
const IDLE = 1,
    CLAIMED = 2,
    RUN = 3
const slotIndex = (slot) => 1 + slot * 6

export function spawner(pool, send, stop) {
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

// Decode each finite operand as an integer times a power of two. Keep all bits
// through cancellation and round once, including at the subnormal boundary.
const bits = new DataView(new ArrayBuffer(8))
function parts(value) {
    bits.setFloat64(0, value)
    const word = bits.getBigUint64(0)
    const exponent = Number((word >> 52n) & 2047n)
    const fraction = word & ((1n << 52n) - 1n)
    const significand = exponent ? fraction + (1n << 52n) : fraction
    return [value < 0 ? -significand : significand, Math.max(1, exponent) - 1075]
}

export function fused(a, b, c, single = false) {
    if (![a, b, c].every(Number.isFinite)) {
        if (Number.isFinite(a) && Number.isFinite(b)) return c
        return a * b + c
    }
    if (!a || !b) return a * b + c
    const [x, i] = parts(a)
    const [y, j] = parts(b)
    const [z, k] = parts(c)
    const base = Math.min(i + j, k)
    const sum = ((x * y) << BigInt(i + j - base)) + (z << BigInt(k - base))
    if (sum === 0n) return 0
    const magnitude = sum < 0n ? -sum : sum
    const precision = single ? 24 : 53
    const shift = Math.max(0, magnitude.toString(2).length - precision, (single ? -149 : -1074) - base)
    let rounded = magnitude >> BigInt(shift)
    if (shift) {
        const lost = magnitude - (rounded << BigInt(shift))
        const half = 1n << BigInt(shift - 1)
        if (lost > half || (lost === half && rounded & 1n)) rounded++
    }
    const value = Number(rounded) * 2 ** (base + shift)
    const signed = sum < 0n ? -value : value
    return single ? Math.fround(signed) : signed
}

// A timeout or another worker can end the run during the copy. The reader
// must always see a complete prefix, even if the writer never resumes.
export function appendOutput(control, output, chunk) {
    // Every ticket costs at least one byte of the run's output budget.
    // Wait on the observed value so a handoff before wait cannot be lost.
    const ticket = Atomics.add(control, 2, 1)
    for (;;) {
        const serving = Atomics.load(control, 3)
        if (serving === ticket) break
        Atomics.wait(control, 3, serving)
    }
    try {
        const start = Atomics.load(control, 1)
        output.set(chunk, start)
        Atomics.store(control, 1, start + chunk.length)
        return ticket
    } finally {
        // Waking one arbitrary waiter could leave the next ticket asleep.
        Atomics.add(control, 3, 1)
        Atomics.notify(control, 3)
    }
}

async function invoke({ ffi, module, memory, pool, slot, job, outputBytes, control, output, observe }, send) {
    // A proof can ask for candidate write boundaries. Keep this bounded
    // even if the guest issues millions of zero-length calls.
    const writes = observe ? [] : undefined
    let initial, overflow = false
    let written = 0,
        reason = 'return',
        code = 1
    function stop(why) {
        reason = why
        throw Error(why)
    }
    function write(call, fd, ptr, size) {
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
        if (writes) {
            if (writes.length < 64 && n <= 4096) {
                writes.push({
                    call,
                    fd: Number(fd),
                    ptr: Number(ptr),
                    size: memory.buffer.byteLength,
                    bytes: new Uint8Array(memory.buffer, Number(ptr), n).slice()
                })
            } else overflow = true
        }
        if (fd === 1n && n) {
            const chunk = new Uint8Array(memory.buffer, Number(ptr), n)
            if (!control) send({ chunk: chunk.slice() })
            else appendOutput(control, output, chunk)
        }
        return size
    }
    try {
        const api = {}
        let functions
        if (ffi) {
            const bindings = await import('data:text/javascript;base64,' + ffi)
            const supplied = bindings.default(api)
            if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied))
                stop('ffi-binding-error')
            const expected = WebAssembly.Module.imports(module)
                .filter((entry) => entry.module === 'ffi')
                .map((entry) => entry.name)
                .sort()
            const actual = Reflect.ownKeys(supplied)
            if (actual.some((name) => typeof name !== 'string')) stop('ffi-binding-error')
            if (actual.length !== expected.length) stop('ffi-binding-error')
            functions = Object.create(null)
            for (const name of expected) {
                const binding = Object.getOwnPropertyDescriptor(supplied, name)
                if (typeof binding?.value !== 'function') stop('ffi-binding-error')
                functions[name] = binding.value
            }
        }
        const { exports } = new WebAssembly.Instance(module, {
            ffi: functions,
            env: { memory },
            rattle: {
                abort(kind) {
                    if (kind === 0) stop('user-abort')
                    if (kind >= 1 && kind <= 4) stop('overflow')
                    if (kind === 5) stop('lossy-cast')
                    if (kind === 6) stop('overflow')
                    if (kind === 7) stop('division-by-zero')
                    if (kind === 8) stop('shift-out-of-range')
                    stop('host-error')
                },
                trap: () => stop('trap'),
                remainder: (a, b) => a % b,
                fused,
                fused_single: (a, b, c) => fused(a, b, c, true),
                spawn: spawner(pool, send, stop)
            },
            sys: {
                write: (fd, p, n) => write('write', fd, p, n),
                report: (p, n) => write('report', 2n, p, n)
            }
        })
        memory = exports.memory
        Object.assign(api, { memory, callbacks: exports.callbacks })
        if (job) {
            serve(pool, slot, job, exports.rattle_thread)
        } else {
            if (pool) exports.rattle_init()
            if (observe) initial = memory.buffer.byteLength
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
    const finished = reason === 'return' || reason === 'user-abort'
    const growth = observe && finished && initial !== undefined && memory.buffer.byteLength > initial
        ? { initial, final: memory.buffer.byteLength, writes, overflow }
        : undefined
    send({ reason, code, growth })
}

if (node ? threads.workerData === 'rattle-guest' : new URL(import.meta.url).search === '?guest') {
    if (node)
        threads.parentPort.once('message', (data) =>
            invoke(data, (msg) => threads.parentPort.postMessage(msg))
        )
    else self.onmessage = (event) => invoke(event.data, (msg) => self.postMessage(msg))
}

export async function execute(bytes, { timeoutMs, outputBytes, observe = false }, shared = false, ffi) {
    if (observe && (shared || ffi)) throw Error('Expected a single worker without foreign calls')
    if (shared && typeof SharedArrayBuffer === 'undefined')
        throw Error('Shared memory requires cross-origin isolation')
    const module = await WebAssembly.compile(bytes)
    const memory = shared ? new WebAssembly.Memory({ initial: 1, maximum: 4096, shared: true }) : undefined
    const pool = shared ? new Int32Array(new SharedArrayBuffer(4 * slotIndex(maxWorkers))) : undefined
    // Control words hold the reserved bytes, published stdout bytes, next ticket and serving ticket.
    const control =
        typeof SharedArrayBuffer !== 'undefined' ? new Int32Array(new SharedArrayBuffer(16)) : undefined
    const output = control ? new Uint8Array(new SharedArrayBuffer(outputBytes)) : undefined
    // Browsers without cross-origin isolation deliver each write by structured clone
    const received = control ? undefined : new Uint8Array(outputBytes)
    let used = 0
    return new Promise((resolve) => {
        const workers = new Set()
        let done = false
        const timer = setTimeout(() => finish({ reason: 'timeout' }), timeoutMs)
        function finish({ reason, code = 1, growth }) {
            if (done) return
            done = true
            clearTimeout(timer)
            for (const worker of workers) worker.terminate()
            const stdout = control ? output.slice(0, Atomics.load(control, 1)) : received.slice(0, used)
            resolve({
                reason,
                code,
                ...(observe && growth ? { growth } : {}),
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
                worker.postMessage({ ffi, module, memory, pool, slot, control, output, job, outputBytes, observe })
            } catch {
                fail()
            }
        }
        start()
    })
}
