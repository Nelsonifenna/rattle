import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync as read, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { compile, identity, run, sha } from '../driver.mjs'
import { list, records } from './deposit.mjs'
import { coreMethod } from './libraries.mjs'
import { receiptTerm } from './artifact.mjs'

export const root = existsSync(join(import.meta.dirname, '../support'))
    ? resolve(import.meta.dirname, '../support/tools/wasm/proofs')
    : import.meta.dirname
export const checker = resolve(root, '../../../antt/target/debug/antt')

// The binary validator checks section bounds, types and indices first
export function bodies(bytes) {
    const module = new WebAssembly.Module(bytes)
    const imports = WebAssembly.Module.imports(module)
    assert.deepEqual(
        imports.map((i) => [i.module, i.name, i.kind]),
        ['abort', 'trap', 'remainder'].map((n) => ['rattle', n, 'function'])
    )
    let pos = 8
    function byte() {
        if (pos >= bytes.length) throw Error('Truncated module')
        return bytes[pos++]
    }
    function count() {
        let n = 0
        for (let shift = 0; shift <= 28; shift += 7) {
            const b = byte()
            n += (b & 127) * 2 ** shift
            if (b < 128) return n
        }
        throw Error('Bad section index')
    }
    function vector() {
        const size = count()
        const start = pos
        pos += size
        assert.ok(pos <= bytes.length)
        return bytes.subarray(start, pos)
    }
    const types = [],
        functions = [],
        code = []
    let entry
    while (pos < bytes.length) {
        const section = byte()
        const end = count() + pos
        switch (section) {
            case 1:
                for (let n = count(); n; n--) {
                    assert.equal(byte(), 0x60)
                    types.push([[...vector()], [...vector()]])
                }
                break
            case 3:
                for (let n = count(); n; n--) functions.push(count())
                break
            case 7:
                for (let n = count(); n; n--) {
                    const name = vector().toString()
                    const kind = byte(),
                        index = count()
                    if (name === '_start' && kind === 0) entry = index
                }
                break
            case 8:
                throw Error('Unexpected start function')
            case 10:
                for (let n = count(); n; n--) code.push(vector())
                break
            default:
                pos = end
        }
        assert.equal(pos, end)
    }
    assert.equal(entry, 13)
    for (const i of [13, 14]) assert.deepEqual(types[functions[i - imports.length]], [[], [127]])
    return [code[13 - imports.length], code[14 - imports.length], code.slice(0, 10)]
}

// Use the MIR value to construct the signed LEB witness independently of the emitted body
function operand(n) {
    assert.ok(Number.isInteger(n) && n >= 0 && n <= 255)
    const imm = n < 64 ? [n] : [(n % 128) + 128, Math.floor(n / 128)]
    const last = '(positive omega omega λ last. absurd omega)'
    const enc = n < 64 ? last : '(more {high = ' + imm[1] + '} omega omega omega ' + last + ')'
    return { imm: '[ ' + imm.join(', ') + ' ]', enc }
}

