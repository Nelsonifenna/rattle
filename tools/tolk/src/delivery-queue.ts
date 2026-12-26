import { ToolError } from './types.ts'

export type Event = {
    id: string
    after?: string[]
    delay?: number
} & ({ input: string } | { from: string; index: number; role: 'request' | 'notification' | 'return' })

type Message = { src: string; dest: string; createdLt: string }
type LastSend = { src: string; lt: bigint; receipt?: number }
type Execution<T> = {
    start: T
    stepLimit?: number
    header: (input: string) => Message
    advance: (state: T, event: Event) => { state: T; sent?: Map<number, Message>; stopped?: boolean }
    violated?: (state: T) => boolean
}

function invalid(detail: string): never {
    throw new ToolError(2, 'DELIVERY_ORDER', detail)
}

const ready = (deps: number[], mask: number, i: number) =>
    i >= 0 && !(mask & (1 << i)) && (mask & deps[i]) === deps[i]

function cyclic(deps: number[], mask = 0) {
    const all = (1 << deps.length) - 1
    while (mask !== all) {
        const before = mask
        for (const i of deps.keys()) if (ready(deps, mask, i)) mask |= 1 << i
        if (before === mask) return true
    }
    return false
}

// Count suffixes only after the senders have established every route that could order them
function count(deps: number[], mask: number, counts: Map<number, number>): number {
    if (counts.has(mask)) return counts.get(mask)!
    let total = 0
    for (const i of deps.keys()) if (ready(deps, mask, i)) total += count(deps, mask | (1 << i), counts)
    counts.set(mask, total)
    return total
}

// Messages from one account to one destination arrive in creation order
// Keep the last send even when the manifest leaves its receipt pending
function enqueue(deps: number[], routes: Map<string, LastSend>, message: Message, receipt?: number) {
    const key = message.src + '/' + message.dest
    const previous = routes.get(key)
    const lt = BigInt(message.createdLt)
    if (previous) {
        if (previous.lt >= lt) invalid('Non-increasing created_lt for ' + key)
        // An omitted predecessor makes the later receipt unreachable in this schedule
        if (receipt !== undefined) deps[receipt] |= 1 << (previous.receipt ?? receipt)
    }
    routes.set(key, { src: message.src, lt, receipt })
}

