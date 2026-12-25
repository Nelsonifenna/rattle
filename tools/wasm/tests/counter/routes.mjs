import assert from 'node:assert/strict'
import { list } from '../../proofs/deposit.mjs'

// Two guest paths may have the same refusals and outcome. They can
// share one MIR witness. The tree still needs a term for every leaf.
export function routes(paths) {
    const witnesses = []
    const byTrace = new Map()
    const root = {}
    for (const { answers, mappings, refusals, returned } of paths) {
        const key = JSON.stringify([refusals, returned])
        if (!byTrace.has(key)) {
            byTrace.set(key, witnesses.length)
            witnesses.push({ mappings, refusals, returned })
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

function expected({ refusals, returned }) {
    const outcome = returned ? '(returned (int u8 (pos 0)))' : '(aborted heap_overflow)'
    const prefix = refusals.length ? '[ ' + refusals.map((n) => 'map_refused ' + n).join(', ') + ' ]' : '[]'
    const trace = returned ? prefix + ' ++ events (full output)' : prefix
    return { outcome, trace }
}

function evidence(row, i) {
    const { outcome, trace } = expected(row)
    const plan = '[ ' + row.mappings.join(', ') + ' ]'
    return `abbrev trace${i} : List Event
trace${i} = ${trace}

pub run${i} : check mir files ${plan} ${outcome} trace${i}
run${i} = refl

pub path${i} : MayEnd (program files joined.application) entry ${outcome} trace${i}
path${i} = witness joined ${plan} ${outcome} trace${i} run${i}
`
}

export function scenario(output, row, i) {
    return `from Application.Kit use mir, files, joined
from RattleDenotation.Platform use Event, map_refused
from RattleIntegers.Integer use pos
from RattleLanguage.Syntax use u8, heap_overflow
from RattleLanguage.Value use int
from RattleMachine.Machine use MayEnd, returned, aborted
from RattleWasmOutput.CounterHost use events, full
from RattleWasmOutput.CounterSource use program, check, witness
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.Trace use entry
from std.Bool use true, false
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl

abbrev output : Bytes
output = ${list(output)}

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