export function obligation(values, bytes, mir, source) {
    assert.ok(values.length === 1 || values.length === 2)
    const [start, main, helpers] = bodies(bytes)
    const [a, b] = values.map(operand)
    const n = values.reduce((x, y) => x + y)
    assert.ok(n <= 255, 'Strict u8 addition overflows')
    const rhs = b ? 'sum-rhs ' + values.join(' ') : 'literal-rhs ' + n
    const budget = b ? 12 : 8
    const imm = b ? '(addition ' + a.imm + ' ' + b.imm + ')' : a.imm
    const term = b
        ? 'added ' +
          values.join(' ') +
          ' ' +
          n +
          ' ' +
          a.imm +
          ' ' +
          b.imm +
          ' ' +
          a.enc +
          ' ' +
          b.enc +
          ' refl (simp pure-bind)'
        : 'checked ' + n + ' ' + a.imm + ' (simp pure-bind) ' + a.enc
    return `
from Prim.Native.Nat use ℕ
from RattleTrees.Proofs.Tree use pure-bind
from RattleWasm.Binary use positive${n < 64 ? '' : ', more'}
from RattleWasmOutput.Entry use Checked, ${b ? 'added, sum-rhs, addition' : 'checked, literal-rhs'}
from RattleWasmOutput.EntrySimulation use EntrySimulated, simulate-progress, InFiles, linked-entry, extend
from RattleWasmOutput.MirInitial use ${b ? 'sum' : 'literal'}
from RattleWasmOutput.Sections use Entry as DecodedEntry, Projection
from RattleWasmOutput.Packed use EntryRecords
from RattleWasmOutput.MirStartup use startup
from RattleWasmOutput.GuestStartup use start as instantiate
from RattleWasmOutput.EntryLaunch use launch
from std.Bool use false
from std.Option use none, some
from RattleWasmOutput.MirDecoder use EntryUnit, entry-unit
from RattleWasmOutput.Source use EntryLowering, lower-entry, Entry as SourceEntry, Translation, EntryEvidence, checked-entry, entry-terms
from RattleWasmOutput.Trace use Agreement, agree
from RattleWasmOutput.Must use Coverage, progress
from native.Decide use dec_lt, dec_le
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev source-bytes : List ℕ
source-bytes = ${list(source)}

abbrev mir-bytes : List ℕ
mir-bytes = ${records(mir)}

pub parsed : SourceEntry source-bytes (${rhs}) ${n}
parsed = refl

pub packed : EntryRecords (${rhs}) mir-bytes
packed = refl

pub decoded-unit : EntryUnit mir-bytes (${rhs})
decoded-unit = entry-unit mir-bytes (${rhs}) refl

pub lowering : EntryLowering source-bytes mir-bytes (${rhs})
lowering = lower-entry source-bytes mir-bytes (${rhs}) ${n} parsed decoded-unit refl

pub entry : Checked (${rhs}) ${n} ${budget} ${imm} [ ${start.join(', ')} ] [ ${main.join(', ')} ]
entry = ${term}

abbrev module-bytes : List ℕ
module-bytes = ${list(bytes)}

pub decoded : DecodedEntry module-bytes ${imm}
decoded = refl

pub projection : Projection module-bytes ${imm}
projection = λ m t c. refl

abbrev runtime : List (List ℕ)
runtime = [ ${helpers.map(list).join(',\n      ')} ]

abbrev names : List ℕ
names = ${list(bytes.subarray(-197))}

pub covered : Coverage ${budget} ${imm}
covered = λ m t c st. ${'(refl, '.repeat(budget)}refl${')'.repeat(budget)}

pub linked : Agreement (${rhs}) ${n} ${budget} ${imm} module-bytes runtime names
unfolding dec_lt dec_le
linked = agree {rhs = ${rhs}} {n = ${n}} {budget = ${budget}} {imm = ${imm}}
    {bytes = module-bytes} {helpers = runtime} {names = names} entry (refl, refl, omega, refl) decoded projection covered

pub simulated : EntrySimulated (${rhs}) ${n} ${imm}
simulated = simulate-progress {rhs = ${rhs}} {n = ${n}} {imm = ${imm}} entry.0 (progress {imm = ${imm}} linked.2 covered)

pub application : InFiles mir-bytes ${n} ${imm}
application = linked-entry mir-bytes (${rhs}) ${n} ${imm} lowering.3 refl
    (extend (${rhs}) ${n} ${imm} (${b ? 'sum ' + values.join(' ') : 'literal ' + n})
        entry.0 (progress {imm = ${imm}} linked.2 covered))

pub translation : Translation source-bytes mir-bytes module-bytes
    (${rhs}) ${n} ${budget} ${imm} runtime names
translation = (parsed, packed, linked, simulated, application)

pub certificate : EntryEvidence entry-terms source-bytes mir-bytes module-bytes ${n}
certificate = checked-entry (${rhs}) ${budget} ${imm} runtime names translation lowering
    (launch mir-bytes module-bytes ${n} ${budget} ${imm}
       (startup mir-bytes none (tt, λ _. refl))
       (instantiate false (some ${imm}) module-bytes ((refl, refl, refl), refl))
       refl application linked.2 linked.5)
`
}

