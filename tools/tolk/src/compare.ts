import { Address, beginCell, Cell, contractAddress } from '@ton/core'
import {
    ToolError,
    type Case,
    type Manifest,
    type Observation,
    type Reply,
    type Request,
    type Schema,
    type Values,
    type Field
} from './types.ts'
import { decodeFields, encodeFields, messageFields } from './wire.ts'

function mismatch(
    c: Case,
    o: Observation,
    path: string,
    expected: unknown,
    actual: unknown,
    code = 'TRACE_MISMATCH',
    details: Record<string, unknown> = {}
): never {
    throw new ToolError(4, code, 'Case ' + c.id + ' differs at ' + path, {
        case: c.id,
        lt: o.lt,
        traceIndex: o.traceIndex,
        instance: path.split('/')[1],
        path,
        ...details,
        expected,
        actual
    })
}

function integrity(code: string, lt: string): never {
    throw new ToolError(5, code, 'Invalid evidence at ' + lt)
}
function config(reason: string): never {
    throw new ToolError(2, 'UNSUPPORTED', reason)
}

function incoming(o: Observation) {
    const m = o.raw.inMessage
    if (!m || m.info.type !== 'internal') integrity('TRACE_INPUT', o.lt)
    return { ...m, info: m.info }
}

export function compareCase(
    item: Case,
    manifest: Manifest,
    schema: Schema,
    observations: Observation[],
    oracle: (request: Request) => Reply,
    hashes: Record<string, string>
) {
    return prepareCase(item, manifest, schema, observations, hashes)(oracle)
}

