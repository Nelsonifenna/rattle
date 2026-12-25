import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, sha } from '../driver.mjs'
import { execute } from '../host.mjs'
import { list } from '../proofs/deposit.mjs'
import { installedLibraries, unit } from '../proofs/libraries.mjs'
import { bodies, checkEntry, obligation, verifyApplication, verifyTerm } from '../proofs/entry.mjs'

function declarationIn(bytes, name) {
    let source
    const library = unit(bytes, (id, label) => {
        if (label.toString() !== name) return
        assert.equal(source, undefined, 'Duplicate MIR declaration ' + name)
        source = { id, label }
    })
    assert.ok(source, 'Missing MIR declaration ' + name)
    return { library, ...source }
}

function project(t, expression) {
    const dir = mkdtempSync(join(tmpdir(), 'entry test '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const bundle = join(dir, '.rattle-wasm')
    mkdirSync(bundle)
    const source = Buffer.from('fn main() -> u8 { ' + expression + ' }\n')
    writeFileSync(join(dir, 'main.rt'), source)
    const report = build(source, bundle)
    return { dir, bundle, report, source }
}

for (const [expression, n] of [
    ['0', 0],
    ['64', 64],
    ['20 + 22', 42],
    ['128 + 127', 255]
]) {
    test('Check the emitted entry for ' + expression, async (t) => {
        const { dir, report } = project(t, expression)
        const result = await checkEntry(dir)
        assert.equal(result.module, report.module)
        assert.equal(result.result, n)
        assert.equal(result.proof, 'unchecked')
    })
}

test('Reject a different return value even with a matching digest', async (t) => {
    const { dir, bundle, report, source } = project(t, '42')
    const file = join(bundle, 'program.wasm')
    const bytes = readFileSync(file)
    const [, body] = bodies(bytes)
    assert.equal(body[12], 42)
    body[12] = 43
    const result = await execute(bytes, report.limits)
    assert.equal(result.reason, 'return')
    assert.equal(result.code, 43)
    assert.throws(
        () => verifyTerm(obligation([42], bytes, readFileSync(join(bundle, 'program.rtm')), source)),
        /expected type .Checked .*43/
    )
    writeFileSync(file, bytes)
    writeFileSync(join(bundle, 'build.json'), JSON.stringify({ ...report, module: sha(bytes) }))
    await assert.rejects(checkEntry(dir), /Module differs from fresh translation/)
})

test('Reject a changed MIR and a sum outside the proof scope', async (t) => {
    const { dir, bundle } = project(t, '63')
    writeFileSync(join(bundle, 'program.rtm'), 'changed')
    await assert.rejects(checkEntry(dir), /MIR/)
    assert.throws(() => obligation([255, 1], readFileSync(join(bundle, 'program.wasm'))), /overflows/)
})

test('Reject a different export even when both entry bodies still match', (t) => {
    const { bundle, source } = project(t, '42')
    const bytes = readFileSync(join(bundle, 'program.wasm'))
    const name = Buffer.from('rattle_map')
    const index = bytes.indexOf(name) + name.length + 1
    assert.equal(bytes[index], 3)
    bytes[index] = 4
    assert.ok(WebAssembly.validate(bytes))
    const term = obligation([42], bytes, readFileSync(join(bundle, 'program.rtm')), source)
    assert.throws(() => verifyTerm(term), /TypeMismatch|expected type/)
})

test('Reject a different MIR machine result with the original entry and module', (t) => {
    const { bundle, source } = project(t, '20 + 22')
    const bytes = readFileSync(join(bundle, 'program.wasm'))
    const term = obligation([20, 22], bytes, readFileSync(join(bundle, 'program.rtm')), source)
    const claim = (n) => `
from RattleMachine.Machine use MayEnd, returned
from RattleLanguage.Value use Value
from RattleLanguage.Syntax use u8
from RattleIntegers.Integer use pos
from RattleWasmOutput.Trace use program, entry as main-call
${term}
pub machine-result : MayEnd (program (sum-rhs 20 22)) main-call (returned (Value.int u8 (pos ${n}))) []
machine-result = linked.1
`
    verifyTerm(claim(42))
    assert.throws(() => verifyTerm(claim(43)), /TypeMismatch.*machine-result/)
})

test('Require the same result and store for every Core invocation', (t) => {
    const { bundle, source } = project(t, '20 + 22')
    const module = readFileSync(join(bundle, 'program.wasm'))
    const mir = readFileSync(join(bundle, 'program.rtm'))
    const term = obligation([20, 22], module, mir, source)
    const claim = (result, last, expectedStore = 'st') => `
from RattleWasmOutput.Must use Safety, Returns, store-of, initial
from RattleWasm.Machine use Store, Run, Config
from RattleWasmOutput.Layout use project
from RattleWasm.Module use Module, Code
from RattleWasm.Typing use Signature
from std.Path use ◌≡◌
${term}
pub prefixes : Safety ${result} (addition [ 20 ] [ 22 ])
prefixes = linked.5

pub all-results : Returns ${last} (addition [ 20 ] [ 22 ])
all-results = linked.6

pub memory : (m : Module) (t : ℕ → Signature) (c : ℕ → Code) (st : Store) (k : ℕ) (x : Config) →
    Run (project m t c (addition [ 20 ] [ 22 ])) k (initial st) x →
    store-of x ≡ ${expectedStore}
memory m t c st k x run = (linked.5 m t c st k x run).1
`
    verifyTerm(claim(42, 42))
    assert.throws(() => verifyTerm(claim(43, 42)), /TypeMismatch.*prefixes/)
    assert.throws(() => verifyTerm(claim(42, 43)), /TypeMismatch.*all-results/)
    assert.throws(() => verifyTerm(claim(42, 42, 'record st { memory = [] }')), /TypeMismatch.*memory/)
    // A thirteenth prediction would require a successor of a finished state.
    const extra = term.replace('covered : Coverage 12', 'covered : Coverage 13')
    assert.notEqual(extra, term)
    assert.throws(() => verifyTerm(extra), /TypeMismatch.*covered/)
})

test('Reject a changed MIR summand with the original module', (t) => {
    const { bundle, source } = project(t, '20 + 22')
    const mir = readFileSync(join(bundle, 'program.rtm'))
    assert.equal(mir[118], 20)
    mir[118] = 21
    const term = obligation([20, 22], readFileSync(join(bundle, 'program.wasm')), mir, source)
    assert.throws(() => verifyTerm(term), /TypeMismatch.*packed/)
})

test('Resolve main by ID across the entire MIR table', (t) => {
    const { bundle, source } = project(t, '20 + 22')
    const mir = readFileSync(join(bundle, 'program.rtm'))
    const wasm = readFileSync(join(bundle, 'program.wasm'))
    const check = (bytes) => verifyTerm(obligation([20, 22], wasm, bytes, source))
    const main = mir.subarray(59, 140)
    const allocator = mir.subarray(140, 308)
    assert.equal(main.readBigUInt64LE(), 12930405624297993497n)
    assert.equal(allocator.readBigUInt64LE(), 753638104249797872n)
    // The lookup follows the ID when the table moves. The old checksum belongs to the old order.
    const moved = Buffer.concat([mir.subarray(0, 59), allocator, main, mir.subarray(308)])
    assert.throws(() => check(moved), /TypeMismatch.*lowering/)
    const reordered = obligation([20, 22], wasm, moved, source).replace(
        list(moved),
        `(${list(moved.subarray(0, -8))} ++ checksum ${list(moved.subarray(58, -8))})`
    )
    verifyTerm('from RattleWasmOutput.MirFile use checksum\n' + reordered)
    const duplicate = Buffer.from(mir)
    main.copy(duplicate, 140, 0, 8)
    assert.throws(() => check(duplicate), /TypeMismatch.*packed/)
    const oversized = Buffer.from(mir)
    oversized.writeUInt32LE(0xffffffff, 77)
    assert.throws(() => check(oversized), /TypeMismatch.*packed/)
    assert.throws(() => check(mir.subarray(0, -1)), /TypeMismatch.*packed/)
    assert.throws(() => check(Buffer.alloc(2049)), /MIR file size/)
})

test('Read the exported function and memory bounds from WASM sections', (t) => {
    const { bundle, source } = project(t, '42')
    const mir = readFileSync(join(bundle, 'program.rtm'))
    const wasm = readFileSync(join(bundle, 'program.wasm'))
    const redirect = Buffer.from(wasm)
    const start = wasm.indexOf('_start') + 7
    assert.equal(wasm[start], 13)
    redirect[start] = 14
    const smaller = Buffer.from(wasm)
    const memory = wasm.indexOf(Buffer.from([5, 6, 1, 1, 130, 1, 128, 32]))
    assert.ok(memory > 0)
    smaller[memory + 7] = 31
    const table = Buffer.from(wasm)
    assert.deepEqual([...table.subarray(memory - 6, memory)], [4, 4, 1, 112, 0, 1])
    table[memory - 1] = 2
    const stack = Buffer.from(wasm)
    const init = wasm.indexOf(Buffer.from([127, 1, 65, 128, 128, 132, 4, 11]))
    assert.ok(init > 0)
    stack[init + 3] = 129
    const signed = Buffer.from(wasm)
    signed[init + 6] = 68
    // Inject each edit after the JS reader so the kernel must reject it independently.
    const original = obligation([42], wasm, mir, source)
    for (const changed of [redirect, smaller, table, stack, signed]) {
        assert.ok(WebAssembly.validate(changed))
        const term = original.replace(list(wasm), list(changed))
        assert.notEqual(term, original)
        assert.throws(() => verifyTerm(term), /TypeMismatch.*decoded/)
    }
})

test('Check operands against the original source even when the sum is unchanged', (t) => {
    const { bundle, source } = project(t, '20 + 22')
    const wasm = readFileSync(join(bundle, 'program.wasm'))
    const mir = readFileSync(join(bundle, 'program.rtm'))
    const check = (text) => verifyTerm(obligation([20, 22], wasm, mir, Buffer.from(text)))
    check(' fn\tmain ( ) ->u8{20+22}\r\n')
    for (const edit of ['21 + 21', '42', '020 + 22', '20 + 22 + 0']) {
        assert.throws(() => check(source.toString().replace('20 + 22', edit)), /TypeMismatch.*parsed/)
    }
})

test('Require the final theorem for the exact source, MIR, module and result', (t) => {
    const { bundle, source } = project(t, '42')
    const wasm = readFileSync(join(bundle, 'program.wasm'))
    const mir = readFileSync(join(bundle, 'program.rtm'))
    const term = obligation([42], wasm, mir, source)
    const omitted = term.replace('translation lowering', 'translation decoded-unit')
    assert.notEqual(omitted, term)
    assert.throws(() => verifyTerm(omitted), /TypeMismatch.*certificate/)
    const missingLookup = term.replace('parsed decoded-unit', 'parsed')
    assert.notEqual(missingLookup, term)
    assert.throws(() => verifyTerm(missingLookup), /TypeMismatch.*lowering/)
    const isolated = term.replace('linked, simulated, application', 'linked, simulated')
    assert.notEqual(isolated, term)
    assert.throws(() => verifyTerm(isolated), /TypeMismatch.*translation/)
    const noStart = term.replace('(startup mir-bytes none (tt, λ _. refl))', '')
    assert.notEqual(noStart, term)
    assert.throws(() => verifyTerm(noStart), /TypeMismatch.*certificate/)
    const noProjection = term.replace('((refl, refl, refl), refl)', '((refl, refl, refl), tt)')
    assert.notEqual(noProjection, term)
    assert.throws(() => verifyTerm(noProjection), /TypeMismatch.*certificate/)
    const incomplete = term.slice(0, term.indexOf('pub certificate :'))
    verifyTerm(incomplete)
    assert.throws(() => verifyApplication(incomplete, source, mir, wasm, 42), /certificate/)
    const axiom = incomplete + 'axiom ' + term.slice(term.indexOf('pub certificate :')).split('\n')[0] + '\n'
    assert.throws(() => verifyApplication(axiom, source, mir, wasm, 42), /AxiomNotAccepted/)
    const otherSource = Buffer.concat([source, Buffer.from(' ')])
    const otherMir = Buffer.from(mir)
    otherMir[otherMir.length - 1] ^= 1
    const otherModule = Buffer.from(wasm)
    otherModule[otherModule.length - 1] ^= 1
    for (const files of [
        [otherSource, mir, wasm, 42],
        [source, otherMir, wasm, 42],
        [source, mir, otherModule, 42],
        [source, mir, wasm, 43],
        [source, mir, wasm, 42, []]
    ]) {
        assert.throws(() => verifyApplication(term, ...files), /TypeMismatch.*checked/)
    }
})

test('Reject a library proof for another application with the same result', (t) => {
    const { source, bundle } = project(t, '20 + 22')
    const mir = readFileSync(join(bundle, 'program.rtm'))
    const wasm = readFileSync(join(bundle, 'program.wasm'))
    const other = readFileSync(join(project(t, '42').bundle, 'program.rtm'))
    assert.notDeepEqual(mir, other)
    const kit = installedLibraries(other, 'u8-entry')
    const term = obligation([20, 22], wasm, mir, source)
    assert.throws(
        () => verifyApplication(term, source, mir, wasm, 42, undefined, undefined, kit),
        /TypeMismatch.*linked/
    )
})

test('Start the sum with the declared heap object and keep it through the last live prefix', (t) => {
    const { bundle, source } = project(t, '20 + 22')
    const mir = readFileSync(join(bundle, 'program.rtm'))
    const wasm = readFileSync(join(bundle, 'program.wasm'))
    const term = obligation([20, 22], wasm, mir, source)
    const stage = process.env.RATTLE_WASM_STAGE || join(import.meta.dirname, '../stage')
    const heap = declarationIn(readFileSync(join(stage, 'heap.rtm')), 'heap::alloc::Heap')
    const global = readFileSync(join(stage, 'global.rtm'))
    // Only the heap type is needed to initialize this application's one static.
    // Keep an unrelated unit after the application to exercise both sides of the lookup.
    const check = `
from RattleDenotation.Program use Program, no_foreign_code
from RattleLanguage.Target use x86_64
from RattleMachine.Statics use Placement, initial_memory
from RattleMemory.Memory use Memory
from RattleMemory.Result use Result, done, impossible
from RattleWasmOutput.CounterLinks use declared
from RattleWasmOutput.EntrySimulation use Simulates
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.MirInitial use Loaded
from RattleWasmOutput.MirStartup use heap-type, heap
from RattleWasmOutput.MirLink use Environment, Image, program, link
from RattleWasmOutput.Trace use placement
from native.List use length
from std.Option use some, none
from std.Path use ◌≡◌
from std.Bool use true

${term}

pub original : declared 128 ${heap.library} heap-type.id heap-type.body ≡ true
original = refl

pub name : heap-type.name ≡ ${list(heap.label)}
name = refl

pub identifier : heap-type.id ≡ ${heap.id}
identifier = refl

abbrev global : Bytes
global = ${list(global)}

abbrev env : Environment
env = record { target = x86_64; any-trait = 0; system-calls = λ _. none; foreign = no_foreign_code }

abbrev image : Image
image = elim (link [ heap mir-bytes, mir-bytes, global ]) [
  | some i ↦ i
  | none ↦ lowering.3.image
]

pub combined : link [ heap mir-bytes, mir-bytes, global ] ≡ some image
combined = refl

abbrev app : Program
app = program env image

abbrev location : Placement x86_64
location = record placement { of_static = λ _. 4096 }

abbrev contents : Result Memory → Memory
contents (done ram) = ram
contents _ = []

abbrev memory : Memory
memory = contents (initial_memory app location)

pub count : length memory ≡ 1
count = refl

pub rejected : initial_memory app placement ≡ impossible
rejected = refl

abbrev loaded : Loaded app
loaded = record { placement = location; memory = memory; ready = refl }

pub transferred : Simulates app loaded 42 (addition [ 20 ] [ 22 ])
transferred = translation.4 env [ heap mir-bytes ] [ global ] image combined refl loaded
`
    verifyTerm(check)
    const empty = check.replace('memory = memory; ready', 'memory = []; ready')
    assert.notEqual(empty, check)
    assert.throws(() => verifyTerm(empty), /TypeMismatch.*loaded/)
})

test('Extract concrete Simulation rules, match, lifting and trace refinement from EntryEvidence', (t) => {
    const { bundle, source } = project(t, '20 + 22')
    const wasm = readFileSync(join(bundle, 'program.wasm'))
    const mir = readFileSync(join(bundle, 'program.rtm'))
    const term = obligation([20, 22], wasm, mir, source)
    const claim = (result) => `
from Prim.Native.Nat use ℕ, suc
from RattleMachine.Machine use MayEnd, returned
from RattleLanguage.Value use Value
from RattleLanguage.Syntax use u8
from RattleIntegers.Integer use pos
from RattleWasm.Machine use Config, Store, Run as CoreRun, Step as CoreStep, finished
from RattleWasm.Module use Module, Code
from RattleWasm.Typing use Signature
from RattleWasmOutput.Layout use project
from RattleWasmOutput.Must use initial
from RattleWasmOutput.Trace use program, entry as main-call
from RattleWasmOutput.StructuredSource use entry-sfunc, lower-func
from RattleWasmOutput.Entry use mir as entry-mir
from RattleWasmOutput.EntrySimulation use
    EntryRules, EntryMatch, entry-ending, entry-no-divergence, empty
from std.Path use ◌≡◌
${term}
pub lowered-entry : lower-func (entry-sfunc (sum-rhs 20 22)) ≡ entry-mir (sum-rhs 20 22)
lowered-entry = lowering.2.0

pub sim-rules : (m : Module) (t : ℕ → Signature) (c : ℕ → Code) (st : Store)
    → EntryRules (program (sum-rhs 20 22)) (empty (sum-rhs 20 22)) ${result} (addition [ 20 ] [ 22 ]) m t c st (translation.3 m t c st).0
sim-rules m t c st = (translation.3 m t c st).3

pub sim-match : (m : Module) (t : ℕ → Signature) (c : ℕ → Code) (st : Store)
    → EntryMatch (program (sum-rhs 20 22)) (empty (sum-rhs 20 22)) ${result} (addition [ 20 ] [ 22 ]) m t c st (translation.3 m t c st).0 (initial st)
sim-match m t c st = (translation.3 m t c st).4

pub sim-ending : (m : Module) (t : ℕ → Signature) (c : ℕ → Code) (st : Store) (k : ℕ)
    → CoreRun (project m t c (addition [ 20 ] [ 22 ])) k (initial st) (finished [ ${result} ] st)
    → MayEnd (program (sum-rhs 20 22)) main-call (returned (Value.int u8 (pos ${result}))) []
sim-ending m t c st k run =
    let s = translation.3 m t c st in
    entry-ending (program (sum-rhs 20 22)) (empty (sum-rhs 20 22)) ${result} (addition [ 20 ] [ 22 ]) m t c st s.0 s.1 s.2 k run

pub sim-finite : (m : Module) (t : ℕ → Signature) (c : ℕ → Code) (st : Store)
    → (path : ℕ → Config) → initial st ≡ path 0
    → ((i : ℕ) → CoreStep (project m t c (addition [ 20 ] [ 22 ])) (path i) (path (suc i))) → ⊥
sim-finite m t c st path start moves =
    let s = translation.3 m t c st in
    entry-no-divergence (program (sum-rhs 20 22)) (empty (sum-rhs 20 22)) ${result} (addition [ 20 ] [ 22 ]) m t c st s.0 s.1 path start moves
`
    verifyTerm(claim(42))
    assert.throws(() => verifyTerm(claim(43)), /TypeMismatch.*sim-rules/)
})

test('Read padded indices and stop at the first export with the requested name', () => {
    verifyTerm(`from RattleWasm.Binary use Unsigned
from RattleWasm.Module use function, memory
from RattleWasm.Machine use Exported
from RattleWasmOutput.CoreLookup use find, located
from RattleWasmOutput.IndexBytes use u32, decoded
from std.List use [], ◌∷◌
from std.Option use some, none
from std.Path use refl, ◌≡◌

pub padded : Unsigned 5 [ 144, 128, 128, 128, 0, 11 ] 16 [ 11 ]
padded = decoded _ _ _ refl

pub maximum : Unsigned 5 [ 255, 255, 255, 255, 15, 33 ] 4294967295 [ 33 ]
maximum = decoded _ _ _ refl

pub overflow : u32 [ 128, 128, 128, 128, 16 ] ≡ none
overflow = refl

pub sixth : u32 [ 128, 128, 128, 128, 128, 0 ] ≡ none
sixth = refl

pub truncated : u32 [ 128 ] ≡ none
truncated = refl

pub invalid : u32 [ 256, 1 ] ≡ none
invalid = refl

pub clash : find [ record { name = [ 97 ]; target = memory },
    record { name = [ 97 ]; target = function 128 } ] [ 97 ] ≡ none
clash = refl

pub visible : Exported [ record { name = [ 97 ]; target = memory },
    record { name = [ 98 ]; target = function 128 } ] [ 98 ] 128
visible = located _ _ _ refl
`)
})
