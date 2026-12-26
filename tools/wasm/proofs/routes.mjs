import assert from 'node:assert/strict'
import { list } from './deposit.mjs'

// Propose both answers to each growth request. The kernel checks the
// tree against the original WASM bytes and each outcome against MIR.
export function schedules() {
    const ask = (size, yes, no) => ({ size, yes, no })
    const round = (n, last, retry) =>
        ask(n, true, ask(2097136,
            ask(n, true, ask(n + 2097152, true, last)),
            ask(n, true, ask(n + 2097152, true, retry))))
    const short = (n) => round(n, true, round(n, false, false))
    const long = round(2097136, true, round(2097136, true, short(2097152)))
    const root = ask(2104, long, ask(2104, long, ask(2104, short(2097136), ask(2104, short(2097136), false))))
    const paths = []
    function visit(node, answers, refusals) {
        if (typeof node === 'boolean') {
            // A retry can reuse pages without another memory.grow.
            const mappings = node && !answers.at(-1) ? [...answers, true] : answers
            paths.push({ answers, mappings, refusals, allocated: node })
            return
        }
        visit(node.yes, [...answers, true], refusals)
        visit(node.no, [...answers, false], [...refusals, node.size])
    }
    visit(root, [], [])
    return paths
}

// A successful allocation can still lead to a user abort
// Share the MIR witness only for paths with the same refusals and allocation result
export function routes(paths) {
    const witnesses = []
    const byTrace = new Map()
    const root = {}
    for (const { answers, mappings, refusals, allocated } of paths) {
        const key = JSON.stringify([refusals, allocated])
        if (!byTrace.has(key)) {
            byTrace.set(key, witnesses.length)
            witnesses.push({ mappings, refusals, allocated })
        }
        let node = root
        for (const grant of answers) {
            assert.equal(typeof grant, 'boolean')
            node = node[grant] ??= {}
        }
        assert.equal(node.leaf, undefined, 'Duplicate growth path')
        node.leaf = byTrace.get(key)
    }

    function pair(node) {
        assert.ok(node, 'Missing growth path')
        if (node.leaf === undefined) return '(' + pair(node.true) + ', ' + pair(node.false) + ')'
        assert.deepEqual(Object.keys(node), ['leaf'], 'A terminal answer has a continuation')
        return 'path' + node.leaf
    }
    return { witnesses, proof: pair(root) }
}

function expected({ refusals, allocated }) {
    const outcome = allocated ? '(returned (int u8 (pos 0)))' : '(aborted heap_overflow)'
    const prefix = refusals.length ? '[ ' + refusals.map((n) => 'map_refused ' + n).join(', ') + ' ]' : '[]'
    const trace = allocated ? prefix + ' ++ events (full output)' : prefix
    return { outcome, trace }
}

export function evidence(row, i, { outcome, trace } = expected(row)) {
    const plan = '[ ' + row.mappings.join(', ') + ' ]'
    return `abbrev trace${i} : List Event
trace${i} = ${trace}

pub run${i} : check mir files ${plan} ${outcome} trace${i}
run${i} = (booted, refl)

pub path${i} : MayEnd (program files joined.application) entry ${outcome} trace${i}
path${i} = witness joined ${plan} ${outcome} trace${i} run${i}
`
}

export function scenario(output, row, i) {
    const result = row.allocated
        ? `from RattleIntegers.Integer use pos
from RattleLanguage.Syntax use u8
from RattleLanguage.Value use int
from RattleMachine.Machine use MayEnd, returned
from RattleWasmOutput.CounterHost use events, full
from RattleWasmOutput.MirDecoder use Bytes`
        : `from RattleLanguage.Syntax use heap_overflow
from RattleMachine.Machine use MayEnd, aborted`
    const values = [...new Set(row.mappings)].join(', ')
    return `from Application.Kit use mir, files, joined, booted
from RattleDenotation.Platform use Event${row.refusals.length ? ', map_refused' : ''}
${result}
from RattleWasmOutput.CounterSource use program, check, witness
from RattleWasmOutput.Trace use entry
from std.Bool use ${values}
from std.List use List, [], ◌∷◌${row.allocated ? ', ◌++◌' : ''}
from std.Path use refl
${row.allocated ? '\nabbrev output : Bytes\noutput = ' + list(output) + '\n' : ''}
${evidence(row, i)}`
}

// Separate the shape of the tree from the expensive work of executing
// the linked MIR. The final claim supplies every argument from a run.
export function assembly({ witnesses, proof }) {
    const args = witnesses.map((row, i) => {
        const { outcome, trace } = expected(row)
        return '    (path' + i + ' : MayEnd p entry ' + outcome + ' (' + trace + '))'
    })
    return `from RattleDenotation.Platform use map_refused
from RattleDenotation.Program use Program
from RattleIntegers.Integer use pos
from RattleLanguage.Syntax use u8, heap_overflow
from RattleLanguage.Value use int
from RattleMachine.Machine use MayEnd, returned, aborted
from RattleWasmOutput.CounterHost use events, full
from RattleWasmOutput.CounterPaths use Paths
from RattleWasmOutput.CounterTrace use schedule, prints
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.Trace use entry
from std.List use [], ◌∷◌, ◌++◌

pub assemble : (p : Program) (output : Bytes)
${args.join('\n')} → Paths p [] (schedule (prints 1 output))
assemble p output ${witnesses.map((_, i) => 'path' + i).join(' ')} =
    ${proof}
`
}
