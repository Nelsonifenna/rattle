import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inspect } from '../inspect.mjs'

const generator = join(process.env.RATTLE_WASM_STAGE, 'generator')
const unexpected = () => assert.fail('Unexpected runtime call')
const imports = { rattle: { abort: unexpected, trap: unexpected, remainder: unexpected } }
async function check(name, expected, first = 17, second = 19) {
    const generated = spawnSync(generator, ['--crate-name', 'app', '--output', name + '.wasm', name + '.rtm'])
    assert.equal(generated.status, 0, generated.stderr?.toString())
    assert.match(generated.stderr.toString(), /^statements compiled to traps: 0$/m, name)
    const bytes = readFileSync(name + '.wasm')
    inspect(bytes)
    const { instance } = await WebAssembly.instantiate(bytes, imports)
    const { memory, _start } = instance.exports
    // A wide pointer shares the low bits of the first sentinel. Contiguous
    // masked operations use the second byte because only lane 1 is active.
    const data = new Uint8Array(memory.buffer, 65536, 2)
    data.set([17, 19])
    if (expected === 'trap') assert.throws(_start, WebAssembly.RuntimeError, name)
    else assert.equal(_start(), expected, name)
    assert.deepEqual([...data], [first, second], name)
    console.log(name, 'passed')
}

await check('gather', 17)
await check('load', 19)
await check('scatter', 0, 42)
await check('store', 0, 17, 42)
for (const op of ['gather', 'load', 'scatter', 'store']) {
    await check(op + '-wide', 'trap')
    await check(op + '-off', op === 'gather' || op === 'load' ? 9 : 0)
}
for (const op of ['get', 'set', 'shuffle']) {
    await check(op, op === 'set' ? 42 : 17)
    await check(op + '-end', 'trap')
    await check(op + '-wide', 'trap')
}