export function deliveryPlan<T>(
    events: Event[],
    cap: number,
    selected: string[] | undefined,
    run: Execution<T>
) {
    const ids = events.map((e) => e.id)
    const stepLimit = run.stepLimit ?? 12
    if (!Number.isInteger(stepLimit) || stepLimit < 1 || stepLimit > 12) invalid('Expected 1 to 12 steps')
    if (
        !ids.length ||
        ids.length > 12 ||
        new Set(ids).size !== ids.length ||
        !Number.isInteger(cap) ||
        cap < 1 ||
        cap > 64
    )
        invalid('Expected 1 to 12 distinct events and 1 to 64 schedules')
    const receipts = new Map<string, number>()
    const inputs: { message: Message; index: number }[] = []
    const requirements = events.map((event, index) => {
        const deps = new Set(event.after ?? [])
        if ('from' in event) {
            deps.add(event.from)
            const key = event.from + '/' + event.index
            if (receipts.has(key)) invalid('Duplicate receipt ' + key)
            receipts.set(key, index)
        } else inputs.push({ message: run.header(event.input), index })
        let mask = 0
        for (const dependency of deps) {
            const i = ids.indexOf(dependency)
            if (i < 0) invalid('Unknown dependency ' + dependency)
            mask |= 1 << i
        }
        return mask
    })
    const initial = new Map<string, LastSend>()
    inputs.sort((a, b) => Number(BigInt(a.message.createdLt) - BigInt(b.message.createdLt)))
    for (const { message, index } of inputs) enqueue(requirements, initial, message, index)
    const all = (1 << events.length) - 1
    if (cyclic(requirements)) invalid('Cyclic delivery order')
    function unknownRoutes(mask: number, routes: Map<string, LastSend>) {
        const remaining = events.filter((e, i) => 'from' in e && !(mask & (1 << i)))
        return remaining.some((e) => {
            if (!('from' in e) || mask & (1 << ids.indexOf(e.from))) return false
            // A reply cannot overtake its own request. Other receipts may share its route
            if (e.index > 0 || remaining.some((other) => other !== e && other.id !== e.from)) return true
            // An earlier send with no declared receipt can also prevent this delivery
            const sender = inputs.find(({ index }) => ids[index] === e.from)?.message.dest
            const sameSender = (address: string) => sender === undefined || sender === address
            return (
                [...routes.values()].some((s) => s.receipt === undefined && sameSender(s.src)) ||
                inputs.some(
                    ({ index, message }) =>
                        ids[index] !== e.from && !(mask & (1 << index)) && sameSender(message.dest)
                )
            )
        })
    }
    if (selected) {
        let mask = 0
        for (const id of selected) {
            const i = ids.indexOf(id)
            if (!ready(requirements, mask, i)) invalid('Unexpected delivery ' + id)
            mask |= 1 << i
        }
        if (mask !== all) invalid('Incomplete selected order')
    }
    const schedules: { order: string[]; state: T }[] = []
    // A discarded prefix still cost an emulator run. Charge it before learning the route
    const search = { attempts: 0, limit: cap * stepLimit, exhausted: false }
    let failed: { error: unknown } | undefined
    let counterexample: { order: string[]; state: T } | undefined
    function complete(prefix: string[], mask: number, deps: number[]) {
        const order = [...prefix]
        const preferred = (selected ?? ids).map((id) => ids.indexOf(id))
        while (mask !== all) {
            const next = preferred.find((j) => ready(deps, mask, j))
            if (next === undefined) return
            order.push(ids[next])
            mask |= 1 << next
        }
        return order
    }
    function keepViolated(prefix: string[], mask: number, deps: number[], state: T) {
        if (!run.violated?.(state)) return
        const order = complete(prefix, mask, deps)
        if (order) schedules.push({ order, state })
    }
    function advance(state: T, event: Event, halted: boolean) {
        if (halted) return { state, stopped: true }
        if (search.attempts === search.limit) {
            search.exhausted = true
            return
        }
        search.attempts++
        try {
            return run.advance(state, event)
        } catch (error) {
            failed = { error }
            return
        }
    }
    function visit(
        prefix: string[],
        mask: number,
        deps: number[],
        routes: Map<string, LastSend>,
        state: T,
        halted = false
    ): number | null {
        if (mask === all) {
            schedules.push({ order: prefix, state })
            return 1
        }
        let total: number | null = 0
        const candidates = selected ? [ids.indexOf(selected[prefix.length])] : ids.keys()
        const counts = new Map<number, number>([[all, 1]])
        for (const i of candidates) {
            if (!ready(deps, mask, i)) {
                if (selected) invalid('Unexpected delivery ' + ids[i])
                continue
            }
            const next = mask | (1 << i)
            if (schedules.length === cap) {
                if (unknownRoutes(mask, routes)) return null
                if (total !== null) total += count(deps, next, counts)
                continue
            }
            const step = advance(state, events[i], halted || prefix.length >= stepLimit)
            if (!step) {
                keepViolated([...prefix, ids[i]], next, deps, state)
                return null
            }
            const { state: after, sent, stopped } = step
            if (stopped && !selected && unknownRoutes(mask, routes)) total = null
            // A different prefix may produce a different set of messages or destinations
            const rules = sent?.size ? [...deps] : deps
            const pending = sent?.size ? new Map(routes) : routes
            if (sent?.size) {
                try {
                    for (const index of [...sent.keys()].sort((a, b) => a - b))
                        enqueue(rules, pending, sent.get(index)!, receipts.get(ids[i] + '/' + index))
                } catch (error) {
                    failed = { error }
                    keepViolated([...prefix, ids[i]], next, deps, state)
                    return null
                }
                if (cyclic(rules, next)) continue
            }
            if (!counterexample && run.violated?.(after)) {
                const order = complete([...prefix, ids[i]], next, rules)
                if (order) counterexample = { order, state: after }
            }
            const suffixes = visit([...prefix, ids[i]], next, rules, pending, after, stopped)
            if (search.exhausted || failed) return null
            total = total === null || suffixes === null ? null : total + suffixes
        }
        return total
    }
    const total = visit([], 0, requirements, initial, run.start)
    if (
        (failed || search.exhausted) &&
        counterexample &&
        !schedules.some((schedule) => run.violated?.(schedule.state))
    )
        schedules.push(counterexample)
    if (failed && !schedules.length) throw failed.error
    if (!schedules.length && !search.exhausted) invalid('No delivery order respects the send times')
    return {
        total: failed ? null : total,
        schedules,
        search,
        error: failed?.error,
        scope: selected ? 'single-order' : 'declared-events'
    }
}
