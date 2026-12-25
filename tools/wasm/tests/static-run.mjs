import assert from 'node:assert/strict'

// Propose a path through these small entry functions. The kernel checks the
// indices, immediates, types, skipped aborts and exact result on both sides
// of each read. No JS evaluation of a WASM arithmetic instruction is needed.
export const executionHeader = `
from RattleWasm.Binary use byte, positive, more, positive64, more64
from RattleWasm.Numeric use Scalar, i32, i64, add32, add64, sub32, and32, rem32, gt64, gtu32, wrap
from RattleWasm.Execution use
    literal, set-local, get-local, tee-local, binary-step
from RattleWasm.Machine use
    callee, later, here, block, plain, constant64, if-skipped, branch, by-end, back
from RattleWasm.Typing use
    Expression, next, end, const, const64, get, set, tee, binary-op, unary-op, if-then, trap, call, load, br
from RattleDenotation.Operations use for_frame, for_tables
from RattleTrees.Proofs.Tree use root-node, pure-bind, node-bind
from RattleWasmOutput.StaticPath use step, done, through, reserve, silent, point
from RattleWasmOutput.StaticSource use Event, space, address, access, from-file
from RattleWasmOutput.StaticSimulation use Checked as Matched, certify
from RattleWasmOutput.StaticRun use Execution, execute, context, abort, Decoded
from RattleWasmOutput.Entry use name as entry-name
from RattleWasm.Module use memory
from std.Path use ap

abbrev head : List ℕ → ℕ
head [] = 0
head (x ∷ _) = x
`

function locals(bytes, row) {
    const groups = bytes.subarray(row.bodyStart, row.start)
    assert.equal(groups.length, 1 + 2 * groups[0])
    const result = []
    for (let i = 1; i < groups.length; i += 2) {
        const tag = groups[i + 1]
        assert.ok(groups[i] < 128 && (tag === 126 || tag === 127))
        result.push(...Array(groups[i]).fill(tag === 126 ? 'i64' : 'i32'))
    }
    return result
}

// The fixtures only use nonnegative signed LEB128 constants.
function literal(bytes, wide) {
    const suffix = wide ? '64' : ''
    const last = bytes.at(-1)
    assert.ok(last < 64)
    let proof = '(positive' + suffix + ' omega omega λ last. omega)'
    let high = BigInt(last)
    for (let i = bytes.length - 2; i >= 0; i--) {
        assert.ok(bytes[i] >= 128)
        proof = '(more' + suffix + ' {high = ' + high + '} omega omega omega ' + proof + ')'
        high = high * 128n + BigInt(bytes[i] - 128)
    }
    return { proof, value: high }
}

const binary = new Map([
    [75, 'gtu32'],
    [86, 'gt64'],
    [106, 'add32'],
    [107, 'sub32'],
    [112, 'rem32'],
    [113, 'and32'],
    [124, 'add64']
])

// Supply the branch typing derivation even for the untaken arm.
function checkArm(code) {
    if (code.length === 1 && code[0].opcode === 0) return '(next trap end)'
    assert.deepEqual(
        code.map((r) => r.opcode),
        [65, 16, 0]
    )
    return '(next (const (positive omega omega λ last. omega)) (next (call {f = abort} {s = []} (byte omega) refl) (next trap end)))'
}

