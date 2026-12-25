import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync as read, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const { compile, identity } = await import(pathToFileURL(join(home, 'driver.mjs')))
const { execute } = await import(pathToFileURL(join(home, 'host.mjs')))
const { list } = await import(pathToFileURL(join(home, 'proofs/deposit.mjs')))
const { verifyTerm } = await import(pathToFileURL(join(home, 'proofs/entry.mjs')))

// These are placement proposals. Both loaders run again on the file bytes.
const heap = [3852576217429683458n, 4096]
const item = 4673725140420861454n
const cases = [
    {
        name: 'word',
        source: 'static N: u32 = 305419896;\nfn main() -> u8 { (N % 251) as u8 }',
        result: 305419896 % 251,
        slots: [[item, 8454152]],
        payload: [120, 86, 52, 18]
    },
    {
        // The last three bytes of B come from zeroed memory after the segment.
        name: 'pair',
        source: 'static A: u8 = 5;\nstatic B: u32 = 37;\nfn main() -> u8 { A + (B as u8) }',
        result: 42,
        slots: [[4674288090374316261n, 8454149], [4677665790095612778n, 8454152]],
        payload: [5, 0, 0, 37]
    },
    {
        name: 'array',
        source: 'static N: [u8; 4] = [17, 34, 51, 68];\nfn main() -> u8 { N[2] }',
        result: 51,
        slots: [[item, 8454149]],
        payload: [17, 34, 51, 68],
        edit: 2
    },
    {
        // The pointer is emitted before its target. The MIR loader must
        // resolve the target and encode the same eight address bytes.
        name: 'pointer',
        source: 'static N: u8 = 42;\nstatic POINTER: &u8 = &N;\nfn main() -> u8 { *POINTER }',
        result: 42,
        slots: [[item, 8454160], [7938153492746559787n, 8454152]],
        payload: [16, 0, 129, 0, 0, 0, 0, 0, 42]
    }
]

const addresses = (pairs) => '[ ' + pairs.map(([id, address]) => '(' + id + ', ' + address + ')').join(', ') + ' ]'

const header = `from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.StaticImage use Addresses, Linked, accepts-file, link-files
from RattleWasmOutput.Sections use static-module
from RattleWasmOutput.InitialData use fits, image
from RattleWasm.Module use Segment
from std.List use List, [], ◌∷◌, ◌++◌
from std.Bool use true, false
from std.Option use some, none
from std.Path use refl, ◌≡◌

abbrev overlap : List Segment
overlap = [ record { address = 1; bytes = [ 1, 2, 3 ] }, record { address = 2; bytes = [ 42 ] } ]

pub ordered : (fits 4 overlap ≡ true) × (fits 3 overlap ≡ false)
    × (image overlap 0 ≡ 0) × (image overlap 1 ≡ 1) × (image overlap 2 ≡ 42) × (image overlap 3 ≡ 3)
ordered = (refl, refl, refl, refl, refl, refl)
`

test('Match every initialized byte after loading scalars, arrays and a static pointer', async (t) => {
    const { limits } = identity()
    let term = header
    for (const { name, source, result, slots, payload, edit = 0 } of cases) {
        const dir = mkdtempSync(join(tmpdir(), 'Static ' + name + ' '))
        t.after(() => rmSync(dir, { recursive: true, force: true }))
        const app = compile(Buffer.from(source + '\n'), 'app', dir)
        const mir = read(join(dir, 'app.rtm'))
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
abbrev app-${name} : Bytes
app-${name} = ${list(mir)}

abbrev file-${name} : Bytes
file-${name} = ${list(app.bytes)}

abbrev edit-${name} : Bytes
edit-${name} = ${list(changed)}

abbrev pos-${name} : Addresses
pos-${name} = ${addresses([...slots, heap])}

pub checked-${name} : Linked app-${name} file-${name} pos-${name}
checked-${name} = link-files app-${name} file-${name} pos-${name} refl

pub decoded-${name} : elim (static-module false edit-${name}) [ | some _ ↦ true | none ↦ false ] ≡ true
decoded-${name} = refl

pub changed-${name} : accepts-file app-${name} edit-${name} pos-${name} ≡ false
changed-${name} = refl

pub missing-${name} : accepts-file app-${name} file-${name} ${addresses([heap])} ≡ false
missing-${name} = refl
`
    }

    verifyTerm(term + `
pub moved : accepts-file app-word file-word ${addresses([[item, 8454156], heap])} ≡ false
moved = refl

pub collision : accepts-file app-pair file-pair
    ${addresses(cases[1].slots.map(([id]) => [id, 8454152]).concat([heap]))} ≡ false
collision = refl
`)
})
