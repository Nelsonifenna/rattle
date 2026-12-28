import { canonical, hash, requireEvidence } from './data.ts'
import { type Request, type StackItem } from './profile.ts'
import { CheckFailure, consumer } from './consumer.ts'
import {
    adapter as decoder,
    instance,
    modules as decoderModules,
    operation,
    schema as listingSchema
} from './p02.ts'
import { checkDefinitions, checkStatements, ruleRoots } from './obligations.ts'
import { run } from './run.ts'

type Rows = ReturnType<typeof instance>['witness']['instructions']
type Move = {
    event: 'execute' | 'transfer' | 'ret' | 'quit' | 'exc-quit'
    bits: string | null
    fault: 2 | 4 | 7 | null
    destination: 'running' | 'returning' | 'handling' | 'succeeded' | 'failed' | 'depleted'
    pc: number
    paid: string
    stack: StackItem[]
}

function cause(code: number | null) {
    requireEvidence(code === 2 || code === 4 || code === 7, 'Unknown handler exception')
    return code
}

// Fold the auxiliary fault, transfer, exhausted halt and commit events
// into the same fuel steps used by Program.advance.
function project({ input, trace, steps }: ReturnType<typeof run>, rows: Rows) {
    const moves: Move[] = []
    const events = trace.events
    let i = 0
    while (i < events.length) {
        const first = events[i++]
        const step = moves.length + 1
        requireEvidence(first.step === step, 'Disconnected fuel step')
        let last = first
        while (i < events.length && events[i].step === step) last = events[i++]
        const { pc, stack } = last.after
        const paid = String(BigInt(input.gasLimit) - BigInt(last.gasAfter))
        const exhausted = last.after.exitCode === -14
        let event: Move['event'], destination: Move['destination']
        let bits: string | null = null,
            fault: Move['fault'] = null
        if (first.kind === 'instruction') {
            const row = rows[step - 1]
            const op = first.instruction
            requireEvidence(
                row &&
                    op &&
                    row.bits === op.bits &&
                    row.id === op.id &&
                    row.operand === op.operand &&
                    first.before.pc === row.offset &&
                    pc === row.offset + row.width,
                'Move disagrees with the decoded stream'
            )
            bits = row.bits
            if (first.after.phase === 'fault') {
                event = 'transfer'
                fault = cause(first.after.exitCode)
                destination = 'handling'
            } else {
                event = 'execute'
                destination = 'running'
            }
        } else if (first.kind === 'implicit-ret') {
            event = 'ret'
            destination = 'returning'
        } else {
            requireEvidence(first.kind === 'halt', 'Unexpected start of a step')
            if (first.before.phase === 'exception') {
                event = 'exc-quit'
                fault = cause(first.before.exitCode)
                destination = 'failed'
            } else {
                requireEvidence(
                    first.before.phase === 'return' && last.kind === 'commit',
                    'Missing success commit'
                )
                event = 'quit'
                destination = 'succeeded'
            }
        }
        if (exhausted) destination = 'depleted'
        // These three stacks are encoded by the terminal/continuation
        // constructor itself, so check the projection before erasing them.
        const fixed =
            destination === 'handling'
                ? [{ int: '0' }, { int: String(fault) }]
                : destination === 'failed'
                  ? [{ int: '0' }]
                  : destination === 'depleted'
                    ? [{ int: paid }]
                    : undefined
        requireEvidence(!fixed || canonical(fixed) === canonical(stack), 'Unexpected exceptional stack')
        moves.push({ event, bits, fault, destination, pc, paid, stack })
    }
    requireEvidence(moves.length === steps, 'Step count mismatch')
    return moves
}

export function stackTerm(values: StackItem[]) {
    const items = values.toReversed().map((v) => {
        if ('null' in v) return 'V.null'
        if ('nan' in v) return 'V.nan'
        const n = BigInt(v.int)
        return 'V.integer (I.' + (n < 0n ? 'neg_succ ' + (-n - 1n) : 'of_nat ' + n) + ')'
    })
    return items.length ? '[ ' + items.join(', ') + ' ]' : '[]'
}

function term(m: Move, row: Rows[number] | undefined) {
    const why =
        m.fault === 2
            ? ' V.underflow'
            : m.fault === 4
              ? ' V.integer-overflow'
              : m.fault === 7
                ? ' V.type-error'
                : ''
    let instruction = ''
    if (m.bits !== null) {
        requireEvidence(row && m.bits === row.bits, 'Move names a different instruction')
        const op = operation(row)
        instruction = op.includes(' ') ? ' (P.' + op + ')' : ' P.' + op
    }
    const label = 'P.' + m.event + instruction + why
    const state = 'P.' + m.destination + ' ' + m.pc + ' ' + m.paid
    let after: string
    switch (m.destination) {
        case 'running':
            after = 'P.resume (' + state + ' (P.drop ' + m.pc / 8 + ' L.code) ' + stackTerm(m.stack) + ')'
            break
        case 'returning':
            after = 'P.resume (' + state + ' ' + stackTerm(m.stack) + ')'
            break
        case 'handling':
            after = 'P.resume (' + state + why + ')'
            break
        case 'succeeded':
            after = state + ' ' + stackTerm(m.stack)
            break
        case 'failed':
            after = state + why
            break
        case 'depleted':
            after = state
    }
    return '(' + label + ', ' + after + ')'
}

