import { readFileSync } from 'node:fs'

const { instance } = await WebAssembly.instantiate(readFileSync('.rattle-wasm/program.wasm'), {
    rattle: {
        abort(code) {
            throw Error('abort ' + code)
        },
        trap() {
            throw Error('trap')
        },
        remainder: (a, b) => a % b
    }
})

const { advance, distance, stride } = instance.exports
const first = 4294967294
const count = stride(2, 3) >>> 0
const next = advance(first, count) >>> 0
console.log(`${first} to ${next}, ${distance(next, first) >>> 0} packets`)