// Bind every observed root and deployment before evaluating any selected case
export function prepareCase(
    item: Case,
    manifest: Manifest,
    schema: Schema,
    observations: Observation[],
    hashes: Record<string, string>,
    deployments?: Map<string, string>
) {
    const addresses = new Map<string, Address>(),
        states = new Map<string, Cell>()
    const roleAt = (a: Address) => [...addresses].find(([, x]) => a.equals(x))?.[0]
    const contract = (name: string) =>
        schema.contracts.find((c) => c.name === manifest.roles[name]?.contract) ??
        config('Unknown contract ' + name)
    function encode(fields: Field[], values: Values) {
        const resolved: Values = {}
        if (Object.keys(values).length !== fields.length) config('Unexpected field count')
        for (const [k, t] of fields) {
            const v = values[k]
            if (v === undefined) config('Missing field ' + k)
            resolved[k] =
                t === 'address'
                    ? (addresses.get(String(v))?.toRawString() ?? config('Unknown address ' + v))
                    : v
        }
        try {
            return encodeFields(fields, resolved)
        } catch {
            config('Invalid field values')
        }
    }
    function checkState(o: Observation, name: string, expected: Cell, actual: Cell, code: string) {
        if (expected.equals(actual)) return
        const fields = contract(name).storage[1]
        const a = decodeFields(fields, actual),
            e = decodeFields(fields, expected)
        for (const [k] of fields) if (e[k] !== a[k]) mismatch(item, o, '/' + name + '/' + k, e[k], a[k], code)
        integrity('TRACE_LAYOUT', o.lt)
    }
    const bindings = new Map<Observation, string>()
    const initialChecks: (() => void)[] = []
    let deploy = 0,
        roots = 0,
        steps = 0
    const deliveries = new Set<string>()
    const key = (o: Observation, lt: string) => o.traceIndex + '/' + lt
    for (const o of observations) {
        const { info, body, init } = incoming(o)
        const d = o.raw.description
        if (d.type !== 'generic' || d.computePhase.type !== 'vm') integrity('TRACE_PHASE', o.lt)
        if (init) {
            if (
                o.pre ||
                o.parent ||
                body.bits.length ||
                o.actions.length ||
                o.children.length ||
                d.computePhase.exitCode ||
                info.bounced ||
                !init.code?.equals(o.code) ||
                !init.data?.equals(o.post) ||
                init.libraries?.size ||
                init.splitDepth != null ||
                init.special ||
                !contractAddress(0, init).equals(info.dest) ||
                roleAt(info.dest)
            )
                integrity('DEPLOY_INVALID', o.lt)
            const name = o.treasury
                ? Object.keys(manifest.roles).find((n) => manifest.roles[n].treasury === o.wallet)
                : item.deploy[deploy++]
            if (!name || addresses.has(name) || steps) integrity('ROLE_BINDING', o.lt)
            if (!o.treasury) {
                if (!manifest.roles[roleAt(info.src) ?? '']?.treasury) integrity('DEPLOY_SENDER', o.lt)
                const c = contract(name)
                if (hashes[c.name] !== o.code.hash().toString('hex')) integrity('CODE_HASH', o.lt)
                const initial = encode(c.storage[1], item.initial[name])
                initialChecks.push(() => checkState(o, name, initial, o.post, 'INITIAL_MISMATCH'))
                states.set(name, initial)
                deployments?.set(name, info.dest.toRawString())
            }
            addresses.set(name, info.dest)
            continue
        }
        const name = roleAt(info.dest)
        if (o.treasury) {
            // The rejected parent already checked the return address, flags and bounced body
            if (
                !name ||
                manifest.roles[name].treasury !== o.wallet ||
                !info.bounced ||
                !o.parent ||
                !deliveries.delete(key(o, o.lt)) ||
                !d.computePhase.success ||
                d.computePhase.exitCode ||
                o.actions.length ||
                o.children.length ||
                !o.pre?.equals(o.post)
            )
                integrity('TRACE_TREASURY', o.lt)
            continue
        }
        if (!name || deploy !== item.deploy.length || !o.pre || !states.has(name))
            integrity('ROLE_BINDING', o.lt)
        const c = contract(name)
        if (hashes[c.name] !== o.code.hash().toString('hex')) integrity('CODE_HASH', o.lt)
        if (o.parent === null) {
            const root = item.roots[roots++]
            if (
                !root ||
                root.from !== roleAt(info.src) ||
                root.to !== name ||
                info.bounced ||
                (root.bounce ?? false) !== info.bounce ||
                (root.valueNano !== undefined && BigInt(root.valueNano) !== info.value.coins)
            )
                integrity('TRACE_ROOT', o.lt)
            let expected: Cell
            if (root.bodyBoc64) expected = Cell.fromBase64(root.bodyBoc64)
            else {
                const msg = c.inputs.find((m) => m[0] === root.type) ?? config('Unknown input ' + root.type)
                if (root.args?.length !== msg[2].length) config('Incorrect argument count')
                const args = Object.fromEntries(msg[2].map(([n], i) => [n, root.args![i]]))
                expected = beginCell()
                    .storeUint(parseInt(msg[1], 16), 32)
                    .storeSlice(encode(msg[2], args).beginParse())
                    .endCell()
            }
            if (!expected.equals(body)) integrity('TRACE_ROOT_BODY', o.lt)
        } else if (!deliveries.delete(key(o, o.lt))) integrity('TRACE_UNEXPECTED_CHILD', o.lt)
        const children = observations.filter((x) => x.traceIndex === o.traceIndex && x.parent === o.lt)
        if (d.bouncePhase) {
            if (d.computePhase.success || children.length !== 1 || !info.bounce || body.bits.length > 256)
                integrity('BOUNCE_INVALID', o.lt)
            const b = incoming(children[0])
            if (
                !b.info.bounced ||
                b.info.bounce ||
                !b.info.src.equals(info.dest) ||
                !b.info.dest.equals(info.src) ||
                !b.body.equals(beginCell().storeUint(0xffffffff, 32).storeSlice(body.beginParse()).endCell())
            )
                integrity('BOUNCE_BODY', o.lt)
        }
        messageFields(c, body, info.bounced)
        bindings.set(o, name)
        for (const child of o.children) deliveries.add(key(o, child))
        steps++
    }
    if (!steps || roots !== item.roots.length || deliveries.size || deploy !== item.deploy.length)
        integrity('TRACE_INCOMPLETE', item.id)
    const step = (o: Observation) => ({
        traceIndex: o.traceIndex,
        lt: o.lt,
        instance: bindings.get(o),
        parent: o.parent,
        children: o.children
    })
    const all = [...bindings.keys()]
    const coverage = { transactions: observations.length, steps }
    const compare = (oracle: (request: Request) => Reply) => {
        let current: Observation | undefined
        try {
            for (const check of initialChecks) check()
            for (const [o, name] of bindings) {
                current = o
                const { info, body } = incoming(o)
                const d = o.raw.description
                if (d.type !== 'generic' || d.computePhase.type !== 'vm') integrity('TRACE_PHASE', o.lt)
                const c = contract(name)
                const state = states.get(name)!
                checkState(o, name, state, o.pre!, 'PRESTATE_MISMATCH')
                const r = oracle({
                    kind: schema.contracts.indexOf(c) + 1,
                    self: info.dest,
                    sender: info.src,
                    bounced: info.bounced,
                    value: info.value.coins,
                    state,
                    body
                })
                if (r.decision && (!c.errors.includes(r.exit) || !state.equals(r.next) || r.sends.length))
                    integrity('MODEL_REPLY', o.lt)
                if (r.exit !== d.computePhase.exitCode || Boolean(r.decision) === d.computePhase.success)
                    mismatch(item, o, '/' + name + '/exit', r.exit, d.computePhase.exitCode, 'EXIT_MISMATCH')
                checkState(o, name, r.next, o.post, 'STATE_MISMATCH')
                if (r.sends.length !== o.actions.length)
                    mismatch(
                        item,
                        o,
                        '/' + name + '/actions',
                        r.sends.length,
                        o.actions.length,
                        'ACTION_MISMATCH'
                    )
                const children = observations.filter(
                    (x) => x.traceIndex === o.traceIndex && x.parent === o.lt
                )
                if (!d.bouncePhase) {
                    if (children.length !== r.sends.length) integrity('TRACE_DELIVERY', o.lt)
                    for (const [i, s] of r.sends.entries()) {
                        const a = o.actions[i],
                            child = incoming(children[i])
                        const to = roleAt(s.dest)
                        const msg = c.outputs.find(
                            (m) =>
                                s.body.bits.length >= 32 &&
                                parseInt(m[1], 16) === s.body.beginParse().preloadUint(32)
                        )
                        if (
                            !msg ||
                            !manifest.routes.some(
                                (x) =>
                                    x.from === name &&
                                    x.to === to &&
                                    x.type === msg[0] &&
                                    (x.bounce === 'only256') === s.bounce
                            )
                        )
                            config('Undeclared route from ' + name)
                        decodeFields(msg[2], s.body.beginParse().skip(32).asCell())
                        const deliveredNano = child.info.value.coins.toString()
                        const compare = (field: string, expected: unknown, actual: unknown) => {
                            if (expected !== actual)
                                mismatch(
                                    item,
                                    o,
                                    '/' + name + '/actions/' + i + '/' + field,
                                    expected,
                                    actual,
                                    'ACTION_MISMATCH',
                                    { deliveredNano }
                                )
                        }
                        compare('dest', s.dest.toRawString(), a.dest.toRawString())
                        compare('mode', s.mode, a.mode)
                        compare('bounce', s.bounce, a.bounce)
                        compare('body', s.body.hash().toString('hex'), a.body.hash().toString('hex'))
                        compare('valueNano', s.value.toString(), a.value.toString())
                        compare('delivery/bounced', false, child.info.bounced)
                        compare('delivery/bounce', s.bounce, child.info.bounce)
                        compare('delivery/src', info.dest.toRawString(), child.info.src.toRawString())
                        compare('delivery/dest', s.dest.toRawString(), child.info.dest.toRawString())
                        compare(
                            'delivery/body',
                            s.body.hash().toString('hex'),
                            child.body.hash().toString('hex')
                        )
                        if (child.info.value.coins > s.value)
                            compare('delivery/valueNano', s.value.toString(), deliveredNano)
                    }
                }
                states.set(name, r.next)
            }
            return coverage
        } catch (e) {
            if (!(e instanceof ToolError) || e.exit !== 4) throw e
            const o =
                current ??
                observations.find((x) => x.lt === e.details.lt && x.traceIndex === e.details.traceIndex)!
            const index = observations.indexOf(o)
            const path = [o]
            let parent = o.parent
            while (parent !== null) {
                const row = observations.find((x) => x.traceIndex === o.traceIndex && x.lt === parent)!
                path.unshift(row)
                parent = row.parent
            }
            const msg = incoming(o)
            const previous = all[all.indexOf(o) - 1]
            const message = current
                ? messageFields(contract(bindings.get(o)!), msg.body, msg.info.bounced)
                : undefined
            Object.assign(e.details, {
                message: message ?? { type: current ? 'Raw' : 'Deploy' },
                causalPath: path.map(step),
                lastMatchingStep: previous ? step(previous) : null,
                uncheckedSuffix: observations.slice(index + 1).map(step),
                shortestFailingPrefix: observations.slice(0, index + 1).map(step),
                fullTrace: observations.map(step)
            })
            throw e
        }
    }
    return Object.assign(compare, { coverage })
}
