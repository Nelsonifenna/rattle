import assert from 'node:assert/strict'
import { join } from 'node:path'
import { buildTerm } from './artifact.mjs'
import { list } from './deposit.mjs'
import { split } from './image.mjs'
import { applicationProject, root, verifyProject } from './project.mjs'
import { evidence, routes, schedules } from './routes.mjs'

// The worker supplies boundaries, never a proof. AnTT reads the original
// module and checks the address, length and bytes on every branch.
function writes(rows) {
    if (!rows.length) return '[]'
    return '[ ' + rows.map(([ptr, bytes]) => '(' + ptr + ', ' + list(bytes) + ')').join(', ') + ' ]'
}

export function proposal(stdout, { initial, final, writes: chunks, overflow }) {
    assert.ok(!overflow, 'Expected at most 64 writes, all to stdout')
    // This allocator maps the first arena up to page 161, then adds
    // 63 pages. A larger data section leaves fewer pages to grow.
    const pages = 161 - initial / 65536
    assert.ok(Number.isInteger(pages) && pages > 0 && final === 224 * 65536,
        'Expected one heap initialization ending at page 224')
    let cursor = 0
    const pre = [], post = []
    for (const [ptr, n, size] of chunks) {
        assert.ok(size === final || (size === initial && !post.length), 'Unexpected write between allocations')
        assert.ok(Number.isSafeInteger(ptr) && ptr >= 0 && Number.isSafeInteger(n) && n >= 0 &&
            n <= 4096 && ptr + n <= size && cursor + n <= stdout.length, 'Expected a complete write of at most 4096 bytes')
        const side = size === initial ? pre : post
        side.push([ptr, stdout.subarray(cursor, cursor + n)])
        cursor += n
    }
    assert.equal(cursor, stdout.length, 'Incomplete write transcript')
    return { pages, pre: writes(pre), post: writes(post) }
}

export function heapTarget(bytes, code, { pages, pre, post }) {
    return `from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.HeapOutput use Writes
from RattleWasmOutput.HeapReport use Target
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev pub image : Image
image = ${split(bytes).image}

abbrev pub pre : Writes
pre = ${pre}

abbrev pub post : Writes
post = ${post}

pub returns : Target ${code} ${pages} pre post image
returns = (refl, refl, refl)
`
}

function expected({ refusals, returned }, code) {
    const before = refusals.reduce((tr, n) => '(' + tr + ' ++ [ map_refused ' + n + ' ])', '(events [] pre)')
    const trace = returned ? 'events ' + before + ' post' : before
    const outcome = returned ? '(returned (int u8 (pos ' + code + ')))' : '(aborted heap_overflow)'
    return { before, trace, outcome }
}

function scenario(row, i, code) {
    const result = row.returned
        ? `from RattleIntegers.Integer use pos
from RattleLanguage.Syntax use u8
from RattleLanguage.Value use int
from RattleMachine.Machine use MayEnd, returned`
        : `from RattleLanguage.Syntax use heap_overflow
from RattleMachine.Machine use MayEnd, aborted`
    return `from Application.Kit use mir, files, joined, booted
from Application.Proof use pre${row.returned ? ', post' : ''}
from RattleDenotation.Platform use Event${row.refusals.length ? ', map_refused' : ''}
${result}
from RattleWasmOutput.CounterSource use program, check, witness
from RattleWasmOutput.HeapOutput use events
from RattleWasmOutput.Trace use entry
from std.Bool use ${[...new Set(row.mappings)].join(', ')}
from std.List use List, [], ◌∷◌${row.refusals.length ? ', ◌++◌' : ''}
from std.Path use refl

${evidence(row, i, expected(row, code))}`
}

