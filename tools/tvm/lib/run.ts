import { identity, requireEvidence } from './data.ts'
import { type Instruction, type StackItem, request } from './profile.ts'
import type { Observation } from './references.ts'
import { arithmetic } from './step-ir.ts'

type State = {
    pc: number
    stack: StackItem[]
    phase: 'code' | 'fault' | 'exception' | 'return' | 'exhausted' | 'halted' | 'committed'
    exitCode: number | null
}
type Event = {
    index: number
    step: number
    kind: 'instruction' | 'exception' | 'implicit-ret' | 'halt' | 'commit'
    before: State
    after: State
    gasBefore: string
    gasAfter: string
    charge: string
    instruction: null | { cell: number; ref: number; bits: string; id: string; operand: number | null }
}

function value(item: string): StackItem {
    if (item === 'null') return { null: true }
    if (item === 'nan') return { nan: true }
    return { int: item }
}

// One fuel unit per donor step. Exception transfer, exhaustion and commit
// expand a step into several events without introducing new cutoff points.
export function run(bytes: Buffer | string) {
    const { input, decoded } = request(bytes)
    // The validated one-cell envelope has 13 bytes before the code.
    const code = input.codeBocHex.slice(13 * 2)
    const limit = BigInt(input.gasLimit)
    let gas = limit
    let state: State = { pc: 0, stack: input.stack, phase: 'code', exitCode: null }
    const events: Event[] = []
    const trace = { schema: 'tvm.trace.v1', requestSha256: identity(input), events }
    let steps = 0

    function record(kind: Event['kind'], charge: number, after: State, op?: Instruction) {
        const gasBefore = String(gas)
        gas -= BigInt(charge)
        if (gas < 0n && kind !== 'halt') {
            after = { ...after, phase: 'exhausted', exitCode: -14, stack: [value(String(limit - gas))] }
        }
        const start = state.pc / 4
        events.push({
            index: events.length,
            step: steps,
            kind,
            before: state,
            after,
            gasBefore,
            gasAfter: String(gas),
            charge: String(charge),
            instruction: op
                ? {
                      cell: 0,
                      ref: 0,
                      bits: code.slice(start, start + op.width / 4),
                      id: op.id,
                      operand: op.operand ?? null
                  }
                : null
        })
        state = after
    }

    function halt(exitCode: number) {
        const stack = state.phase === 'exception' ? state.stack.slice(0, -1) : state.stack
        record('halt', 0, { ...state, stack, phase: 'halted', exitCode })
        const committed = exitCode === 0
        if (committed) record('commit', 0, { ...state, phase: 'committed' })
        const empty: Observation['liveC4'] = { bits: '', refs: [] }
        const observation: Observation = {
            schema: 'tvm.observation.v1',
            kind: 'halt',
            vmRaw: -1 - exitCode,
            exitCode,
            gasConsumed: String(limit - gas),
            gasRemaining: String(gas),
            stack,
            committed,
            liveC4: empty,
            liveC5: empty,
            committedState: committed ? { c4: empty, c5: empty } : null
        }
        return { input, trace, steps, outcome: observation }
    }

    for (const op of decoded) {
        if (steps === input.fuel) break
        steps++
        const charge = 10 + op.width
        const stack = state.stack.map((item) => ('int' in item ? item.int : 'nan' in item ? 'nan' : 'null'))
        const name = op.operand === undefined ? op.id : 'PUSHINT ' + op.operand
        const fault = gas < BigInt(charge) ? 0 : arithmetic(name, stack)
        record(
            'instruction',
            charge,
            {
                pc: op.offset + op.width,
                stack: fault ? state.stack : stack.map(value),
                phase: fault ? 'fault' : 'code',
                exitCode: fault || null
            },
            op
        )
        if (fault) {
            record('exception', 50, {
                ...state,
                phase: 'exception',
                stack: [value('0'), value(String(fault))]
            })
        }
        if (gas < 0n) return halt(-14)
        if (fault) break
    }
    if (steps < input.fuel && state.phase === 'code') {
        steps++
        record('implicit-ret', 5, { ...state, phase: 'return', exitCode: 0 })
        if (gas < 0n) return halt(-14)
    }
    if (steps < input.fuel) {
        steps++
        requireEvidence(state.exitCode !== null, 'Missing quit continuation')
        return halt(state.exitCode)
    }
    return {
        input,
        trace,
        steps,
        outcome: {
            schema: 'tvm.stop.v1',
            kind: 'cutoff' as const,
            stage: 'run',
            code: 'FUEL_EXHAUSTED',
            cursor: state.pc,
            events: events.length,
            message: 'Analysis fuel exhausted'
        }
    }
}
