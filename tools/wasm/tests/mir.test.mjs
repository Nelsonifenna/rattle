import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync as read, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const stage = resolve(process.env.RATTLE_WASM_STAGE || join(home, 'stage'))
const { compile, identity, mirFiles } = await import(pathToFileURL(join(home, 'driver.mjs')))
const { libraries, libraryCheck, libraryClaim, linkProof, packed, readTables, unit } = await import(
    pathToFileURL(join(home, 'proofs/libraries.mjs'))
)
const { list } = await import(pathToFileURL(join(home, 'proofs/deposit.mjs')))
const { verifyTerm } = await import(pathToFileURL(join(home, 'proofs/entry.mjs')))

const source = Buffer.from(`pub fn low() -> u128 { 18446744073709551615 }
pub fn high() -> u128 { 18446744073709551616 }
pub fn last() -> u128 { 340282366920938463463374607431768211455 }
pub fn fraction(x: f64, y: f64) -> f64 { x / y }
pub fn relay(x: u32) -> u32 { x }
pub fn take(x: fn(u32) -> u32, n: u32) -> u32 { x(n) }
fn main() -> u8 { if high() > low() { 1 } else { 0 } }
`)

test('Decode the whole application and bind every lookup to the input files', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'MIR files '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    identity()
    compile(source, 'app', dir)
    const file = read(join(dir, 'app.rtm'))
    const global = read(join(stage, 'global.rtm'))
    const access = read(join(stage, 'access.rtm'))

    verifyTerm(`
from RattleDenotation.Program use no_foreign_code, enter
from RattleDenotation.Operations use call
from RattleLanguage.Types use Concrete
from RattleLanguage.Value use Value
from RattleWasmOutput.MirSource use Resolves, resolution, lift, interpret, roundtrip
from RattleLanguage.Target use x86_64
from RattleWasmOutput.MirDecoder use Bytes, lookup-id, ◌>>=◌
from RattleWasmOutput.MirFile use File, decode-file, encode-file
from RattleWasmOutput.MirLink use Environment, program, link, functions, declarations, resolve
from RattleWasmOutput.MirPayload use Definition, start
from RattleWasmOutput.MirRead use decode-function
from RattleLanguage.Syntax use Function, int, u128, non_null, usize, u32, unit, raw_pointer, assign, operand,
    constant, return, copy, skip, ◌⨾◌
from Prim.Native.Nat use ℕ
from native.List use length
from std.List use List, [], ◌∷◌, ◌++◌
from std.Option use Option, some, none
from std.Path use refl, ◌≡◌
from std.Bool use Bool, true, false

abbrev app : Bytes
app = ${list(file)}

abbrev global : Bytes
global = ${list(global)}

abbrev access : Bytes
access = ${list(access)}

abbrev inputs : List Bytes
inputs = [ access, global, app ]

abbrev load : ℕ → Option Definition
load id = link inputs >>= λ i. lookup-id id (functions i) >>= λ row. decode-function row.body

abbrev literal : ℕ → Definition
literal n = record {
    entry = start;
    written = record {
        generics = record { parameter_count = 0; terms = [] };
        parameters = []; result = int u128;
        variables = [ int u128, non_null, non_null, usize, int u32, unit, raw_pointer, non_null, non_null ];
        body = assign 0 (operand (constant (int u128) n)) ⨾ return (copy 0) ⨾ skip
    }
}

pub low : load 753378302613800942 ≡ some (literal 18446744073709551615)
low = refl

pub high : load 16488344746387232434 ≡ some (literal 18446744073709551616)
high = refl

pub last : load 12884730828121765814 ≡ some (literal 340282366920938463463374607431768211455)
last = refl

abbrev sizes : Option (ℕ × ℕ)
sizes = link inputs >>= λ i. some (length (functions i), length (declarations i))

-- The compiler also emits the application's default allocator.
pub count : sizes ≡ some (11, 3)
count = refl

abbrev env : Environment
env = record { target = x86_64; any-trait = 0; system-calls = λ _. none; foreign = no_foreign_code }

-- Call the decoded function with its own generic arguments and prologue.
abbrev top : Function
top = (literal 340282366920938463463374607431768211455).written

pub resolved : Resolves inputs 12884730828121765814 top
resolved = resolution inputs 12884730828121765814 top refl

pub entered : (gs : List Concrete) (args : List Value) (result : Concrete) →
    interpret (program env resolved.image).declarations top (lift top) gs args result ≡
      enter (program env resolved.image)
        (call (record { id = 12884730828121765814; generic_args = gs }) args result)
entered = resolved.executes env (lift top) (roundtrip top)

pub heap : (link inputs >>= λ i. some (length (program env i).statics)) ≡ some 1
heap = refl

pub lease : (link inputs >>= λ i. (program env i).declarations.types 6690167598446699352
    >>= λ t. some t.repr.align) ≡ some 1
lease = refl

pub missing : resolve inputs 0 ≡ none
missing = refl

pub duplicate-declaration : link [ global, global ] ≡ none
duplicate-declaration = refl

-- Recompute the file checksums so these failures exercise the linker.
abbrev change : Bytes → (File → File) → Bytes
change bs edit = elim (decode-file bs) [ | none ↦ [] | some f ↦ encode-file (edit f) ]

abbrev no-globals : Bytes
no-globals = change app (λ f. record f { unit = record f.unit { declarations = [] } })

pub duplicate-function : link [ app, no-globals ] ≡ none
duplicate-function = refl

abbrev deeper : Bytes
deeper = change access (λ f. record f { unit = record f.unit { max-type-depth = 129 } })

abbrev accepted : List Bytes → Bool
accepted files = elim (link files) [ | none ↦ false | some _ ↦ true ]

pub standalone : accepted [ no-globals ] ≡ true
standalone = refl

pub separate : accepted [ deeper ] ≡ true
separate = refl

pub mixed-depth : link [ deeper, app ] ≡ none
mixed-depth = refl

abbrev damaged : Bytes
damaged = change app (λ f. record f { unit = record f.unit {
    functions = elim f.unit.functions [
      | [] ↦ []
      | r ∷ rs ↦ record r { body = [ 255 ] } ∷ rs
    ]
} })

pub framed : (decode-file damaged >>= λ _. some true) ≡ some true
framed = refl

pub unused-body : resolve [ damaged ] 753378302613800942 ≡ none
unused-body = refl
`)
})

