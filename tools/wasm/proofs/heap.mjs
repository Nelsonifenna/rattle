import assert from 'node:assert/strict'
import { join } from 'node:path'
import { buildTerm } from './artifact.mjs'
import { list } from './deposit.mjs'
import { ending, split } from './image.mjs'
import { applicationProject, root, verifyProject } from './project.mjs'
import { evidence, routes, schedules } from './routes.mjs'

// The worker supplies boundaries, never a proof. AnTT reads the original
// module and checks the address, length and bytes on every branch.
function writes(rows) {
    if (!rows.length) return '[]'
    const items = rows.map(({ call, fd, ptr, bytes }) => {
        const via = call === 'report' ? 'diagnostic' : 'by-fd ' + fd
        return `(${via}, ${ptr}, ${list(bytes)})`
    })
    return '[ ' + items.join(', ') + ' ]'
}

export function proposal(stdout, { initial, final, writes: chunks, overflow }) {
    assert.ok(!overflow && chunks.length <= 64, 'Expected at most 64 writes of at most 4096 bytes each')
    // This allocator maps the first arena up to page 161, then adds
    // 63 pages. A larger data section leaves fewer pages to grow.
    const pages = 161 - initial / 65536
    assert.ok(Number.isInteger(pages) && pages > 0 && final === 224 * 65536,
        'Expected one heap initialization ending at page 224')
    let cursor = 0
    const pre = [], post = []
    for (const { call, fd, ptr, size, bytes } of chunks) {
        assert.ok(size === final || (size === initial && !post.length), 'Unexpected write between allocations')
        assert.ok(fd === 1 || fd === 2, 'Expected stdout or stderr')
        assert.ok(call === 'write' || call === 'report', 'Expected sys.write or sys.report')
        assert.ok(call !== 'report' || fd === 2, 'Expected sys.report to use stderr')
        assert.ok(Number.isSafeInteger(ptr) && ptr >= 0 && bytes instanceof Uint8Array &&
            bytes.length <= 4096 && ptr + bytes.length <= size, 'Expected a complete write of at most 4096 bytes')
        if (fd === 1) {
            assert.ok(stdout.subarray(cursor, cursor + bytes.length).equals(bytes), 'Unexpected stdout bytes')
            cursor += bytes.length
        }
        const side = size === initial ? pre : post
        side.push({ call, fd, ptr, bytes })
    }
    assert.equal(cursor, stdout.length, 'Incomplete write transcript')
    return { pages, pre: writes(pre), post: writes(post) }
}

// Ask the kernel to compare small parts of the allocation tree.
// The two projections must prove the original equality together.
function compareAllocations(end, code, pages) {
    const imports = `from RattleWasmOutput.CounterTrace use Dialogue
from RattleWasmOutput.HeapPartition use actual, expected, side, both, checked
from std.Bool use true, false
from std.Path use ◌≡◌
`
    const declarations = [`abbrev observed : Dialogue
observed = actual image

abbrev claimed : Dialogue
claimed = expected ${end.term} ${pages} pre post observed`]
    // Fifteen paths fit in one 8 GiB task on the grocery receipt
    const groupSize = 15
    function visit(rows, depth, real, proposed) {
        let term = 'refl'
        if (rows.length > groupSize) {
            function branch(allowed) {
                const group = rows.filter(({ answers }) => answers[depth] === allowed)
                assert.ok(group.length, 'Missing growth answer')
                const side = (name) => `(side ${depth} ${allowed} ${name})`
                return visit(group, depth + 1, side(real), side(proposed))
            }
            term = `both ${depth} ${real} ${proposed} ${branch(true)} ${branch(false)}`
        }
        const name = 'returns' + declarations.length
        declarations.push(`${name} : ${real} ≡ ${proposed}\n${name} = ${term}`)
        return name
    }
    const tree = visit(schedules(), 0, 'observed', 'claimed')
    const proof = `checked ${end.term} ${code} ${pages} pre post image refl (refl, refl, tt) ${tree}`
    return { imports, terms: declarations.join('\n\n') + '\n\n', proof }
}

export function heapTarget(bytes, code, { pages, pre, post }, reason = 'return') {
    const end = ending(code, reason)
    const { image, parts } = split(bytes)
    // Keep the single comparison when the data section fits in one
    // block. Both proofs must establish the same Target for this image
    const { imports, terms, proof } = parts.segments.length > 4096
        ? compareAllocations(end, code, pages)
        : { imports: '', terms: '', proof: '(refl, (refl, refl, refl))' }
    return `from RattleWasmOutput.CounterImage use Image
${imports}from RattleWasmOutput.WorkerWrites use Writes
from RattleWasmOutput.OutputCall use by-fd, diagnostic
from RattleWasmOutput.HeapReport use Target
${end.use}
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev pub image : Image
image = ${image}

abbrev pub pre : Writes
pre = ${pre}

abbrev pub post : Writes
post = ${post}

${terms}pub returns : Target ${end.term} ${code} ${pages} pre post image
returns = ${proof}
`
}

