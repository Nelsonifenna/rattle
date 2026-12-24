import assert from 'node:assert/strict'
import { list } from '../../proofs/deposit.mjs'
import { verifyTerm } from '../../proofs/entry.mjs'
import { sha } from '../../driver.mjs'
import { counterLinks } from './links.mjs'

// Preserve the length prefixes. AnTT reads the sections and checks the
// physical extent of every body before resolving any call by index.
function split(bytes) {
    const module = new WebAssembly.Module(bytes)
    let pos = 8
    function count() {
        let n = 0
        for (let shift = 0; shift <= 28; shift += 7) {
            assert.ok(pos < bytes.length)
            const b = bytes[pos++]
            n += (b & 127) * 2 ** shift
            if (b < 128) return n
        }
        throw Error('Invalid section length')
    }
    function vector() {
        const n = count()
        const at = pos
        pos += n
        assert.ok(pos <= bytes.length)
        return bytes.subarray(at, pos)
    }
    const types = []
    const signatures = []
    const bodies = []
    let header, segments
    while (pos < bytes.length) {
        const start = pos
        const id = bytes[pos++]
        const end = count() + pos
        assert.ok(end <= bytes.length)
        if (id === 1) {
            for (let n = count(); n; n--) {
                assert.equal(bytes[pos++], 0x60)
                types.push({ params: vector(), results: vector() })
            }
            assert.equal(pos, end)
        }
        if (id === 3) {
            for (let n = count(); n; n--) signatures.push(types[count()])
            assert.equal(pos, end)
        }
        if (id === 10) {
            const n = count()
            header = bytes.subarray(0, pos)
            for (let i = 0; i < n; i++) {
                const at = pos
                pos = count() + pos
                assert.ok(pos <= end)
                bodies.push(bytes.subarray(at, pos))
            }
            assert.equal(pos, end)
        }
        if (id === 11) {
            segments = bytes.subarray(start, end)
            pos = end
            break
        }
        pos = end
    }
    const tail = []
    for (; pos < bytes.length; pos += 2048) tail.push(bytes.subarray(pos, pos + 2048))
    assert.deepEqual(Buffer.concat([header, ...bodies, segments, ...tail]), bytes)
    assert.equal(signatures.length, bodies.length)
    const definitions = bodies.map((body, i) => ({ body, ...signatures[i] }))
    const chunks = (parts) => '[ ' + parts.map(list).join(',\n        ') + ' ]'
    const image = `(record { header = ${list(header)}; bodies = ${chunks(bodies)};
        data-section = ${list(segments)}; names = ${chunks(tail)} })`
    const sections = WebAssembly.Module.customSections(module, 'name')
    assert.equal(sections.length, 1)
    bytes = Buffer.from(sections[0])
    pos = 0
    assert.equal(bytes[pos++], 1)
    assert.equal(count() + pos, bytes.length)
    const names = []
    for (let n = count(); n; n--) {
        assert.equal(count(), names.length)
        names.push(vector())
    }
    assert.equal(pos, bytes.length)
    assert.equal(names.length, bodies.length + 5)
    return { image, names, definitions }
}

// Check what the edited guest actually does first. The consumer always
// asks for the original three writes to stdout with the same source and MIR.
export function verifyCounter(source, mir, bytes, output, fd) {
    const { image, names, definitions } = split(bytes)
    const { inputs, table } = counterLinks(mir, names, definitions)
    const observed = fd === null ? 'trapped' : `prints ${fd} ${list(output)}`
    const producer = `from Prim.Native.Nat use ℕ
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterLinks use Binding
from RattleWasmOutput.CounterTrace use success, ${fd === null ? 'trapped' : 'prints'}
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev pub image : Image
image = ${image}

abbrev pub proposed : List Binding
proposed = ${table}

abbrev pub digest : List ℕ
digest = ${list(Buffer.from(sha(bytes), 'hex'))}

pub observed : success image ≡ ${observed}
observed = refl
`
    const consumer = `pub mod Proof
from Prim.Native.Nat use ℕ
from Application.Proof use image, digest, proposed
from RattleWasmOutput.Counter use check-add
from RattleWasmOutput.CounterCalls use Calls
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterLinks use Library, bindings
from RattleWasmOutput.CounterMain use HasMain, check-main
from RattleWasmOutput.CounterTrace use Execution
from RattleWasmOutput.CounterHost use Evidence
from std.List use List, [], ◌∷◌, ◌++◌
from std.Option use some
from std.Path use refl, ◌≡◌

abbrev file : Image
file = ${image}

pub bound : (image ≡ file) × (digest ≡ ${list(Buffer.from(sha(bytes), 'hex'))})
bound = (refl, refl)

abbrev input : List ℕ
input = ${list(source)}

abbrev application : List ℕ
application = ${list(mir)}

abbrev libraries : List Library
libraries = ${inputs}

abbrev out : List ℕ
out = ${list(output)}

pub verify-main : HasMain input application
verify-main = check-main input application (1, 7) (1, 7) (2, 1) refl refl refl

pub verify-links : bindings application libraries file ≡ some proposed
verify-links = refl

pub verify-calls : Calls input file proposed
verify-calls = (refl, refl)

pub verify-execution : Execution file out
verify-execution = refl

pub checked : Evidence input application libraries file proposed out
checked = record { method = check-add input application refl refl; main = verify-main; expected = (refl, refl);
    size = refl; bindings = refl; linked = verify-links; calls = verify-calls; execution = verify-execution }
`
    // Cover both replies to every growth request without trusting cached declarations.
    verifyTerm(producer, consumer, { stepLimit: 500_000_000 })
}