export function execution(name, bytes, rows, loads, result, list, failures, reject) {
    const ls = locals(bytes, rows[0])
    const code = bytes.subarray(rows[0].start, rows.at(-1).start + 1)
    assert.deepEqual([...code.subarray(0, 2)], [2, 127])
    assert.deepEqual([...code.subarray(-5)], [12, 0, 0, 11, 11])
    const types = []
    const moves = []
    const events = ['space for_frame']
    const tables = loads.some((g) => g.point[3] !== 0)
    let constant
    let until = 0
    for (let i = 1; i < rows.length - 4; i++) {
        const { start, opcode } = rows[i]
        const data = bytes.subarray(start + 1, rows[i + 1].start)
        const guard = loads.find((g) => g.start === start)
        if (guard) {
            moves.push('through read-' + guard.key + ' omega omega omega')
            const last = rows.find((r) => r.start === guard.end - 3)
            assert.ok(last)
            events.push('access ' + guard.point.join(' ') + ' ' + last.opcode + ' 0')
            until = guard.end
        }
        let typed, move
        if (opcode === 4) {
            const end = rows.findIndex((r, k) => k > i && r.opcode === 11)
            assert.ok(end > i)
            const arm = checkArm(rows.slice(i + 1, end))
            types.push('if-then ' + arm)
            if (start >= until)
                moves.push(
                    'step silent refl (if-skipped {c = context locals-' +
                        name +
                        "} {ls' = []} " +
                        arm +
                        ') refl'
                )
            i = end
            continue
        }
        if (opcode === 65 || opcode === 66) {
            const wide = opcode === 66
            const { proof, value } = literal(data, wide)
            constant = wide ? value : undefined
            typed = (wide ? 'const64 ' : 'const ') + proof
            move = wide ? 'constant64 ' + proof : 'plain (literal ' + proof + ')'
        } else if (opcode >= 32 && opcode <= 34) {
            const index = data[0]
            assert.ok(index < ls.length && data.length === 1)
            const op = ['get', 'set', 'tee'][opcode - 32]
            typed = op + ' {ty = ' + ls[index] + '} (byte omega) refl'
            move = 'plain (' + op + '-local (byte omega) ' + (op === 'get' ? 'refl' : 'omega') + ')'
        } else if (binary.has(opcode)) {
            typed = 'binary-op ' + binary.get(opcode)
            move = 'plain (binary-step ' + binary.get(opcode) + ' refl)'
        } else if (opcode === 167) {
            typed = 'unary-op wrap'
        } else {
            assert.ok([40, 41, 45].includes(opcode))
            assert.deepEqual([...data], [0, 0])
            typed =
                'load {offset = 0} refl refl omega (aligned (byte omega) omega omega (terminal64 omega omega λ last. omega) omega)'
        }
        types.push('next (' + typed + ')')
        if (start >= until) {
            assert.ok(move, 'Expected a guarded load')
            let mark = 'silent'
            if (i === 1 && tables) {
                mark = '(reserve for_tables)'
                events.push('space for_tables')
            }
            if (opcode === 33 && rows[i - 1].opcode === 66) {
                const found = loads.find(({ point: p }) => BigInt(p[4] - p[3]) === constant)
                if (found) {
                    mark = 'point'
                    events.push('address ' + found.point[2] + ' ' + constant)
                }
            }
            moves.push('step ' + mark + ' refl (' + move + ') refl')
        }
    }

    const fold = (rules, end) => rules.map((r) => r + ' (\n    ').join('') + end + ')'.repeat(rules.length)
    const expression = fold(types, 'br {ty = [ i32 ]} {middle = []} (byte omega) refl (next trap end)')
    const path = fold(
        [
            'step (reserve for_frame) refl (block {ty = some i32} typed-' + name + ') refl',
            ...moves,
            'step silent refl (branch (byte omega) refl) refl'
        ],
        'done refl (back by-end) refl'
    )
    const source = events.reduceRight((rest, event) => {
        if (event.startsWith('space ')) return '(refl, ' + rest + ')'
        const same = '(refl, (refl, refl, refl), ' + rest + ')'
        return event.startsWith('address ') ? '(refl, ' + same + ')' : '(refl, refl, refl, ' + same + ')'
    }, 'refl')
    const prove = (key, points) => `
pub execution-${key} : Execution checked-${name} locals-${name} code-${name} ${result} ${points}
execution-${key} = execute checked-${name} {ls = locals-${name}} {code = code-${name}} decoded-entry-${name} (λ st init.
    ${path})
`
    const program = 'simp (pure-bind, node-bind, root-node) ' + source
    const claim = prove(name, 'reads-' + name)
    if (reject) failures.push(claim)
    if (name === 'pair') {
        const [room, a, first, b, next] = events
        failures.push(`
pub wrong-mir : from-file app-reversed pos-pair 42 reads-pair
wrong-mir = ${program}
`)
        failures.push(prove('wrong-order', '[ ' + [room, a, next, b, first].join(', ') + ' ]'))
    }
    return `
abbrev locals-${name} : List Scalar
locals-${name} = [ ${ls.join(', ')} ]

abbrev code-${name} : List ℕ
code-${name} = ${list(code)}

abbrev pub reads-${name} : List Event
reads-${name} = [ ${events.join(', ')} ]

decoded-entry-${name} : Decoded file-${name} locals-${name} code-${name}
decoded-entry-${name} = (
    later {e = record { name = [ 109, 101, 109, 111, 114, 121 ]; target = memory }}
      {name = entry-name} (λ h. let wrong : 109 ≡ 95 = ap head h in omega) here,
    callee {t = 11} refl refl refl, callee {t = 11} refl refl refl, refl, refl)

typed-${name} : Expression (context locals-${name}) [ [ i32 ] ] 11
    ${list(code.subarray(2))} [] [ i32 ] [ 11 ]
typed-${name} = ${expression}

${
    reject
        ? ''
        : claim +
          `
pub matched-${name} : Matched checked-${name} ${result} locals-${name} code-${name} reads-${name}
matched-${name} = certify checked-${name} ${result} execution-${name}
    (${program})
`
}
`
}