// Each refusal follows the early writes. Late writes only belong to
// successful runs. The checker verifies the placement of each event.
export function heapAssembly({ witnesses, proof }) {
    const args = witnesses.map((row, i) => {
        const { outcome, trace } = expected(row, 'code')
        return '    (path' + i + ' : MayEnd p entry ' + outcome + ' (' + trace + '))'
    })
    const branches = proof.replace(/\bpath(\d+)\b/g, (name, i) => {
        const row = witnesses[i]
        return row.returned ? '(later p code ' + expected(row, 'code').before + ' post ' + name + ')' : name
    })
    return `from Prim.Native.Nat use ℕ
from RattleDenotation.Platform use map_refused
from RattleDenotation.Program use Program
from RattleIntegers.Integer use pos
from RattleLanguage.Syntax use u8, heap_overflow
from RattleLanguage.Value use int
from RattleMachine.Machine use MayEnd, returned, aborted
from RattleWasmOutput.HeapOutput use Writes, events, later
from RattleWasmOutput.HeapReport use Source
from RattleWasmOutput.Trace use entry
from std.List use [], ◌∷◌, ◌++◌

pub assemble : (p : Program) (code pages : ℕ) (pre post : Writes)
${args.join('\n')} → Source code pages pre post p
assemble p code pages pre post ${witnesses.map((_, i) => 'path' + i).join(' ')} =
    ${branches}
`
}

export function heapProject(bytes, mir, rebuilt, code, stdout, growth, terms, kit) {
    const paths = schedules()
    const tree = routes(paths)
    const observed = proposal(stdout, growth)
    const { pages } = observed
    const files = {
        'Kit.antt': kit.proof + `
abbrev pub mir : Bytes
mir = rebuilt-mir
`,
        'Proof.antt': heapTarget(rebuilt, code, observed),
        'Assembly.antt': heapAssembly(tree)
    }
    const names = tree.witnesses.map((row, i) => {
        files['Route' + i + '.antt'] = scenario(row, i, code)
        return 'path' + i
    })
    const args = code + ' ' + pages + ' pre post out application files file'
    files['Lib.antt'] = `pub mod Kit
pub mod Proof
pub mod Assembly
${names.map((_, i) => 'pub mod Route' + i).join('\n')}
from Application.Kit use rebuilt-mir, files, joined, installed, booted, produced
from Application.Proof use image, pre, post, returns
from Application.Assembly use assemble
${names.map((name, i) => 'from Application.Route' + i + ' use ' + name).join('\n')}
from RattleWasmOutput.BuildRecipe use Build
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterSource use program
from RattleWasmOutput.HeapReport use Receipt, agree, Target, Source
from RattleWasmOutput.MirDecoder use Bytes
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev application : Bytes
application = ${list(mir)}

abbrev file : Image
file = ${split(bytes).image}

pub same : (rebuilt-mir ≡ application) × (image ≡ file)
same = (refl, refl)

abbrev out : Bytes
out = ${list(stdout)}

abbrev terms : List Bytes
terms = [ ${terms.map((s) => list(Buffer.from(s))).join(', ')} ]

abbrev expected : Build
expected = ${buildTerm(kit.receipt)}

pub target : Target ${code} ${pages} pre post file
target = returns

pub source : Source ${code} ${pages} pre post (program files joined.application)
source = assemble (program files joined.application) ${code} ${pages} pre post ${names.join(' ')}

pub receipt : Receipt ${args} terms expected produced
receipt = record {
    proof = agree ${args} installed joined booted refl refl source target;
    host = refl; rebuilt = refl; commands = (refl, refl, refl, refl, refl, refl, refl)
}
`
    return {
        application: { project: applicationProject(join(root, 'output')), files },
        paths: paths.length,
        traces: tree.witnesses.length
    }
}

export function checkHeap(bytes, mir, rebuilt, code, stdout, growth, terms, kit) {
    const { application, ...counts } = heapProject(bytes, mir, rebuilt, code, stdout, growth, terms, kit)
    if (kit.returned)
        assert.ok(kit.returned.paths === counts.paths && kit.returned.traces === counts.traces,
            'Certificate differs from fresh evidence')
    return { ...counts, ...verifyProject(application, kit, { exhaustive: true }) }
}
