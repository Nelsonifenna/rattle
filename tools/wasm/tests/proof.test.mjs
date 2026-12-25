import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
    copyFileSync,
    mkdirSync,
    mkdtempSync,
    readFileSync as read,
    rmSync,
    writeFileSync as write
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build, sha } from '../driver.mjs'
import { certify } from '../proofs/certificate.mjs'
import { depositTerm, list, records } from '../proofs/deposit.mjs'
import { verifyApplication, verifyTerm } from '../proofs/entry.mjs'

test('Replay credit from source and reject independent changes', async (t) => {
    const project = mkdtempSync(join(tmpdir(), 'credit test '))
    t.after(() => rmSync(project, { recursive: true, force: true }))
    const bundle = join(project, '.rattle-wasm')
    mkdirSync(bundle)
    for (const name of ['main.rt', 'ffi.json'])
        copyFileSync(new URL('../examples/credit/' + name, import.meta.url), join(project, name))
    const source = read(join(project, 'main.rt'))
    const report = build(source, bundle, 'library')
    await assert.rejects(certify(project, true), /ENOENT.*certificate.json/)
    const result = await certify(project, false)
    assert.equal(result.scope, 'credit')
    assert.equal(result.proof, 'unchecked')
    assert.deepEqual(await certify(project, true), result)
    const certificate = join(bundle, 'certificate.json')
    const original = read(certificate)
    const changed = JSON.parse(original)
    assert.equal(changed.calls, 7)
    assert.match(changed.libraries, /^[0-9a-f]{64}$/)
    changed.contract.assumptions = []
    write(certificate, JSON.stringify(changed, null, 2) + '\n')
    await assert.rejects(certify(project, true), /Certificate differs/)
    write(certificate, original)
    const abi = join(project, 'ffi.json')
    const declarations = read(abi)
    write(abi, '{}')
    await assert.rejects(certify(project, true), /Changed credit ABI/)
    write(abi, declarations)
    const module = join(bundle, 'program.wasm')
    const bytes = read(module)
    const settlement = (balance) => `
from RattleWasmOutput.Deposit use commit
from std.Path use ◌≡◌
${depositTerm(bytes, read(join(bundle, 'program.rtm')), source)}
pub other-account : commit (λ _. 60) 7 100 8 ≡ ${balance}
other-account = (result.2 (λ _. 100) (λ _. 60) 7 40 omega omega omega omega [ 7 ] 100 case2.1).3 8 (λ same. omega)
`
    verifyTerm(settlement(60))
    assert.throws(() => verifyTerm(settlement(100)), /TypeMismatch.*other-account/)
    assert.equal(bytes[0x4c0], 0x7c)
    bytes[0x4c0] = 0x7d
    assert.ok(WebAssembly.validate(bytes))
    write(module, bytes)
    write(join(bundle, 'build.json'), JSON.stringify({ ...report, module: sha(bytes) }, null, 2) + '\n')
    await assert.rejects(certify(project, true), /Changed program.wasm/)
    const term = depositTerm(bytes, read(join(bundle, 'program.rtm')), source)
    assert.throws(() => verifyTerm(term), /TypeMismatch|type mismatch|expected/i)
    await assert.rejects(certify(project, false), /Changed program.wasm/)
    await assert.rejects(certify(project, true), /ENOENT.*certificate.json/)
})

test('Reject holes and unsupported source programs', async (t) => {
    assert.throws(
        () => verifyTerm('pub incomplete : Type 1\nincomplete = ?\n'),
        /hole|goal|unsolved|refused/i
    )
    const project = mkdtempSync(join(tmpdir(), 'unproved test '))
    t.after(() => rmSync(project, { recursive: true, force: true }))
    const bundle = join(project, '.rattle-wasm')
    mkdirSync(bundle)
    const source = read(new URL('./counter/main.rt', import.meta.url))
    write(join(project, 'main.rt'), source)
    build(source, bundle)
    const file = join(bundle, 'certificate.json')
    const stale = JSON.stringify({ scope: 'u8-entry', libraries: '0'.repeat(64) })
    write(file, stale)
    await assert.rejects(certify(project, true), /Expected a u8 literal/)
    assert.equal(read(file, 'utf8'), stale)
    await assert.rejects(certify(project, false), /Expected a u8 literal/)
    await assert.rejects(certify(project, true), /ENOENT.*certificate.json/)
})