// Every input is emitted from validated data. There is no source text
// or name supplied by the bundle. Keep the concrete endpoints in the type.
export function execution(candidate: ReturnType<typeof run>, rows: Rows, suffix = '') {
    const { input } = candidate
    const moves = project(candidate, rows)
    const schedule = moves.map((m, i) => term(m, rows[i])).join(' ∷\n    ')
    const last = moves.at(-1)!.destination
    const ended = last === 'succeeded' || last === 'failed' || last === 'depleted'
    const equations = '(refl, '.repeat(moves.length) + (ended ? 'tt' : 'refl') + ')'.repeat(moves.length)
    const args = input.fuel + ' ' + input.gasLimit + ' L.input initial moves'
    const source = `from std.List use List, [], ◌∷◌
from std.Path use refl
use native.Int as I
use tvm.Program as P
use tvm.Values as V
use tvm.Division as D
use tvm.Rounding as R
use TvmConsumer.Literal${suffix} as L
use TvmConsumer.Moves as M

abbrev pub initial : V.Stack
initial = ${stackTerm(input.stack)}

abbrev pub moves : List P.Move
moves = ${schedule} ∷ []

pub checked : M.Claim ${args}
unfolding P.payload P.length P.octets P.same P.scan P.decode P.pair P.size P.drop
    P.advance P.next P.apply-result P.apply-op P.binary P.scaled V.accept V.MAX V.MIN V.invalid
    V.add-stack R.divide R.positive D.div-down D.div-up I.computes
checked = M.instantiate ${args} refl ${equations}
`
    checkInput(source, input, suffix)
    return { source, moves }
}

// Read back the top-first literal, including signs, nulls and order.
export function checkInput(source: string, input: Request, suffix = '') {
    const lines = source.split('\n')
    const initial = lines.filter((s) => s.startsWith('initial = '))
    const match = /^initial = (?:\[\]|\[ (.+) \])$/.exec(initial[0])
    requireEvidence(match && initial.length === 1, 'Missing initial stack')
    checkStack(match[1], input)
    requireEvidence(
        lines.includes('use TvmConsumer.Literal' + suffix + ' as L') &&
            lines.includes(
                'pub checked : M.Claim ' + input.fuel + ' ' + input.gasLimit + ' L.input initial moves'
            ),
        'Wrong request or budget'
    )
}

export function checkStack(literal: string | undefined, input: { stack: StackItem[] }) {
    const items = literal?.split(', ') ?? []
    requireEvidence(items.length === input.stack.length, 'Wrong initial stack depth')
    for (const [i, token] of items.entries()) {
        const original = input.stack.at(-i - 1)!
        if ('null' in original) requireEvidence(token === 'V.null', 'Wrong initial null')
        else if ('nan' in original) requireEvidence(token === 'V.nan', 'Wrong output NaN')
        else {
            const number = /^V\.integer \(I\.(of_nat|neg_succ) (0|[1-9][0-9]*)\)$/.exec(token)
            requireEvidence(number, 'Invalid initial integer')
            const n = BigInt(number[2])
            requireEvidence(
                String(number[1] === 'of_nat' ? n : -n - 1n) === original.int,
                'Wrong initial integer'
            )
        }
    }
}

const root = 'TvmConsumer.Execution.checked'
export const modules = [...decoderModules, 'P03', 'P04', 'P05', 'Moves', 'Execution']
export function derivation(raw: Buffer) {
    const { generated, witness } = instance(raw)
    const candidate = run(raw)
    const { input } = candidate
    const { moves, source } = execution(candidate, witness.instructions)
    return {
        generated: { ...generated, Execution: source },
        witness: {
            profile: input.profile,
            environment: input.environment,
            requestSha256: witness.requestSha256,
            codeBocHex: input.codeBocHex,
            gasLimit: input.gasLimit,
            fuel: input.fuel,
            stack: input.stack,
            literalSha256: witness.literalSha256,
            listingSha256: witness.listingSha256,
            executionSha256: hash(source),
            moves,
            roots: [...witness.roots, ...ruleRoots, root]
        }
    }
}

export function claimType(record: { fuel: number; gasLimit: string }, suffix = '') {
    return (
        '"TvmConsumer.Moves.Claim" (\\nat ' +
        record.fuel +
        ') (\\nat ' +
        record.gasLimit +
        ') "TvmConsumer.Literal' +
        suffix +
        '.input" "TvmConsumer.Execution' +
        suffix +
        '.initial" "TvmConsumer.Execution' +
        suffix +
        '.moves"'
    )
}

export function inspect(types: Map<string, string>, record: { fuel: number; gasLimit: string }) {
    checkStatements(types)
    if (types.get(root) !== claimType(record)) throw new CheckFailure('core', 3, 'Wrong transition claim')
}

export const ruleAdapter = [
    ...decoder,
    listingSchema,
    'tools/tvm/rules.ts',
    'tools/tvm/lib/obligations.ts',
    'tools/tvm/lib/rules.ts',
    'tools/tvm/lib/run.ts',
    'tools/tvm/lib/step-ir.ts',
    'tools/tvm/lib/step-model.ts',
    'tvm-model/profiles/oracle60-v1.json',
    'tvm-model/fixtures/cp0-arith-v1/vectors.json',
    'tools/tvm/lib/vectors.ts',
    'tools/tvm/lib/sources.ts',
    'tools/tvm/lib/references.ts',
    'tvm-model/reference/fift/read.ts',
    'tvm-model/schemas/observation.schema.json'
]
export const ruleSchema = 'tvm-model/schemas/p03-p05-witness.schema.json'

export const rules = consumer({
    obligation: 'P03-P05',
    scope: 'cp0-arith-v1 typed arithmetic, local rules and reachable steps',
    adapter: ruleAdapter,
    schema: ruleSchema,
    modules,
    build: derivation,
    inspect: (types, record, output) => {
        inspect(types, record)
        checkDefinitions(output, 'rules')
    }
})