function expected({ refusals, allocated }, end) {
    const before = refusals.reduce((tr, n) => '(' + tr + ' ++ [ map_refused ' + n + ' ])', '(events [] pre)')
    const trace = allocated ? 'events ' + before + ' post' : before
    const outcome = allocated ? '(outcome ' + end + ')' : '(aborted heap_overflow)'
    return { before, trace, outcome }
}

function scenario(row, i, end) {
    const result = row.allocated
        ? `${end.use}, outcome
from RattleMachine.Machine use MayEnd`
        : `from RattleLanguage.Syntax use heap_overflow
from RattleMachine.Machine use MayEnd, aborted`
    return `from Application.Kit use mir, files, joined, booted
from Application.Proof use pre${row.allocated ? ', post' : ''}
from RattleDenotation.Platform use Event${row.refusals.length ? ', map_refused' : ''}
${result}
from RattleWasmOutput.CounterSource use program, check, witness
from RattleWasmOutput.WorkerWrites use events
from RattleWasmOutput.Trace use entry
from std.Bool use ${[...new Set(row.mappings)].join(', ')}
from std.List use List, [], ◌∷◌${row.refusals.length ? ', ◌++◌' : ''}
from std.Path use refl

${evidence(row, i, expected(row, end.term))}`
}

// An allocation can fail after the first write
// Match later writes only on paths that obtained the memory
export function heapAssembly({ witnesses, proof }) {
    const args = witnesses.map((row, i) => {
        const { outcome, trace } = expected(row, 'end')
        return '    (path' + i + ' : MayEnd p entry ' + outcome + ' (' + trace + '))'
    })
    const branches = proof.replace(/\bpath(\d+)\b/g, (name, i) => {
        const row = witnesses[i]
        return row.allocated
            ? '(later p end ' + expected(row, 'end').before + ' post ' + name + ')'
            : '(heap_overflow, refl, ' + name + ')'
    })
    return `from Prim.Native.Nat use ℕ
from RattleDenotation.Platform use map_refused
from RattleDenotation.Program use Program
from RattleLanguage.Syntax use heap_overflow
from RattleMachine.Machine use MayEnd, aborted
from RattleWasmOutput.PrintedEntry use Ending, outcome
from RattleWasmOutput.WorkerWrites use Writes, events
from RattleWasmOutput.HeapOutput use later
from RattleWasmOutput.HeapReport use Source
from RattleWasmOutput.Trace use entry
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl

pub assemble : (p : Program) (end : Ending) (code pages : ℕ) (pre post : Writes)
${args.join('\n')} → Source end code pages pre post p
assemble p end code pages pre post ${witnesses.map((_, i) => 'path' + i).join(' ')} =
    ${branches}
`
}

export function heapProject(bytes, mir, rebuilt, code, stdout, growth, terms, kit, reason) {
    const end = ending(code, reason)
    const paths = schedules()
    const tree = routes(paths)
    const observed = proposal(stdout, growth)
    const { pages } = observed
    const files = {
        'Kit.antt': kit.proof + `
abbrev pub mir : Bytes
mir = rebuilt-mir
`,
        'Proof.antt': heapTarget(rebuilt, code, observed, reason),
        'Assembly.antt': heapAssembly(tree)
    }
    const names = tree.witnesses.map((row, i) => {
        files['Route' + i + '.antt'] = scenario(row, i, end)
        return 'path' + i
    })
    const claim = end.term + ' ' + code + ' ' + pages + ' pre post'
    const args = claim + ' out application files file'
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
${end.use}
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

pub target : Target ${claim} file
target = returns

pub source : Source ${claim} (program files joined.application)
source = assemble (program files joined.application) ${claim} ${names.join(' ')}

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

export function checkHeap(bytes, mir, rebuilt, code, stdout, growth, terms, kit, reason) {
    const { application, ...counts } = heapProject(bytes, mir, rebuilt, code, stdout, growth, terms, kit, reason)
    if (kit.returned)
        assert.ok(kit.returned.paths === counts.paths && kit.returned.traces === counts.traces,
            'Certificate differs from fresh evidence')
    return { ...counts, ...verifyProject(application, kit, { exhaustive: true }) }
}