test('Reject a different C symbol in the loaded MIR even with fresh checksums', (t) => {
    const source = read(new URL('../examples/credit/main.rt', import.meta.url))
    const project = mkdtempSync(join(tmpdir(), 'credit symbol '))
    t.after(() => rmSync(project, { recursive: true, force: true }))
    copyFileSync(new URL('../examples/credit/ffi.json', import.meta.url), join(project, 'ffi.json'))
    const out = join(project, '.rattle-wasm')
    mkdirSync(out)
    build(source, out, 'library')
    const mir = read(join(out, 'program.rtm'))
    const module = read(join(out, 'program.wasm'))

    // Keep the function ID, path, type and both executable bodies. Replace
    // the external name in the import record and renew both checksums.
    const marker = Buffer.from('app::limit\x00\x01\x05limit')
    const at = mir.indexOf(marker)
    assert.notEqual(at, -1)
    assert.equal(mir.lastIndexOf(marker), at)
    const start = at - 1
    const end = start + 39
    const rest = Buffer.from(mir.subarray(start, end))
    assert.equal(rest[marker.length], 't'.charCodeAt(0))
    rest[marker.length] = 's'.charCodeAt(0)
    const term = depositTerm(module, mir, source)
    const changed = `from RattleWasmOutput.MirFile use checksum
` + term.replace(
        'abbrev mir-bytes : List ℕ\nmir-bytes = ' + records(mir),
        `abbrev edited : List ℕ
edited = ${list(rest)}

abbrev payload : List ℕ
payload = ${list(mir.subarray(58, start))} ++ edited ++ checksum edited ++
    ${list(mir.subarray(end + 8, -8))}

abbrev mir-bytes : List ℕ
mir-bytes = ${list(mir.subarray(0, 58))} ++ payload ++ checksum payload`
    )
    assert.match(changed, /abbrev edited/)
    verifyTerm(changed.slice(0, changed.indexOf('pub certificate :')))
    assert.throws(() => verifyTerm(changed), /TypeMismatch.*certificate/)
})

test('Reject a different MIR balance even when the module is unchanged', () => {
    const bytes = read(new URL('../examples/credit/main.rt', import.meta.url))
    const project = mkdtempSync(join(tmpdir(), 'mir test '))
    try {
        copyFileSync(new URL('../examples/credit/ffi.json', import.meta.url), join(project, 'ffi.json'))
        const bundle = join(project, '.rattle-wasm')
        mkdirSync(bundle)
        build(bytes, bundle, 'library')
        const mir = read(join(bundle, 'program.rtm'))
        const module = read(join(bundle, 'program.wasm'))
        const term = depositTerm(module, mir, bytes)
        const omitted = term.replace('history-proof lowering', 'history-proof decoded-unit')
        assert.notEqual(omitted, term)
        assert.throws(() => verifyTerm(omitted), /TypeMismatch.*certificate/)
        const missingLookup = term.replace('parsed decoded-unit', 'parsed')
        assert.notEqual(missingLookup, term)
        assert.throws(() => verifyTerm(missingLookup), /TypeMismatch.*lowering/)
        const isolated = term.replace('instructions, simulated, application', 'instructions, simulated')
        assert.notEqual(isolated, term)
        assert.throws(() => verifyTerm(isolated), /TypeMismatch.*translation/)
        const otherSource = Buffer.concat([bytes, Buffer.from('\n')])
        const { credit } = JSON.parse(read(new URL('../proofs/contracts.json', import.meta.url)))
        const abi = JSON.parse(read(join(project, 'ffi.json')))
        const altered = structuredClone(abi)
        altered.imports[0].results = ['i32']
        const weaker = credit.assumptions.slice(0, -1)
        for (const [input, terms, declarations] of [
            [otherSource, credit.assumptions, abi],
            [bytes, weaker, abi],
            [bytes, credit.assumptions, altered],
            [bytes, credit.assumptions, { imports: abi.exports, exports: abi.imports }]
        ]) {
            assert.throws(
                () => verifyApplication(term, input, mir, module, undefined, terms, declarations),
                /TypeMismatch.*checked/
            )
        }
        const stops = (account, balance) => `
from RattleWasmOutput.Progress use begin, here, Stops, step
${term}
pub stops : Stops (step (λ _. 100)) (begin (λ _. 100) 7 60 50) [ ${account} ] ${balance}
unfolding policy dec_lt dec_le
stops = ((translation.7 (λ _. 100) (λ _. 60) 7 50 omega omega omega omega).0 _ here).0
`
        verifyTerm(stops(7, 60))
        assert.throws(() => verifyTerm(stops(8, 60)), /TypeMismatch.*stops/)
        assert.throws(() => verifyTerm(stops(7, 110)), /TypeMismatch.*stops/)
        const changedSource = Buffer.from(bytes.toString().replace('ceiling - balance', 'ceiling - amount'))
        assert.throws(() => verifyTerm(depositTerm(module, mir, changedSource)), /TypeMismatch.*parsed/)
        // Keep the module valid so each edit reaches the instruction reader.
        for (const [offset, before, after] of [
            [0x451, 127, 126], // Declare two unused i64 locals in place of i32.
            [0x479, 1, 0], // Leave the if arm one label earlier.
            [0x486, 6, 5], // Report a lossy cast if the subtraction overflows.
            [0x48f, 125, 124], // Add the balance when computing the remaining room.
            [0x4af, 127, 126], // Use u64::MAX - 1 in the addition guard.
            [0x4d5, 3, 4] // Call map_pages, which has the same signature as the limit import.
        ]) {
            const edited = Buffer.from(module)
            assert.equal(edited[offset], before)
            edited[offset] = after
            assert.ok(WebAssembly.validate(edited))
            assert.throws(() => verifyTerm(depositTerm(edited, mir, bytes)), /TypeMismatch.*instructions/)
        }
        const renamed = Buffer.from(module)
        const symbol = renamed.indexOf('app::limit')
        assert.ok(symbol > 0)
        renamed[symbol] ^= 1
        assert.ok(WebAssembly.validate(renamed))
        assert.throws(() => verifyTerm(depositTerm(renamed, mir, bytes)), /TypeMismatch.*decoded/)
        assert.equal(mir.readBigUInt64LE(109), 8658350487742529434n)
        mir[109] ^= 1
        assert.throws(() => verifyTerm(depositTerm(module, mir, bytes)), /TypeMismatch.*packed/)
        const names = read(join(bundle, 'program.rtm'))
        const adapter = names.indexOf('app::limit::adapter')
        assert.ok(adapter > 0)
        names[adapter] ^= 1
        assert.throws(() => verifyTerm(depositTerm(module, names, bytes)), /TypeMismatch.*packed/)
        const changed = term.replace('Trace 7 60 50 100 60', 'Trace 7 60 50 100 110')
        assert.notEqual(changed, term)
        assert.throws(() => verifyTerm(changed), /case1/)
    } finally {
        rmSync(project, { recursive: true, force: true })
    }
})