test('Read the allocator and the host ID from the same seven MIR files as the generator', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'MIR libraries '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    identity()
    const files = mirFiles()
    const order = read(join(stage, 'SHA256SUMS'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => line.split('  ')[1])
        .filter((name) => name.endsWith('.rtm'))
    assert.deepEqual(
        files.map((file) => basename(file)),
        order
    )
    compile(Buffer.from('fn main() -> u8 { 20 + 22 }\n'), 'app', dir)
    const app = read(join(dir, 'app.rtm'))
    const inputs = libraries()
    const check = (term, claim) => {
        if (claim) verifyTerm(claim, undefined, { kit: term })
        else verifyTerm(term, undefined, { stepLimit: 500_000_000 })
    }
    const original = libraryCheck(app, inputs, 'credit')
    const expected = libraryClaim(app, inputs, 'credit')
    check(original, expected)

    // Both orders build a registry. Only one matches what the caller supplied.
    const reversed = libraries(files.toReversed())
    assert.notEqual(inputs, reversed)
    const reordered = libraryCheck(app, reversed, 'credit')
    check(reordered)
    assert.throws(() => check(reordered, expected), /TypeMismatch.*verified/)
    assert.throws(() => check(libraryCheck(app, inputs, 'u8-entry'), expected), /TypeMismatch.*verified/)

    // Ask for a real function in os.rtm as the host ID. A lookup confined
    // to the application would incorrectly leave this ID available.
    const os = read(join(stage, 'os.rtm'))
    assert.ok(os[58] > 0)
    const first = os.readBigUInt64LE(os[58] === 255 ? 63 : 59)
    const occupied = original.replaceAll('(some foreign-id)', '(some ' + first + ')')
    assert.notEqual(occupied, original)
    assert.throws(() => check(occupied), /TypeMismatch.*installed/)

    const heap = read(join(stage, 'heap.rtm'))
    const label = Buffer.from('heap::alloc::Heap')
    let at
    const row = unit(heap, (id, name) => {
        if (!name.equals(label)) return
        assert.equal(at, undefined)
        assert.equal(id, 835500057014249681n)
        at = name.byteOffset - heap.byteOffset
    })
    assert.ok(at > 58)
    const body = at + label.length + 4
    assert.equal(heap.readUInt32LE(body - 4), 22)
    for (const byte of [7, at, body + 2]) {
        const other = Buffer.from(heap)
        other[byte] ^= 1
        const changed = inputs.replace(row, unit(other))
        assert.notEqual(changed, inputs)
        const issue = byte === 7 ? /ExpectedRecord.*installed.*Ready/ : /TypeMismatch.*installed/
        assert.throws(() => check(libraryCheck(app, changed, 'credit')), issue)
    }
})

