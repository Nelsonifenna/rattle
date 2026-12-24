import { parentPort, workerData } from 'node:worker_threads'
import { spawner } from '../host.mjs'

const { pool, gate, args } = workerData
const add = Atomics.add
Atomics.add = (array, index, value) => {
    const old = add(array, index, value)
    if (array === pool && index === 0) {
        parentPort.postMessage(['reserve', old])
        if (gate) Atomics.wait(gate, 0, 0)
    }
    return old
}

const spawn = spawner(
    pool,
    (job) => parentPort.postMessage(['send', job]),
    (reason) => {
        throw Error(reason)
    }
)
try {
    spawn(...args)
} catch (error) {
    if (error.message !== 'worker-limit') throw error
    parentPort.postMessage(['stop', error.message])
}