export function strings(values) {
    assert.ok(Array.isArray(values), 'Expected a list of host terms')
    const encoded = values.map((value) => {
        assert.ok(typeof value === 'string' && value.length > 0, 'Expected a host term')
        return list(Buffer.from(value))
    })
    return encoded.length ? '[ ' + encoded.join(', ') + ' ]' : '[]'
}

function signatures(declarations) {
    assert.ok(Array.isArray(declarations), 'Expected host declarations')
    const encoded = declarations.map(({ name, params, results }) => {
        assert.ok(typeof name === 'string' && name.length > 0, 'Expected a host name')
        return '(' + list(Buffer.from(name)) + ', ' + strings(params) + ', ' + strings(results) + ')'
    })
    return encoded.length ? '[ ' + encoded.join(', ') + ' ]' : '[]'
}

function entryTerms() {
    return JSON.parse(read(join(root, 'contracts.json')))['u8-entry'].assumptions
}

// Ask one consumer to check the call and the installed libraries at the
// verifier's own bytes. Unit tests can also check an isolated call.
export function applicationClaim(type, args, kit) {
    const [module, consumer, result, apply] = {
        Library: ['PureLink', 'InstalledCalls', 'Pure', 'pure'],
        WordEvidence: ['WordLink', 'WordLaunch', 'Certificate', 'certify'],
        CreditEvidence: ['Source', 'InstalledCalls', 'Credit', 'credit'],
        EntryEvidence: ['Source', 'InstalledCalls', 'Entry', 'entry'],
        EchoEvidence: ['EchoProof', 'EchoProof', 'Certificate', 'certify']
    }[type]
    // The linked proof needs wrapping_add, wrapping_sub and wrapping_mul.
    const methods = type === 'WordEvidence' ? `\n    (${coreMethod}, ${coreMethod}, ${coreMethod})` : ''
    const receipt = kit?.receipt ? receiptTerm(type, args, kit.receipt) : ''
    const binding = receipt
        ? 'use RattleWasmOutput.Artifact\nfrom RattleWasmOutput.BuildRecipe use Build\nfrom Application.Kit use produced\n'
        : ''
    const imports = kit
        ? `from RattleWasmOutput.${consumer} use ${result}, ${apply}
from Application.Kit use joined, booted
${methods || receipt ? 'from std.Path use refl\n' : ''}${binding}${kit.claim}`
        : 'from std.List use [], ◌∷◌, ◌++◌\n'
    const checked = `pub mod Proof
from Application.Proof use certificate
from RattleWasmOutput.${module} use ${type}
${imports}
pub checked : ${type}
    ${args}
checked = certificate
`
    if (!kit) return checked
    return `${checked}
pub linked : ${result}
    ${args} files
linked = ${apply} checked verified joined booted${methods}
${receipt}`
}

export function verifyApplication(term, source, mir, wasm, result, terms = entryTerms(), abi, kit) {
    const entry = result !== undefined
    if (entry) assert.ok(Number.isInteger(result) && result >= 0 && result <= 255)
    const type = entry ? 'EntryEvidence' : 'CreditEvidence'
    const args = `${strings(terms)}${entry ? '' : ' ' + signatures(abi.imports) + ' ' + signatures(abi.exports)}
    ${list(source)}
    ${records(mir)}
    ${list(wasm)}${entry ? ' ' + result : ''}`
    const claim = applicationClaim(type, args, kit)
    verifyTerm(term, claim, { kit: kit?.proof })
    return sha(JSON.stringify([term, claim]))
}