test('Carry a committed balance through a refusal and a deposit to another account', (t) => {
    const project = mkdtempSync(join(tmpdir(), 'history test '))
    t.after(() => rmSync(project, { recursive: true, force: true }))
    copyFileSync(new URL('../examples/credit/ffi.json', import.meta.url), join(project, 'ffi.json'))
    const source = read(new URL('../examples/credit/main.rt', import.meta.url))
    const bundle = join(project, '.rattle-wasm')
    mkdirSync(bundle)
    build(source, bundle, 'library')
    const term = depositTerm(read(join(bundle, 'program.wasm')), read(join(bundle, 'program.rtm')), source)
    const trace = (results) => `
from RattleWasmOutput.History use History, after, request, empty
from std.Path use ◌≡◌
from RattleWasmOutput.Deposit use Bound
from native.Bool use eqb
from std.Bool use Bool, cond, true, false
${term}
abbrev cap : ℕ → ℕ
cap a = cond (eqb a 7) 100 0
bounded : (b : Bool) → Bound (cond b 100 0)
bounded true = omega
bounded false = omega
abbrev requests : List (ℕ × ℕ)
requests = [ (7, 60), (7, 50), (7, 40), (8, 1) ]
pub deposits : History cap module-bytes (λ _. 0) requests [ ${results} ] (after cap (λ _. 0) requests)
unfolding policy dec_lt dec_le
deposits = history-proof cap (λ a _. bounded (eqb a 7)) (λ _. 0) (λ a h. omega) requests
    (request omega omega (request omega omega (request omega omega (request omega omega empty))))
pub balances : (after cap (λ _. 0) requests 7 ≡ 100) × (after cap (λ _. 0) requests 8 ≡ 0)
unfolding policy dec_lt dec_le
balances = (refl, refl)
`
    verifyTerm(trace('60, 60, 100, 0'))
    assert.throws(() => verifyTerm(trace('60, 60, 40, 0')), /TypeMismatch.*deposits/)
    assert.throws(() => verifyTerm(trace('60, 60, 100, 100')), /TypeMismatch.*deposits/)
})

