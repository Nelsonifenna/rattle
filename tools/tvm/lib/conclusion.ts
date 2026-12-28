import { canonical, requireEvidence } from './data.ts'
import type { Request } from './profile.ts'
import type { Observation } from './references.ts'
import { checkStack, stackTerm } from './rules.ts'
import type { run } from './run.ts'

type Candidate = ReturnType<typeof run>
const cell = '(C.ordinary 0 0 [])'
const snapshot = '(S.some (' + cell + ', ' + cell + '))'
const empty = { bits: '', refs: [] }

function signed(value: number | string) {
    const n = BigInt(value)
    return n < 0n ? '(I.neg_succ ' + (-1n - n) + ')' : '(I.of_nat ' + n + ')'
}

function halt(o: Observation) {
    requireEvidence(
        canonical([o.liveC4, o.liveC5, o.committedState]) ===
            canonical([empty, empty, o.committed ? { c4: empty, c5: empty } : null]),
        'Expected ordinary empty cells and an explicit commit projection'
    )
    return [
        'O.halted',
        signed(o.vmRaw),
        signed(o.exitCode),
        o.gasConsumed,
        signed(o.gasRemaining),
        stackTerm(o.stack),
        cell,
        cell,
        'B.' + o.committed,
        o.committed ? snapshot : 'S.none'
    ].join(' ')
}

// Read the signed literals back without calling the emitter. The proof
// must concern every field of the supplied observation, including NaN.
export function checkHalt(text: string, o: Observation) {
    const values: string[] = []
    const plain = text.replace(/\(I\.(of_nat|neg_succ) (0|[1-9][0-9]*)\)/g, (original, sign, n) => {
        if (values.length === 3) return original
        values.push(sign === 'of_nat' ? n : String(-1n - BigInt(n)))
        return '#'
    })
    const parts = /^O\.halted # # (0|[1-9][0-9]*) # (?:\[\]|\[ (.+?) \]) (.+)$/.exec(plain)
    requireEvidence(
        parts &&
            values.join(',') === [o.vmRaw, o.exitCode, o.gasRemaining].join(',') &&
            parts[1] === o.gasConsumed,
        'Wrong exit code or gas literal'
    )
    checkStack(parts[2], o)
    const cells = '(C.ordinary 0 0 []) (C.ordinary 0 0 [])'
    const suffix = o.committed
        ? 'B.true (S.some ((C.ordinary 0 0 []), (C.ordinary 0 0 [])))'
        : 'B.false S.none'
    requireEvidence(parts[3] === cells + ' ' + suffix, 'Wrong commit or live cell literal')
}

function cutoff({ input, trace, steps, outcome }: Candidate) {
    const last = trace.events.at(-1)!
    const { pc, phase, stack, exitCode } = last.after
    const paid = BigInt(input.gasLimit) - BigInt(last.gasAfter)
    requireEvidence(
        outcome.kind === 'cutoff' &&
            steps === input.fuel &&
            outcome.cursor === pc &&
            outcome.events === trace.events.length,
        'Wrong cutoff boundary'
    )
    const fields = pc + ' ' + paid + ' '
    switch (phase) {
        case 'code':
            return (
                'O.cutoff (P.running ' + fields + '(P.drop ' + pc / 8 + ' L.code) ' + stackTerm(stack) + ')'
            )
        case 'return':
            return 'O.cutoff (P.returning ' + fields + stackTerm(stack) + ')'
        case 'exception': {
            const fault = exitCode === 2 ? 'underflow' : exitCode === 4 ? 'integer-overflow' : 'type-error'
            requireEvidence(exitCode === 2 || exitCode === 4 || exitCode === 7, 'Wrong pending exception')
            return 'O.cutoff (P.handling ' + fields + 'V.' + fault + ')'
        }
        default:
            throw new Error('Cutoff inside a fuel step')
    }
}

export function conclusion(candidate: Candidate, suffix = '') {
    const { input, outcome } = candidate
    const result = outcome.kind === 'halt' ? halt(outcome) : cutoff(candidate)
    if (outcome.kind === 'halt') checkHalt(result, outcome)
    const args = input.fuel + ' ' + input.gasLimit + ' L.input E.initial E.moves expected'
    return `from std.List use [], ◌∷◌
from std.Path use refl
use native.Int as I
use std.Bool as B
use std.Option as S
use tvm.Cells as C
use tvm.Observation as O
use tvm.Program as P
use tvm.Values as V
use TvmConsumer.P09 as Q
use TvmConsumer.Literal${suffix} as L
use TvmConsumer.Execution${suffix} as E

abbrev pub expected : O.Observation
expected = ${result}

pub checked : Q.Claim Q.cp0-arith-v1 19 Q.oracle60-v1 ${args}
unfolding O.observe V.exception I.computes P.drop
checked = Q.instantiate ${args} refl E.checked refl
`
}

// Inspect the exact goal printed by --show. Repeating another case with
// the same output must not discharge this case of the product.
export function conclusionType(input: Request, suffix = '') {
    return [
        '"TvmConsumer.P09.Claim"',
        '"TvmConsumer.P09.cp0-arith-v1"',
        '(\\nat 19)',
        '"TvmConsumer.P09.oracle60-v1"',
        '(\\nat ' + input.fuel + ')',
        '(\\nat ' + input.gasLimit + ')',
        '"TvmConsumer.Literal' + suffix + '.input"',
        '"TvmConsumer.Execution' + suffix + '.initial"',
        '"TvmConsumer.Execution' + suffix + '.moves"',
        '"TvmConsumer.Outcome' + suffix + '.expected"'
    ].join(' ')
}