test('Reject an overlap between unused library statics after a successful link', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'MIR statics '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    identity()
    const source = 'static A: u8 = 5;\nstatic B: u32 = 37;\nfn main() -> u8 { A + (B as u8) }\n'
    compile(Buffer.from(source), 'app', dir)
    const statics = readTables(read(join(dir, 'app.rtm'))).declarations.rows
    const a = statics.find((row) => row.readBigUInt64LE() === 4674288090374316261n)
    const b = statics.find((row) => row.readBigUInt64LE() === 4677665790095612778n)
    assert.ok(a && b)
    const heap = readTables(read(join(stage, 'heap.rtm')))
    const allocator = heap.declarations.rows.find((row) => row.readBigUInt64LE() === 835500057014249681n)
    assert.ok(allocator)
    compile(Buffer.from('fn main() -> u8 { 42 }\n'), 'app', dir)
    const app = read(join(dir, 'app.rtm'))
    const empty = read(join(stage, 'access.rtm'))
    const single = (row) => Buffer.concat([empty.subarray(0, 58), Buffer.of(0, 1), row, Buffer.alloc(9)])
    const packageFor = (other) => {
        const files = [single(a), empty, empty, empty, empty, single(allocator), single(other)]
        let proof = linkProof(app, files, 'u8-entry')
        for (const i of [0, 5, 6]) {
            const file = files[i]
            const raw = unit(file)
            const fresh = raw.replace(
                'trailer = ' + list(file.subarray(-9)),
                'trailer = 0 ∷ checksum ' + list(file.subarray(58, -8))
            )
            assert.notEqual(fresh, raw)
            proof = proof.replace(raw, fresh)
        }
        return 'from RattleWasmOutput.MirFile use checksum\n' + proof
    }
    const start = (proof) =>
        verifyTerm(`from RattleWasmOutput.MirBoot use Ready
${proof}
pub booted : Ready application inputs
booted = λ _. (refl, refl)
`)
    start(packageFor(b))

    // Two different IDs share a slot. Keep the table keys and the
    // declaration bodies in agreement so the loader has to reject it.
    const other = Buffer.from(b)
    const id = a.readBigUInt64LE() + (1n << 24n)
    const body = 13 + b[8]
    assert.equal(b[body], 3)
    assert.equal(b.readBigUInt64LE(body + 1), b.readBigUInt64LE())
    other.writeBigUInt64LE(id)
    other.writeBigUInt64LE(id, body + 1)
    const overlap = packageFor(other)
    verifyTerm(overlap)
    assert.throws(() => start(overlap), /TypeMismatch.*booted/)
})

