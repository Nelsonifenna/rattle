import { decode, fits } from './profile.ts'
import { code, type Input, type Frame, type Save, type Run } from './step-model.ts'
import { Failure, requireEvidence } from './data.ts'

type Block = { pc: number; end: number }
type Return = { caller: Block; saved: Save }
type Target = { block: Block } | { ret: Return }
type Item = string | Target
type Instruction = { op: string; pc: number; width: number; target?: Block }
const control = new Map([
    ['ed44', 'PUSH c4'],
    ['ed40', 'PUSH c0'],
    ['ed50', 'POP c0'],
    ['ed54', 'POP c4'],
    ['ed64', 'SETCONTCTR c4'],
    ['e304', 'CONDSEL'],
    ['01', 'SWAP'],
    ['c8', 'NEWC'],
    ['c9', 'ENDC'],
    ['d8', 'EXECUTE']
])

export function resolveEdge(pc: number, block: Block | undefined, saved: Save | undefined) {
    if (!block || !saved)
        return { status: 'unchecked' as const, pc, reason: !block ? 'unknown target' : 'unknown save list' }
    return { status: 'linked' as const, pc, target: block.pc, end: block.end, saved }
}

export function lift(input: Input) {
    const body = code(input).body
    const map = new Map<number, Instruction>()
    if (input.profile === 'cp0-arith-v1') {
        for (const x of decode(input.codeBocHex)) {
            const op = x.operand === undefined ? x.id : 'PUSHINT ' + x.operand
            map.set(x.offset, { pc: x.offset, width: x.width, op })
        }
    } else {
        const visit = (start: number, end: number) => {
            for (let i = start; i < end;) {
                const pc = i * 8
                if (body[i] === 142 && i + 1 < end) {
                    const count = body[i + 1],
                        limit = i + 2 + count
                    if (limit > end) break
                    const target = { pc: pc + 16, end: limit * 8 }
                    map.set(pc, { pc, op: 'PUSHCONT ' + count, width: 16 + count * 8, target })
                    visit(i + 2, limit)
                    i = limit
                } else {
                    const len = body[i] === 237 || body[i] === 227 ? 2 : 1
                    const op = control.get(body.subarray(i, i + len).toString('hex'))
                    if (!op || i + len > end) break
                    map.set(pc, { pc, op, width: len * 8 })
                    i += len
                }
            }
        }
        visit(0, body.length)
    }
    return map
}
const stackTag = (v: Item) => (typeof v === 'string' ? v : 'cont')
function integer(v: Item) {
    requireEvidence(typeof v === 'string' && /^-?\d+$/.test(v), 'Expected an integer')
    return BigInt(v)
}
const arity: Record<string, number> = {
    SWAP: 2,
    DUP: 1,
    ADD: 2,
    QADD: 2,
    SUB: 2,
    MUL: 2,
    NEGATE: 1,
    MULDIV: 3,
    MULDIVC: 3
}
export function arithmetic(op: string, s: Item[]): number {
    if (op.startsWith('PUSHINT ')) {
        s.push(op.slice(8))
        return 0
    }
    if (op === 'PUSHNAN') {
        s.push('nan')
        return 0
    }
    const n = arity[op]
    requireEvidence(!!n, 'Unexpected operation ' + op)
    if (s.length < n) return 2
    if (op === 'DUP') {
        s.push(s.at(-1)!)
        return 0
    }
    if (op === 'SWAP') {
        const [a, b] = s.splice(-2)
        s.push(b, a)
        return 0
    }
    const args = s.splice(-n)
    if (args.includes('null')) return 7
    if (args.includes('nan')) {
        if (op !== 'QADD') return 4
        s.push('nan')
        return 0
    }
    const [x, y, z] = args.map(integer)
    let v: bigint
    switch (op) {
        case 'ADD':
        case 'QADD':
            v = x + y
            break
        case 'SUB':
            v = x - y
            break
        case 'MUL':
            v = x * y
            break
        case 'NEGATE':
            v = -x
            break
        case 'MULDIV':
        case 'MULDIVC': {
            if (!z) return 4
            const a = x * y
            v = a / z
            if (a % z !== 0n) {
                const negative = a < 0n !== z < 0n
                if (negative && op === 'MULDIV') v--
                if (!negative && op === 'MULDIVC') v++
            }
            break
        }
        default:
            throw new Error('Unsupported arithmetic')
    }
    if (!fits(v) && op !== 'QADD') return 4
    s.push(fits(v) ? String(v) : 'nan')
    return 0
}
export function interpret(input: Input) {
    const instructions = lift(input)
    const s: Item[] = [...input.stack]
    let pc = 0,
        end = code(input).body.length * 8,
        gas = 0,
        c4 = input.c4
    const calls: Return[] = [],
        steps: Frame[] = [],
        edges: ReturnType<typeof resolveEdge>[] = []
    const stop = (exit: number, stack: string[]) =>
        ({
            steps,
            edges,
            final: { gas, exit, stack, c4: exit === 0 ? c4 : input.c4, committed: exit === 0 }
        }) satisfies Run & { edges: typeof edges }
    const unknown = (at: number): never => {
        throw new Failure(5, 'UNCHECKED_PATH', 'Unchecked instruction or target at bit ' + at)
    }
    for (let i = 0; i < input.fuel; i++) {
        const inst: Instruction | undefined =
            pc === end ? { op: 'implicit RET', pc, width: 0 } : instructions.get(pc)
        if (!inst || pc + inst.width > end) return unknown(pc)
        const { op, width } = inst
        const saved = calls.at(-1)?.saved ?? 'none'
        steps.push({ pc, end, gas, c4, saved, stack: s.map(stackTag), op, width })
        gas += op === 'implicit RET' ? 5 : inst.target ? 26 : 10 + width
        if (gas > input.gas) return stop(-14, [String(gas)])
        pc += width
        switch (op) {
            case 'implicit RET': {
                const caller = calls.pop()
                if (!caller) return stop(0, s.map(stackTag))
                edges.push(resolveEdge(inst.pc, caller.caller, caller.saved))
                pc = caller.caller.pc
                end = caller.caller.end
                if (caller.saved !== 'none') c4 = caller.saved
                break
            }
            case 'PUSH c4':
                s.push(c4)
                break
            case 'PUSH c0': {
                const ret = calls.at(-1)
                if (!ret) return unknown(inst.pc)
                s.push({ ret: { ...ret } })
                break
            }
            case 'SETCONTCTR c4': {
                const target = s.pop(),
                    v = s.pop()
                if (
                    !target ||
                    typeof target === 'string' ||
                    !('ret' in target) ||
                    target.ret.saved !== 'none' ||
                    (v !== 'empty' && v !== 'original')
                )
                    return unknown(inst.pc)
                target.ret.saved = v
                s.push(target)
                break
            }
            case 'CONDSEL': {
                const no = s.pop(),
                    yes = s.pop(),
                    flag = s.pop()
                if (!yes || !no || !flag) return unknown(inst.pc)
                s.push(integer(flag) === 0n ? no : yes)
                break
            }
            case 'POP c0': {
                const t = s.pop()
                if (!t || typeof t === 'string' || !('ret' in t) || !calls.length) return unknown(inst.pc)
                calls[calls.length - 1] = t.ret
                break
            }
            case 'POP c4': {
                const v = s.pop()
                if (v !== 'empty' && v !== 'original') return unknown(inst.pc)
                c4 = v
                break
            }
            case 'NEWC':
                s.push('builder')
                break
            case 'ENDC':
                if (s.pop() !== 'builder') return unknown(inst.pc)
                gas += 500
                if (gas > input.gas) return stop(-14, [String(gas)])
                s.push('empty')
                break
            case 'EXECUTE': {
                const target = s.pop()
                if (!target || typeof target === 'string' || !('block' in target)) return unknown(inst.pc)
                calls.push({ caller: { pc, end }, saved: 'none' })
                edges.push(resolveEdge(inst.pc, target.block, 'none'))
                pc = target.block.pc
                end = target.block.end
                break
            }
            default: {
                if (inst.target) {
                    s.push({ block: inst.target })
                    break
                }
                const fault = arithmetic(op, s)
                if (fault) {
                    gas += 50
                    return gas > input.gas ? stop(-14, [String(gas)]) : stop(fault, ['0'])
                }
            }
        }
    }
    throw new Failure(5, 'STEP_LIMIT', 'Execution stopped at bit ' + pc)
}
