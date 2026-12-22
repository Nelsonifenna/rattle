import { Worker, parentPort, workerData, isMainThread } from 'node:worker_threads'

function invoke({ bytes, outputBytes }) {
    const out = Buffer.alloc(outputBytes)
    let memory,
        used = 0,
        written = 0,
        reason = 'return',
        code = 1
    function stop(why) {
        reason = why
        throw new Error(why)
    }
    function write(fd, ptr, size) {
        if (
            (fd !== 1n && fd !== 2n) ||
            ptr < 0n ||
            size < 0n ||
            ptr + size > BigInt(memory.buffer.byteLength)
        )
            stop('host-error')
        if (size > BigInt(outputBytes - written)) stop('output-limit')
        written += Number(size)
        if (fd === 1n) {
            out.set(new Uint8Array(memory.buffer, Number(ptr), Number(size)), used)
            used += Number(size)
        }
        return size
    }
    try {
        const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
            rattle: {
                abort: (kind) =>
                    stop(kind === 0 ? 'user-abort' : kind >= 1 && kind <= 4 ? 'overflow' : 'host-error'),
                trap: () => stop('trap'),
                remainder: (a, b) => a % b
            },
            sys: { write, report: (p, n) => write(2n, p, n) }
        })
        memory = exports.memory
        code = exports._start() & 255
    } catch (error) {
        if (reason === 'return')
            reason =
                error instanceof WebAssembly.RuntimeError
                    ? 'trap'
                    : error instanceof RangeError
                      ? 'overflow'
                      : 'host-error'
    }
    parentPort.postMessage({ reason, code, stdout: out.subarray(0, used) })
}

if (!isMainThread) invoke(workerData)

export function execute(bytes, { timeoutMs, outputBytes }) {
    return new Promise((resolve) => {
        const worker = new Worker(new URL(import.meta.url), {
            workerData: { bytes, outputBytes },
            env: {},
            execArgv: []
        })
        function finish({ reason, code = 1, stdout = [] }) {
            clearTimeout(timer)
            worker.terminate()
            resolve({ reason, code, stdout: Buffer.from(stdout) })
        }
        const timer = setTimeout(() => finish({ reason: 'timeout' }), timeoutMs)
        worker.once('message', finish)
        worker.once('error', () => finish({ reason: 'host-error' }))
        worker.once('exit', () => finish({ reason: 'host-error' }))
    })
}