test('Extract concrete Simulation rules, match, termination and subsystem lemmas from CreditEvidence', (t) => {
    const project = mkdtempSync(join(tmpdir(), 'credit sim '))
    t.after(() => rmSync(project, { recursive: true, force: true }))
    copyFileSync(new URL('../examples/credit/ffi.json', import.meta.url), join(project, 'ffi.json'))
    const source = read(new URL('../examples/credit/main.rt', import.meta.url))
    const bundle = join(project, '.rattle-wasm')
    mkdirSync(bundle)
    build(source, bundle, 'library')
    const term = depositTerm(read(join(bundle, 'program.wasm')), read(join(bundle, 'program.rtm')), source)
    const claim = (committed) => `
from RattleWasmOutput.Deposit use commit, mir as credit-mir, wrapper as limit-wrapper, inputs as credit-inputs, program
from RattleWasmOutput.MirStartup use heap, target, Startup, Host
from RattleWasmOutput.MirLink use resolve
from RattleWasmOutput.MirFile use decode-file, encode-file
from native.List use length
from std.Option use none
from RattleWasmOutput.Entry use mir as entry-mir, sum-rhs, source as entry-source
from RattleWasmOutput.Packed use payload as packed-payload
from RattleWasmOutput.MirDecoder use encode-function, matches-credit, matches-wrapper, matches-entry-sum
from RattleWasmOutput.StructuredSource use
    eval-func, lower-func, credit-sfunc, credit-body, loop-sfunc, loop-corresponds
from RattleWasmOutput.Source use credit-tree
from RattleWasmOutput.MemorySimulation use abort-kind-of, abort-code-of, abort-roundtrip
from RattleWasmOutput.ConcurrencySimulation use EntryIndexCheck, entry-ok, entry-trap
from RattleWasmOutput.WasiSimulation use write-return, wasi-ok, short-write-two-of-three
from RattleWasmOutput.FfiSimulation use CallbackTable, CallbackValid, null-callback-rejected
from RattleDenotation.Denotation use run_function
from RattleIntegers.Integer use pos
from RattleLanguage.Syntax use AbortKind
from RattleLanguage.Value use Value
from RattleWasm.Module use Module
from RattleWasm.Typing use Signature
from std.Option use some
from std.Path use ◌≡◌
${term}
abbrev first : Startup mir-bytes (some foreign-id)
first = startup mir-bytes (some foreign-id) (refl, λ _. refl)

abbrev host : Host
host = (program (λ _. 100)).foreign

pub statics : length (first.loaded host).memory ≡ 3
statics = refl

pub actual : commit (λ _. 60) 7 100 7 ≡ 100
unfolding policy dec_lt dec_le
actual = (translation.9.4 (λ _. 100) (target host) [ heap mir-bytes ] [] first.image
          first.read refl first.free (λ _ _ _. refl) (first.loaded host)
          (λ _. 60) 7 40 [ 1, 2, 3 ] omega omega omega omega).4

-- A library can take the query ID without duplicating any Rattle function.
-- Its body would then run instead of the host.
abbrev shadow : List ℕ
shadow = elim (decode-file mir-bytes) [
  | none ↦ []
  | some f ↦ encode-file (record f { unit = record f.unit {
        functions = [ record { id = foreign-id; name = [ 120 ]; body = encode-function limit-wrapper } ];
        declarations = []; foreign = []
    } })
]

pub blocked : resolve [ shadow, mir-bytes ] foreign-id ≡ some limit-wrapper
blocked = refl

pub sim-commit : commit (λ _. 60) 7 ${committed} 7 ≡ ${committed}
unfolding policy dec_lt dec_le
sim-commit = (translation.8 (λ _. 100) (λ _. 60) 7 40 [ 1, 2, 3 ] omega omega omega omega).4

pub sim-other : commit (λ _. 60) 7 ${committed} 8 ≡ 60
unfolding policy dec_lt dec_le
sim-other = (translation.8 (λ _. 100) (λ _. 60) 7 40 [ 1, 2, 3 ] omega omega omega omega).5 8 (λ same. omega)

pub mir-credit-ok : encode-function credit-mir ≡ packed-payload credit-mir
mir-credit-ok = matches-credit

pub mir-wrapper-ok : encode-function limit-wrapper ≡ packed-payload limit-wrapper
mir-wrapper-ok = matches-wrapper

pub mir-entry-ok : encode-function (entry-mir (sum-rhs 20 22)) ≡ packed-payload (entry-mir (sum-rhs 20 22))
mir-entry-ok = matches-entry-sum 20 22

pub src-credit-ok : (lower-func credit-sfunc ≡ credit-mir)
    × (eval-func entry-source credit-sfunc (credit-inputs 7 60 40) ≡ run_function entry-source credit-mir (credit-inputs 7 60 40))
src-credit-ok = (lowering.2.0, lowering.2.1 (credit-inputs 7 60 40))

pub parsed-guard : credit-tree source-bytes ≡ some (credit-body 0 1 4 2 4 1 1 1 2)
parsed-guard = lowering.1

pub src-loop-ok : (args : List Value)
    → eval-func entry-source loop-sfunc args ≡ run_function entry-source (lower-func loop-sfunc) args
src-loop-ok = loop-corresponds

pub mem-abort-ok : (k : AbortKind) → abort-kind-of (abort-code-of k) ≡ some k
mem-abort-ok = abort-roundtrip

pub conc-idx-ok : EntryIndexCheck 7 × EntryIndexCheck 4294967303
conc-idx-ok = (entry-ok omega, entry-trap omega)

pub wasi-short-ok : write-return {len = 3} (wasi-ok 2 omega) ≡ some (pos 2)
wasi-short-ok = short-write-two-of-three

pub ffi-null-ok : {m : Module} {ic : ℕ} {tbl : CallbackTable m ic} {sig : Signature}
    → CallbackValid m ic tbl 0 sig → ⊥
ffi-null-ok {m} {ic} {tbl} {sig} h = null-callback-rejected {m = m} {ic = ic} {tbl = tbl} {sig = sig} h
`
    verifyTerm(claim(100))
    assert.throws(() => verifyTerm(claim(60)), /TypeMismatch.*sim-commit/)
    const shadowed = claim(100).replace('foreign-id ≡ some limit-wrapper', 'foreign-id ≡ none')
    assert.notEqual(shadowed, claim(100))
    assert.throws(() => verifyTerm(shadowed), /TypeMismatch.*blocked/)
    const noFrames = claim(100).replace('refl application)', 'application)')
    assert.notEqual(noFrames, claim(100))
    assert.throws(() => verifyTerm(noFrames), /TypeMismatch.*certificate/)
    const wrongGuard = claim(100).replace('credit-body 0 1 4', 'credit-body 0 2 4')
    assert.throws(() => verifyTerm(wrongGuard), /TypeMismatch.*parsed-guard/)
})

