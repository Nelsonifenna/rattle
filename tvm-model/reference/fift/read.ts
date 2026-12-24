import { requireEvidence } from '../../../tools/tvm/lib/data.ts'
import { fits, type StackItem } from '../../../tools/tvm/lib/profile.ts'

function value(token: string): StackItem {
    if (token === 'null') return { null: true }
    if (token === 'nan') return { nan: true }
    const n = /^int:(0|-?[1-9][0-9]{0,77})$/.exec(token)?.[1]
    requireEvidence(n && fits(BigInt(n)), 'Invalid Fift stack value')
    return { int: n }
}

// mode 60 prints the top of the stack first and projects missing cells to the empty cell hash
export function readFift(stdout: string) {
    const fields = new Map<string, string>()
    const stack: StackItem[] = []
    for (const line of stdout.replace(/\n$/, '').split('\n')) {
        const [name, raw, ...rest] = line.split('\t')
        if (name === 'STACK') {
            requireEvidence(rest.length === 1 && raw === String(stack.length), 'Invalid Fift stack index')
            stack.push(value(rest[0]))
            continue
        }
        requireEvidence(
            !fields.has(name) && rest.length === 0 && raw?.length,
            'Duplicate or malformed Fift field'
        )
        fields.set(name, raw)
    }
    const get = (name: string, format: RegExp) => {
        const item = fields.get(name)
        requireEvidence(item && format.test(item), 'Invalid Fift ' + name)
        return item
    }
    const unsigned = /^(0|[1-9][0-9]*)$/
    const digest = /^[0-9a-f]{64}$/
    const exitCode = Number(get('EXIT', /^(0|-?[1-9][0-9]*)$/))
    requireEvidence(Number.isSafeInteger(exitCode) && fields.size === 5, 'Invalid Fift fields')
    requireEvidence(get('DEPTH', unsigned) === String(stack.length), 'Invalid Fift stack depth')
    return {
        exitCode,
        stack: stack.reverse(),
        gasConsumed: get('GAS', unsigned),
        c4Hash: get('C4', digest),
        c5Hash: get('C5', digest),
        committed: 'unobserved',
        liveC4: 'unobserved',
        liveC5: 'unobserved',
        committedState: 'unobserved'
    }
}
