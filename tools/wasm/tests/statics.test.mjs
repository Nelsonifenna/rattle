import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync as read, rmSync, writeFileSync as write } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { executionHeader, execution } from './static-run.mjs'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const { compile, identity, mirFiles } = await import(pathToFileURL(join(home, 'driver.mjs')))
const { execute } = await import(pathToFileURL(join(home, 'host.mjs')))
const { addressEvidence, guardTerm } = await import(pathToFileURL(join(home, 'proofs/address.mjs')))
const { list } = await import(pathToFileURL(join(home, 'proofs/deposit.mjs')))
const { linkProof } = await import(pathToFileURL(join(home, 'proofs/libraries.mjs')))
const { verifyTerm } = await import(pathToFileURL(join(home, 'proofs/entry.mjs')))

// These are placement proposals. Both loaders run again on the file bytes.
const heap = [3852576217429683458n, 4096]
const item = 4673725140420861454n
// Each read names the slot, the byte offset and the numeric result.
const cases = [
    {
        name: 'word',
        source: 'static N: u32 = 305419896;\nfn main() -> u8 { (N % 251) as u8 }',
        result: 305419896 % 251,
        slots: [[item, 8454152]],
        reads: [[0, 0, 305419896]],
        payload: [120, 86, 52, 18]
    },
    {
        // The last three bytes of B come from zeroed memory after the segment.
        name: 'pair',
        source: 'static A: u8 = 5;\nstatic B: u32 = 37;\nfn main() -> u8 { A + (B as u8) }',
        result: 42,
        slots: [
            [4674288090374316261n, 8454149],
            [4677665790095612778n, 8454152]
        ],
        reads: [
            [0, 0, 5],
            [1, 0, 37]
        ],
        payload: [5, 0, 0, 37]
    },
    {
        name: 'array',
        source: 'static N: [u8; 4] = [17, 34, 51, 68];\nfn main() -> u8 { N[2] }',
        result: 51,
        slots: [[item, 8454149]],
        reads: [[0, 2, 51]],
        payload: [17, 34, 51, 68],
        edit: 2
    },
    {
        // The pointer is emitted before its target. The MIR loader must
        // resolve the target and encode the same eight address bytes.
        name: 'pointer',
        source: 'static N: u8 = 42;\nstatic POINTER: &u8 = &N;\nfn main() -> u8 { *POINTER }',
        result: 42,
        slots: [
            [item, 8454160],
            [7938153492746559787n, 8454152]
        ],
        reads: [
            [1, 0, 8454160],
            [0, 0, 42]
        ],
        payload: [16, 0, 129, 0, 0, 0, 0, 0, 42]
    }
]

const addresses = (pairs) =>
    '[ ' + pairs.map(([id, address]) => '(' + id + ', ' + address + ')').join(', ') + ' ]'

// WABT and the independent decoder propose a position in the body.
// AnTT reads that body again and checks the full suffix, including end.
function loads(file, bytes, name, slots, expected, result, invalid, reject = false) {
    const { rows, sites, fragments } = addressEvidence(file)
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(bytes)).length
    assert.deepEqual(
        sites.map((s) => s[2]),
        expected.map(() => 'load')
    )
    const main = rows.filter((r) => r.body === 14 - imports)
    const paths = []
    const terms = sites
        .map(([start, end, , pattern], index) => {
            const [slot, delta, word] = expected[index]
            const [id, base] = slots[slot]
            const row = rows.find((r) => r.start === start)
            const body = rows.filter((r) => r.body === row.body)
            const pc = start - body[0].start
            assert.equal(body.at(-1).opcode, 11)
            const tail = list(bytes.subarray(end, body.at(-1).start + 1))
            const key = name + '-' + index
            const point = [imports + row.body, pc, id, delta, base + delta, word]
            const { index: slotIndex, action } = fragments[pattern]
            const suffix = list(bytes.subarray(start, body.at(-1).start + 1))
            assert.equal(point[0], 14)
            paths.push({ start, end, key, point })
            const claim = (label, fields) => {
                const args = fields.join(' ')
                return `
pub ${label} : Guarded checked-${name} ${args} ${slotIndex} ${action} ${suffix} ${tail}
${label} = check checked-${name} ${args} (guard-${key} ${tail}) refl (refl, refl)
`
            }
            if (name === 'array') {
                invalid.push(claim('wrong-position', point.with(1, pc + 1)))
                invalid.push(claim('wrong-result', point.with(5, word + 1)))
            }
            if (name === 'pointer' && index === 1)
                invalid.push(claim('wrong-block', point.with(2, slots[1][0])))
            return guardTerm(fragments[pattern], 'guard-' + key) + claim('read-' + key, point)
        })
        .join('')
    return terms + execution(name, bytes, main, paths, result, list, invalid, reject)
}

const header = `from Prim.Native.Nat use ℕ
from RattleWasm.Binary use terminal, terminal64
from RattleWasm.Typing use aligned
from RattleWasmOutput.Address use Checked, checked, load-at, reading
from RattleWasmOutput.StaticLoad use Guarded, check
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.StaticImage use Addresses, Linked, accepts-file, link-files
from RattleWasmOutput.Sections use static-module
from RattleWasmOutput.InitialData use fits, image
from RattleWasm.Module use Segment
from std.List use List, [], ◌∷◌, ◌++◌
from std.Bool use true, false
from std.Option use some, none
from std.Path use refl, ◌≡◌
${executionHeader}

abbrev overlap : List Segment
overlap = [ record { address = 1; bytes = [ 1, 2, 3 ] }, record { address = 2; bytes = [ 42 ] } ]

pub ordered : (fits 4 overlap ≡ true) × (fits 3 overlap ≡ false)
    × (image overlap 0 ≡ 0) × (image overlap 1 ≡ 1) × (image overlap 2 ≡ 42) × (image overlap 3 ≡ 3)
ordered = (refl, refl, refl, refl, refl, refl)
`

