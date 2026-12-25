// The archive inventory fixes the library set and file digests. Split the
// tables here to bound checker memory. AnTT reads each payload from bytes.
import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const stage = resolve(process.env.RATTLE_WASM_STAGE || join(home, 'stage'))
const { identity, mirLibraries } = await import(pathToFileURL(join(home, 'driver.mjs')))
const { list } = await import(pathToFileURL(join(home, 'proofs/deposit.mjs')))
const { verifyTerm } = await import(pathToFileURL(join(home, 'proofs/entry.mjs')))
identity()

const libraries = read(join(stage, 'SHA256SUMS'), 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => line.split('  ')[1])
    .filter((name) => name.endsWith('.rtm'))
assert.equal(libraries.length, 7)
assert.deepEqual(libraries, mirLibraries.map((name) => name + '.rtm'))

const header = `
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.MirRead use decode-function
from RattleWasmOutput.MirDeclaration use decode-declaration
from std.List use [], ◌∷◌, ◌++◌
from std.Option use Option, some, none
from std.Path use refl, ◌≡◌
from std.Bool use Bool, true, false

abbrev accepted : {A : Type 0} → Option A → Bool
accepted none = false
accepted (some _) = true
`
let checks = []
let size = 0

function checkBatch() {
    if (!checks.length) return
    verifyTerm(header + checks.join(''))
    checks = []
    size = 0
}

const tables = { function: new Set(), declaration: new Set() }
let prefix
for (const name of libraries) {
    const file = read(join(stage, name))
    let at = 0
    function take(n) {
        assert.ok(n <= file.length - at, name + ' ends at ' + at)
        const start = at
        at += n
        return file.subarray(start, at)
    }
    function count() {
        const n = take(1)[0]
        return n < 255 ? n : take(4).readUInt32LE()
    }
    const build = take(58)
    prefix ??= build
    assert.deepEqual(build, prefix, 'Different compiler, versions or type depth in ' + name)
    for (const [kind, ids] of Object.entries(tables)) {
        const n = count()
        for (let i = 0; i < n; i++) {
            const id = take(8).readBigUInt64LE()
            assert.ok(!ids.has(id), 'Duplicate ' + kind + ' ' + id + ' in ' + name)
            ids.add(id)
            take(count())
            const body = take(take(4).readUInt32LE())
            if (size + body.length > 128 * 1024) checkBatch()
            const key = kind + '-' + id
            checks.push(`\npub ${key} : accepted (decode-${kind} ${list(body)}) ≡ true\n${key} = refl\n`)
            size += body.length
        }
        console.log(name, kind, n)
    }
    for (let n = count(); n > 0; n--) take(count())
    take(8)
    assert.equal(at, file.length, 'Unexpected bytes in ' + name)
}
checkBatch()
console.log('AnTT read', tables.function.size, 'functions and', tables.declaration.size, 'declarations')
