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
const balances = new Map()
for (const [account, amount] of [
    [7n, 60n],
    [7n, 50n],
    [7n, 40n],
    [8n, 1n]
]) {
    const current = balances.get(account) ?? 0n
    const next = BigInt.asUintN(64, credit(account, current, amount))
    balances.set(account, next)
    console.log(next.toString())
}
if (balances.get(7n) !== 100n || balances.get(8n) !== 0n) throw Error('Unexpected account balances')
