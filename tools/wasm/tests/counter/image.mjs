import assert from 'node:assert/strict'
import { list } from '../../proofs/deposit.mjs'
import { verifyTerm } from '../../proofs/entry.mjs'
import { sha } from '../../driver.mjs'

// Preserve the length prefixes. AnTT reads the sections and checks the
// physical extent of every body before resolving any call by index.
export function counterImage(bytes) {
    assert.ok(WebAssembly.validate(bytes))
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
    const bodies = []
    let header, segments
    while (pos < bytes.length) {
        const start = pos
        const id = bytes[pos++]
        const end = count() + pos
        assert.ok(end <= bytes.length)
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
    const names = []
    for (; pos < bytes.length; pos += 2048) names.push(bytes.subarray(pos, pos + 2048))
    assert.deepEqual(Buffer.concat([header, ...bodies, segments, ...names]), bytes)
    const chunks = (parts) => '[ ' + parts.map(list).join(',\n        ') + ' ]'
    return `(record { header = ${list(header)}; bodies = ${chunks(bodies)};
        data-section = ${list(segments)}; names = ${chunks(names)} })`
}

// Check what the edited guest actually does first. The consumer always
// asks for the original three writes to stdout with the same source and MIR.
export function verifyCounter(source, mir, bytes, output, fd) {
    const observed = fd === null ? 'trapped' : `prints ${fd} ${list(output)}`
    const producer = `from Prim.Native.Nat use ℕ
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterTrace use success, ${fd === null ? 'trapped' : 'prints'}
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev pub image : Image
image = ${counterImage(bytes)}

abbrev pub digest : List ℕ
digest = ${list(Buffer.from(sha(bytes), 'hex'))}

pub observed : success image ≡ ${observed}
observed = refl
`
    const consumer = `pub mod Proof
from Prim.Native.Nat use ℕ
from Application.Proof use image, digest
from RattleWasmOutput.Counter use check-add
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterTrace use Execution
from RattleWasmOutput.CounterHost use Evidence
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev file : Image
file = ${counterImage(bytes)}

pub bound : (image ≡ file) × (digest ≡ ${list(Buffer.from(sha(bytes), 'hex'))})
bound = (refl, refl)

abbrev input : List ℕ
input = ${list(source)}

abbrev application : List ℕ
application = ${list(mir)}

abbrev out : List ℕ
out = ${list(output)}

pub verify-execution : Execution file out
verify-execution = refl

pub checked : Evidence input application file out
checked = record { method = check-add input application refl refl; expected = (refl, refl);
    size = refl; bindings = refl; execution = verify-execution }
`
    // Cover both replies to every growth request without trusting cached declarations.
    verifyTerm(producer, consumer, { stepLimit: 500_000_000 })
}