test('Follow the exported entry through every static read and back to the caller', async (t) => {
    const { limits } = identity()
    const invalid = []
    let term = header
    let pointer
    for (const { name, source, result, slots, reads, payload, edit = 0 } of cases) {
        const dir = mkdtempSync(join(tmpdir(), 'Static ' + name + ' '))
        t.after(() => rmSync(dir, { recursive: true, force: true }))
        const app = compile(Buffer.from(source + '\n'), 'app', dir)
        const mir = read(join(dir, 'app.rtm'))
        if (name === 'pointer') pointer = mir
        assert.equal(app.traps, 0)
        assert.equal(app.interpret().outcome, 'returned ' + result)
        const guest = await execute(app.bytes, limits)
        assert.equal(guest.reason, 'return')
        assert.equal(guest.code, result)

        const changed = Buffer.from(app.bytes)
        const at = changed.indexOf(Buffer.from(payload))
        assert.notEqual(at, -1)
        assert.equal(changed.lastIndexOf(Buffer.from(payload)), at)
        changed[at + edit] ^= 1
        assert.ok(WebAssembly.validate(changed))
        const other = await execute(changed, limits)
        assert.equal(other.reason, 'return')
        assert.notEqual(other.code, result)

        term += `
abbrev pub app-${name} : Bytes
app-${name} = ${list(mir)}

abbrev pub file-${name} : Bytes
file-${name} = ${list(app.bytes)}

abbrev edit-${name} : Bytes
edit-${name} = ${list(changed)}

abbrev pub pos-${name} : Addresses
pos-${name} = ${addresses([...slots, heap])}

pub checked-${name} : Linked app-${name} file-${name} pos-${name}
checked-${name} = link-files app-${name} file-${name} pos-${name} refl

pub decoded-${name} : elim (static-module false edit-${name}) [ | some _ ↦ true | none ↦ false ] ≡ true
decoded-${name} = refl

pub changed-${name} : accepts-file app-${name} edit-${name} pos-${name} ≡ false
changed-${name} = refl

pub missing-${name} : accepts-file app-${name} file-${name} ${addresses([heap])} ≡ false
missing-${name} = refl
${loads(join(dir, 'program.wasm'), app.bytes, name, slots, reads, result, invalid)}`

        // Reversing the source reads still returns 42. The same addresses
        // and guest bytes must pass both loaders and fail the event check.
        if (name === 'pair') {
            const reversed = mkdtempSync(join(tmpdir(), 'Static reversed '))
            t.after(() => rmSync(reversed, { recursive: true, force: true }))
            const other = source.replace('A + (B as u8)', '(B as u8) + A')
            const rebuilt = compile(Buffer.from(other + '\n'), 'app', reversed)
            assert.notEqual(rebuilt.mir, app.mir)
            assert.equal(rebuilt.interpret().outcome, 'returned 42')
            term += `
abbrev app-reversed : Bytes
app-reversed = ${list(read(join(reversed, 'app.rtm')))}

pub reversed : Linked app-reversed file-pair pos-pair
reversed = link-files app-reversed file-pair pos-pair refl
`
        }

        // Keep the entire guard valid. Change the index before it or the
        // value returned after it. Both fresh site checks must still pass.
        if (name === 'array') {
            const file = join(dir, 'program.wasm')
            const { rows } = addressEvidence(file)
            const body = rows.filter((r) => r.body === rows.at(-1).body)
            const index = body.find((r) => r.opcode === 66 && app.bytes[r.start + 1] === 2)
            const returned = body.at(-5)
            assert.equal(returned.opcode, 32)
            for (const [label, at, patch, value] of [
                ['wrong-index', index.start, [66, 1], 34],
                ['wrong-return', returned.start, [65, 0], 0]
            ]) {
                const modified = Buffer.from(app.bytes)
                modified.set(patch, at)
                const output = await execute(modified, limits)
                assert.deepEqual([output.reason, output.code], ['return', value])
                const variant = join(dir, label + '.wasm')
                write(variant, modified)
                term += `
abbrev file-${label} : Bytes
file-${label} = ${list(modified)}

pub checked-${label} : Linked app-array file-${label} pos-array
checked-${label} = link-files app-array file-${label} pos-array refl
${loads(variant, modified, label, slots, reads, result, invalid, true)}`
            }
        }
    }

    const files = mirFiles().map((file) => read(file))
    const kit = `${linkProof(pointer, files, 'u8-entry')}
abbrev pub files : List Library
files = inputs
`
    verifyTerm(
        term +
            `
pub moved : accepts-file app-word file-word ${addresses([[item, 8454156], heap])} ≡ false
moved = refl

pub collision : accepts-file app-pair file-pair
    ${addresses(cases[1].slots.map(([id]) => [id, 8454152]).concat([heap]))} ≡ false
collision = refl
`,
        read(join(import.meta.dirname, 'static-pointer.antt'), 'utf8'),
        { kit }
    )
    assert.equal(invalid.length, 7)
    assert.throws(
        () => verifyTerm(term + invalid.join('')),
        (error) => {
            for (const reason of ['position', 'result', 'block', 'order', 'index', 'return', 'mir'])
                assert.match(error.message, new RegExp('TypeMismatch.*wrong-' + reason))
            return true
        }
    )
})