test('Check the returned word and refresh shared memory on a worker turn', () => {
    const claim = (memory, foreign, worker, byte) => `
from Prim.Native.Nat use ℕ
from RattleLanguage.Value use Value
from RattleMachine.Machine use returned
from RattleWasm.Machine use Store, finished, active, frame
from RattleWasmOutput.Deposit use word
from RattleWasmOutput.MemorySimulation use MemEnds, mem-core
from RattleWasmOutput.FfiSimulation use FfiEnds
from RattleWasmOutput.ConcurrencySimulation use WorkerEnds, resume
from RattleWasmOutput.Output use start
from std.Option use Option, some, none
from std.List use List, [], ◌∷◌
from std.Path use ◌≡◌, refl

abbrev decode : List ℕ → Option Value
decode (n ∷ []) = some (word n)
decode _ = none

abbrev st : Store
st = record { globals = [ 1 ]; memory = [ 2 ] }

pub memory-result : MemEnds decode (mem-core (finished [ 42 ] st) []) (returned (word ${memory}))
memory-result = refl

pub foreign-result : FfiEnds decode (record { cfg = finished [ 42 ] st; host-trace = [] })
    (returned (word ${foreign}))
foreign-result = ([ 42 ], st, refl, refl)

pub worker-result : WorkerEnds decode
    (record { workers = [ finished [ 42 ] st ]; shared-memory = [ 2 ]; out = start []; trace = []; sleepers = [] })
    (returned (word ${worker}))
worker-result = ([ 42 ], st, refl, refl, refl)

pub resumed : resume (active (frame 0 [] [] [] []) [] st) [ 3 ]
    ≡ active (frame 0 [] [] [] []) [] (record st { memory = [ ${byte} ] })
resumed = refl
`
    verifyTerm(claim(42, 42, 42, 3))
    assert.throws(() => verifyTerm(claim(43, 42, 42, 3)), /TypeMismatch.*memory-result/)
    assert.throws(() => verifyTerm(claim(42, 43, 42, 3)), /TypeMismatch.*foreign-result/)
    assert.throws(() => verifyTerm(claim(42, 42, 43, 3)), /TypeMismatch.*worker-result/)
    assert.throws(() => verifyTerm(claim(42, 42, 42, 2)), /TypeMismatch.*resumed/)
})
