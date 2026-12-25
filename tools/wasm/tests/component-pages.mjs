// Check the command from the installed driver, including its embedded module.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [cli, component] = process.argv.slice(2)
const proofs = pathToFileURL(resolve(cli, '../../proofs') + '/')
const { verifyTerm } = await import(new URL('entry.mjs', proofs))
const { list } = await import(new URL('deposit.mjs', proofs))

mkdirSync('embedded')
execFileSync('wasm-tools', [
    'component',
    'unbundle',
    '--threshold',
    '0',
    '--module-dir',
    'embedded',
    component,
    '-o',
    'imports.wasm'
])
const matches = readdirSync('embedded')
    .map((file) => readFileSync(join('embedded', file)))
    .filter((bytes) =>
        WebAssembly.Module.exports(new WebAssembly.Module(bytes)).some((e) => e.name === 'cabi_realloc')
    )
assert.equal(matches.length, 1)
const [bytes] = matches
const core = new WebAssembly.Module(bytes)
const page = 65536
function unexpected() {
    throw Error('A page request called the host')
}

for (const guest of [0, 1, 2]) {
    const { memory, cabi_realloc, rattle_map } = new WebAssembly.Instance(core, {
        wasi_snapshot_preview1: { fd_write: unexpected, proc_exit: unexpected }
    }).exports
    assert.equal(memory.buffer.byteLength, 130 * page)
    const addresses = []
    for (const [i, start] of [160, 192, 224].entries()) {
        const ptr = i === guest ? Number(rattle_map(BigInt(page))) : cabi_realloc(0, 0, 8, page)
        assert.equal(ptr, start * page)
        assert.equal(memory.buffer.byteLength, ptr + page)
        const data = new Uint8Array(memory.buffer)
        for (const [j, previous] of addresses.entries()) {
            assert.equal(data[previous], j + 1)
            assert.equal(data[previous + page - 1], j + 1)
        }
        data.fill(i + 1, ptr, ptr + page)
        addresses.push(ptr)
    }
}

function check(file) {
    verifyTerm(`from RattleWasmOutput.ComponentPages use Pages
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl

pub checked : Pages ${list(file)}
checked = record {
    ${['first', 'second', 'third']
        .map(
            (field) => `${field} = λ p sp ram. record {
        adapter-granted = refl; adapter-denied = refl;
        guest-granted = refl; guest-denied = refl
    }`
        )
        .join(';\n    ')}
}`)
}
check(bytes)

// Change global.set 1 to global.set 0. Both cursors are mutable i32s.
const update = Buffer.from([0x20, 2, 0x24, 1, 0x20, 1, 0xad])
const at = bytes.indexOf(update)
assert.ok(at >= 0 && at === bytes.lastIndexOf(update))
const changed = Buffer.from(bytes)
changed[at + 3] = 0
assert.ok(WebAssembly.validate(changed))
assert.throws(() => check(changed), /TypeMismatch.*checked/)
console.log('AnTT checked both growth outcomes at each page boundary and rejected the wrong cursor')
