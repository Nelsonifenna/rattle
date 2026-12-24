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

const { whole_minutes, seconds_left } = instance.exports
const seconds = 125
console.log(`${seconds}s = ${whole_minutes(seconds)}m ${seconds_left(seconds)}s`)