export function verifyTerm(text, claim, { kit, stepLimit = kit ? 500_000_000 : undefined } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'rattle-entry-'))
    try {
        const mounts = JSON.parse(read(join(root, 'output/antt-project.json'))).mounts
        for (const [name, path] of Object.entries(mounts)) mounts[name] = resolve(root, 'output', path)
        mounts.RattleWasmOutput = join(root, 'output')
        mkdirSync(join(dir, 'src'))
        writeFileSync(
            join(dir, 'antt-project.json'),
            JSON.stringify({ name: 'Application', mounts, 'native-extensions': ['nat', 'char', 'string'] })
        )
        if (kit !== undefined) writeFileSync(join(dir, 'src/Kit.antt'), kit)
        if (claim !== undefined) writeFileSync(join(dir, 'src/Proof.antt'), text)
        writeFileSync(join(dir, 'src/Lib.antt'), claim ?? text)
        const limits = stepLimit === undefined ? [] : ['--step-limit', String(stepLimit)]
        // A linked proof checks the full core and standard library payloads.
        // Keep only one such reduction in memory at a time.
        const jobs = kit ? ['-j', '1'] : []
        execFileSync(checker, ['check', '--no-cache', ...jobs, ...limits, 'src'], {
            cwd: dir,
            stdio: 'pipe',
            timeout: kit ? 420000 : 120000
        })
    } catch (error) {
        const diagnostic = [error.stdout, error.stderr]
            .filter(Boolean)
            .map((part) => part.toString())
            .join('\n')
        throw Error(diagnostic || error.message, { cause: error })
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

export function entryOperands(source) {
    const match =
        /^fn\s+main\s*\(\s*\)\s*->\s*u8\s*\{\s*(0|[1-9][0-9]{0,2})(?:\s*\+\s*(0|[1-9][0-9]{0,2}))?\s*\}\s*$/.exec(
            source.toString()
        )
    assert.ok(match, 'Expected a u8 literal or a sum of two u8 literals')
    const values = match
        .slice(1)
        .filter((x) => x !== undefined)
        .map(Number)
    const n = values.reduce((x, y) => x + y)
    assert.ok(n <= 255, 'Result outside u8')
    return { values, n }
}

export async function checkEntry(project, terms = entryTerms(), kit) {
    const bundle = join(project, '.rattle-wasm')
    const source = read(join(project, 'main.rt'))
    const bytes = read(join(bundle, 'program.wasm'))
    const report = JSON.parse(read(join(bundle, 'build.json')))
    const id = identity()
    assert.equal(report.profile, 'node')
    assert.equal(report.module, sha(bytes))
    assert.equal(report.source, sha(source))
    const dir = mkdtempSync(join(tmpdir(), 'rattle-emit-'))
    try {
        const { values, n } = entryOperands(source)
        const replay = compile(source, 'app', dir, 'main.rt', true)
        const constants = values.map((v) => 'Constant(Int(U8), ' + v + ')')
        const rhs =
            values.length === 1
                ? 'Operand(' + constants[0] + ')'
                : 'Binary(Add(Strict), Int(U8), ' + constants.join(', ') + ')'
        assert.equal(
            replay.listing,
            `app::main
  parameters []
  result Int(U8)
  variables [Int(U8), NonNull, NonNull, Usize, Int(U32), Unit, RawPointer, NonNull, NonNull]
  Assign(0, ${rhs})
  Return(Copy(0))`
        )
        assert.equal(replay.traps, 0)
        assert.equal(replay.mir, report.mir)
        assert.equal(sha(read(join(bundle, 'program.rtm'))), replay.mir, 'Changed MIR')
        assert.equal(sha(replay.bytes), report.module, 'Module differs from fresh translation')
        assert.deepEqual(replay.interpret(), { stdout: Buffer.alloc(0), outcome: 'returned ' + n })
        const text = obligation(values, bytes, read(join(dir, 'app.rtm')), source)
        const obligationHash = verifyApplication(
            text,
            source,
            read(join(bundle, 'program.rtm')),
            bytes,
            n,
            terms,
            undefined,
            kit
        )
        const result = await run(source, bundle)
        assert.deepEqual(result, { stdout: Buffer.alloc(0), reason: 'return', code: n })
        return {
            scope: 'u8-entry',
            theorem: sha(read(join(root, 'output/src/Trace.antt'))),
            simulation: sha(read(join(root, 'output/src/EntrySimulation.antt'))),
            entry: sha(read(join(root, 'output/src/Entry.antt'))),
            layout: sha(read(join(root, 'output/src/Layout.antt'))),
            report: sha(read(join(bundle, 'build.json'))),
            result: n,
            source: report.source,
            mir: report.mir,
            module: report.module,
            stage: id.stage,
            compiler: id.compiler,
            generator: id.generatorBinary,
            host: id.host,
            checker: sha(read(checker)),
            obligation: obligationHash,
            proof: report.proof
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}
