import { readFileSync } from 'node:fs'

const { instance } = await WebAssembly.instantiate(readFileSync(process.argv[2]), {
    rattle: {
        abort(kind) {
            throw Error('abort ' + kind)
        },
        trap() {
            throw Error('trap')
        },
        remainder: (a, b) => a % b
    },
    ffi: { 'app::limit': (account) => (account === 7n ? 100n : 0n) }
})
const { credit } = instance.exports
let balance = 0n
for (const amount of [60n, 50n, 40n]) {
    balance = credit(7n, balance, amount)
    console.log(balance.toString())
}
console.log(credit(8n, 0n, 1n).toString())