test('Apply the registry proof to a complete link with functions and declarations', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'MIR link '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    identity()
    compile(Buffer.from('fn main() -> u8 { 20 + 22 }\n'), 'app', dir)
    const app = read(join(dir, 'app.rtm'))
    const os = readTables(read(join(stage, 'os.rtm')))
    const helper = os.functions.rows.reduce((a, b) => (a.length < b.length ? a : b))
    const empty = read(join(stage, 'access.rtm'))
    const global = read(join(stage, 'global.rtm'))
    const heap = readTables(read(join(stage, 'heap.rtm')))
    const allocator = heap.declarations.rows.find((row) => row.readBigUInt64LE() === 835500057014249681n)
    assert.ok(allocator)

    // Keep this instance small enough for the kernel to unfold both readers.
    // The full archive exercises the registry in the preceding test.
    const term = `
from Prim.Native.Nat use ◌-◌
from RattleWasmOutput.CounterLinks use Library
from RattleWasmOutput.Deposit use foreign-id
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.MirExpanded use wire
from RattleWasmOutput.MirFile use decode-file, encode-file
from RattleWasmOutput.MirUnpack use row
from RattleWasmOutput.MirInstalled use Certified, Bound, certify
from RattleWasmOutput.MirLink use Image, link
from RattleWasmOutput.MirStartup use heap
from native.List use take, drop, length
from std.List use List, [], ◌∷◌, ◌++◌
from std.Option use Option, some, none
from std.Path use refl, ◌≡◌

abbrev app : Bytes
app = ${list(app)}

abbrev empty : Library
empty = ${unit(empty)}

abbrev helper : Bytes
helper = elim (decode-file app) [
  | none ↦ []
  | some f ↦ encode-file (record f { unit = record f.unit {
        functions = [ row ${packed(helper)} ]; declarations = []; foreign = []
    } })
]

abbrev os : Library
os = record {
    header = take 58 app; function-count = [ 1 ]; functions = [ ${packed(helper)} ];
    declaration-count = [ 0 ]; declarations = [];
    trailer = drop (length helper - 9) helper
}

abbrev small : Library
small = record {
    header = take 58 app; function-count = [ 0 ]; functions = [];
    declaration-count = [ 1 ]; declarations = [ ${packed(allocator)} ];
    trailer = drop (length (heap app) - 9) (heap app)
}

abbrev inputs : List Library
inputs = [ empty, os, empty, ${unit(global)}, empty, small, empty ]

pub bytes : wire inputs app ≡
    [ ${list(empty)}, helper, ${list(empty)}, ${list(global)},
      ${list(empty)}, heap app, ${list(empty)}, app ]
bytes = refl

abbrev proof : Certified app inputs (some foreign-id)
proof = certify app inputs (some foreign-id) ((refl, refl), (refl, refl), refl)

abbrev Accepted : Option Image → Type 0
Accepted none = ⊥
Accepted (some _) = Unit {0}

pub record Linked : Type 0 where
  pub image : Image
  pub read : link (wire inputs app) ≡ some image
  pub result : Bound app inputs (some foreign-id) proof.installed image

combine : (out : Option Image) → link (wire inputs app) ≡ out → Accepted out → Linked
combine none _ bad = absurd bad
combine (some i) h _ = record { image = i; read = h; result = proof.program i h }

pub linked : Linked
linked = combine (link (wire inputs app)) refl tt
`
    verifyTerm(term)
    const moved = term.replace('empty, small, empty ]', 'small, empty, empty ]')
    assert.notEqual(moved, term)
    assert.throws(() => verifyTerm(moved), /TypeMismatch.*bytes/)
})

test('Reject a broken file or an empty body in a library the entry never calls', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'MIR package '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    identity()
    compile(Buffer.from('fn main() -> u8 { 42 }\n'), 'app', dir)
    const app = read(join(dir, 'app.rtm'))
    const empty = read(join(stage, 'access.rtm'))
    const files = mirFiles().map((file) => (/^(core|std)\.rtm$/.test(basename(file)) ? empty : read(file)))
    const check = (term) => verifyTerm(term, undefined, { stepLimit: 500_000_000 })
    check(linkProof(app, files, 'u8-entry'))

    const os = Buffer.from(files[1])
    os[os.length - 1] ^= 1
    assert.throws(() => check(linkProof(app, files.with(1, os), 'u8-entry')), /TypeMismatch.*checksum1/)

    for (const [i, table] of [
        [1, 'functions'],
        [3, 'declarations']
    ]) {
        const original = files[i]
        const row = readTables(original)[table].rows[0]
        const start = row.byteOffset - original.byteOffset
        assert.ok(row[8] < 255)
        const size = start + 9 + row[8]
        assert.ok(original.readUInt32LE(size) > 0)

        // Remove the first body and have AnTT recompute the compiler's
        // checksum. Only the payload reader can rule out this input.
        const bad = Buffer.concat([
            original.subarray(0, size),
            Buffer.alloc(4),
            original.subarray(start + row.length)
        ])
        const physical = unit(bad)
        const fresh = physical.replace(
            'trailer = ' + list(bad.subarray(-9)),
            'trailer = 0 ∷ checksum ' + list(bad.subarray(58, -8))
        )
        assert.notEqual(fresh, physical)
        const proof = linkProof(app, files.with(i, bad), 'u8-entry')
        const updated = proof.replace(physical, fresh)
        assert.notEqual(updated, proof)
        assert.throws(
            () => check('from RattleWasmOutput.MirFile use checksum\n' + updated),
            (error) => {
                assert.match(error.message, new RegExp('TypeMismatch.*typed' + i))
                assert.doesNotMatch(error.message, /TypeMismatch.*(?:format|checksum)/)
                return true
            }
        )
    }
})
