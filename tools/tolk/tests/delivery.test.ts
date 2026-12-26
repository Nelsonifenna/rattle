import test from 'node:test'
import { Ajv2020 } from 'ajv/dist/2020.js'
import reportSchema from '../schemas/report.schema.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
    Address,
    beginCell,
    Cell,
    loadMessage,
    loadShardAccount,
    storeMessage,
    storeShardAccount
} from '@ton/core'
import { json, save, sha } from '../src/proof.ts'
import { deliveryPlan, type Event } from '../src/delivery-queue.ts'
import { linkDeliveries } from '../src/delivery-links.ts'

const clock = 1750000000
const address = (n: number) => new Address(0, Buffer.alloc(32, n))
const original = (destination: number, kind: number, delta: number, lt = 1, sender = 1) =>
    beginCell()
        .store(
            storeMessage({
                info: {
                    type: 'internal',
                    src: address(sender),
                    dest: address(destination),
                    value: { coins: 100000000n },
                    bounce: true,
                    bounced: false,
                    ihrDisabled: true,
                    ihrFee: 0n,
                    forwardFee: 0n,
                    createdAt: clock,
                    createdLt: BigInt(lt)
                },
                body: beginCell().storeUint(0x41444431, 32).storeUint(kind, 8).storeUint(delta, 32).endCell()
            })
        )
        .endCell()
        .toBoc()
        .toString('base64')

function fixture(t: test.TestContext, edit?: (source: string) => string) {
    const cwd = mkdtempSync(join(tmpdir(), 'two counters '))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    execFileSync('acton', ['new', 'fixture', '--template', 'empty', '--name', 'fixture'], { cwd })
    const root = join(cwd, 'fixture')
    cpSync('examples/single/Acton.toml', join(root, 'Acton.toml'))
    cpSync('tests/fixtures/delivery', join(root, 'contracts'), { recursive: true })
    if (edit) {
        const path = join(root, 'contracts/Counter.tolk')
        writeFileSync(path, edit(readFileSync(path, 'utf8')))
    }
    execFileSync('acton', ['build', '--output-boc', 'build/boc'], { cwd: root })
    const code = Cell.fromBoc(readFileSync(join(root, 'build/boc/Counter.boc')))[0]
    const accounts = [2, 3].map((n) => {
        const data = beginCell()
            .storeAddress(address(5 - n))
            .storeUint(0, 32)
            .endCell()
        const shardAccount = beginCell()
            .store(
                storeShardAccount({
                    lastTransactionHash: 0n,
                    lastTransactionLt: 0n,
                    account: {
                        addr: address(n),
                        storageStats: {
                            used: { cells: 4n, bits: 800n },
                            storageExtra: null,
                            lastPaid: clock
                        },
                        storage: {
                            lastTransLt: 0n,
                            balance: { coins: 1000000000n },
                            state: { type: 'active', state: { code, data } }
                        }
                    }
                })
            )
            .endCell()
            .toBoc()
            .toString('base64')
        return { id: n === 2 ? 'a' : 'b', shardAccount, field: { name: 'amount', offset: 267, width: 32 } }
    })
    const events: Event[] = [
        { id: 'start', input: original(2, 1, 7) },
        { id: 'other', input: original(3, 0, 9, 2) },
        { id: 'request', from: 'start', index: 0, role: 'request', after: ['other'] },
        { id: 'reply', from: 'request', index: 0, role: 'return', delay: 30 }
    ]
    const input = {
        schema: 1,
        profile: 'ton-delivery-v1',
        emulator: { clock, seed: '42', acton: '1.2.1' },
        accounts,
        events,
        limits: { steps: 4, schedules: 8 },
        invariant: {
            id: 'two_credits',
            scope: 'final',
            assertion: { path: '/a/amount', op: 'eq', value: '14' }
        }
    }
    function cli(args: string[], status = 0) {
        const r = spawnSync(process.execPath, [resolve('src/cli.ts'), ...args, '--json'], {
            encoding: 'utf8',
            cwd,
            env: { ...process.env, ...(args[0] === 'replay' ? { PATH: '' } : {}) }
        })
        assert.equal(r.status, status, r.stderr + r.stdout.slice(-1500))
        return JSON.parse(r.stdout)
    }
    function run(status = 0) {
        save(join(cwd, 'delivery.json'), input)
        return cli(['snapshot', 'delivery', '--manifest', 'delivery.json'], status)
    }
    return { cwd, input, cli, run }
}

test('A delivery cannot run with an undeclared library in code, data or the body', (t) => {
    const { input, run } = fixture(t)
    input.events = [input.events[1]]
    input.invariant.assertion = { path: '/b/amount', op: 'eq', value: '9' }
    const original = input.accounts[1].shardAccount
    const shard = loadShardAccount(Cell.fromBase64(original).beginParse())
    const state = shard.account!.storage.state
    assert(state.type === 'active')
    const { code, data } = state.state
    const library = beginCell().storeUint(2, 8).storeBuffer(code!.hash()).endCell({ exotic: true })
    const embedded = beginCell().storeRef(library).endCell()
    function rejected() {
        const report = run(5)
        assert.equal(report.error.code, 'SNAPSHOT_LIBRARY_UNDECLARED')
        assert.equal(report.error.message, code!.hash().toString('hex'))
        assert.equal(report.schedules, undefined)
    }
    const valid = run()
    assert.equal(valid.schedules[0].final['/b/amount'], '9')
    for (const change of [
        { code: library },
        { data: library },
        { data: beginCell().storeSlice(data!.beginParse()).storeRef(embedded).endCell() }
    ]) {
        Object.assign(state.state, { code, data }, change)
        input.accounts[1].shardAccount = beginCell()
            .store(storeShardAccount(shard))
            .endCell()
            .toBoc()
            .toString('base64')
        rejected()
    }
    input.accounts[1].shardAccount = original
    const event = input.events[0]
    assert('input' in event)
    const message = loadMessage(Cell.fromBase64(event.input).beginParse())
    message.body = beginCell().storeSlice(message.body.beginParse()).storeRef(embedded).endCell()
    event.input = beginCell().store(storeMessage(message)).endCell().toBoc().toString('base64')
    rejected()
})

test('Reject a delivery before the last storage payment even without a configuration', (t) => {
    const { input, run } = fixture(t)
    input.emulator.clock = clock - 1
    const report = run(5)
    assert.equal(report.error.code, 'SNAPSHOT_ACCOUNT')
    assert.match(report.error.message, /lastPaid exceeds clock/)
    assert.equal(report.schedules, undefined)
})

test('Two saved counters follow the original request and delayed reply in both orders', (t) => {
    const { cwd, input, run, cli } = fixture(t)
    const pinned = json('tests/fixtures/delivery/one.json')
    assert.deepEqual(pinned, { ...input, order: ['other', 'start', 'request', 'reply'] })
    const report = run()
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    assert.equal(valid(report), true, JSON.stringify(valid.errors))
    for (const field of ['bindings', 'versionSelection', 'crossVersion']) {
        assert.equal(valid({ ...report, [field]: {} }), false, field)
    }
    const invalid = structuredClone(report)
    invalid.schedules[0].invariant.outcome = 'PROVED'
    assert.equal(valid(invalid), false)
    assert.equal(report.scheduleCoverage.total, 2)
    assert.equal(report.scheduleCoverage.completed, 2)
    assert.deepEqual(
        report.schedules.map((s: { order: string[] }) => s.order),
        [
            ['start', 'other', 'request', 'reply'],
            ['other', 'start', 'request', 'reply']
        ]
    )
    for (const result of report.schedules) {
        assert.deepEqual(result.final, { '/a/amount': '14', '/b/amount': '16' })
        assert.equal(result.steps.at(-1).time, clock + 30)
        assert.equal(result.steps.at(-1).delay, 30)
        assert.equal(result.pending.length, 0)
        assert.equal(result.links.length, 2)
        assert.equal(result.links[0].delivery, 'confirmed')
        assert.equal(result.links[0].message.hash, result.steps[2].message.hash)
        assert.equal(result.links[0].recipient.hash, result.steps[2].hash)
        assert.equal(result.links[1].returned, true)
        assert.equal(result.links[1].field.changed, true)
        assert.equal(result.invariant.result, 'matched')
        assert.equal(result.invariant.outcome, 'UNKNOWN')
    }
    const selected = report.schedules[1]
    const replay = cli(selected.replay.split(' ').slice(1, -1))
    assert.equal(valid(replay), true, JSON.stringify(valid.errors))
    assert.deepEqual(replay.schedules, [selected])
    assert.equal(replay.scheduleCoverage.scope, 'single-order')
    const file = join(cwd, report.bundle)
    const standalone = json(file)
    const capture = standalone.captures[0]
    for (const damaged of [
        { ...capture, metadata: undefined },
        { ...capture, metadata: { ...capture.metadata, version: 1 } },
        { ...capture, steps: [null] }
    ]) {
        save(file, { ...standalone, captures: [damaged, ...standalone.captures.slice(1)] })
        assert.equal(
            cli(['replay', report.bundle, '--bundle-sha256', sha(readFileSync(file))], 5).error.code,
            'DELIVERY_EVIDENCE'
        )
    }
    const missing = { ...standalone, captures: standalone.captures.slice(0, 2) }
    save(file, missing)
    assert.equal(
        cli(['replay', report.bundle, '--bundle-sha256', sha(readFileSync(file))], 5).error.code,
        'DELIVERY_EVIDENCE'
    )
    assert.equal(
        cli(['replay', report.bundle, '--bundle-sha256', report.bundleSha256], 5).error.code,
        'DELIVERY_EVIDENCE'
    )
    standalone.input.order = ['reply', 'start', 'other', 'request']
    save(file, standalone)
    assert.equal(
        cli(['replay', report.bundle, '--bundle-sha256', sha(readFileSync(file))], 2).error.code,
        'DELIVERY_ORDER'
    )
    input.limits.steps = 2
    const short = run(5)
    assert.equal(short.status, 'fail')
    assert.equal(short.traceCheck, 'incomplete')
    assert.equal(short.error.code, 'DELIVERY_INCOMPLETE')
    assert.equal(valid(short), true, JSON.stringify(valid.errors))
    const interrupted = cli(short.schedules[0].replay.split(' ').slice(1, -1), 5)
    assert.deepEqual(interrupted.schedules, [short.schedules[0]])
    assert.equal(short.scheduleCoverage.interrupted, 2)
    assert.deepEqual(short.scheduleCoverage.untested, { known: true, count: 2 })
    assert.equal(short.schedules[0].firstPending, 'request')
    assert.equal(short.schedules[0].links[0].delivery, 'unconfirmed')
    assert.equal(short.schedules[0].links[0].sender.hash, report.schedules[0].links[0].sender.hash)
    assert.equal(short.schedules[0].invariant.result, 'incomplete')
})

test('An unchecked delivery stays incomplete unless a step already violated the assertion', (t) => {
    const { input, run, cli } = fixture(t)
    input.events = [
        { id: 'start', input: original(2, 0, 7) },
        { id: 'missing', from: 'start', index: 0, role: 'request' }
    ]
    const missing = run(5)
    assert.equal(missing.error.code, 'DELIVERY_INCOMPLETE')
    assert.equal(missing.schedules[0].reason, 'missing send')
    assert.equal(missing.schedules[0].invariant.observations, 0)
    assert.equal(missing.traceCheck, 'incomplete')
    input.invariant.scope = 'each'
    const failed = run(4)
    assert.equal(failed.error.code, 'DELIVERY_INVARIANT')
    assert.equal(failed.schedules[0].invariant.firstFailure, 'start')
    assert.equal(failed.schedules[0].status, 'interrupted')
    input.events = input.events.slice(0, 1)
    Object.assign(input.invariant, { precondition: { path: '/a/amount', op: 'eq', value: '99' } })
    const skipped = run(5)
    assert.equal(skipped.scheduleCoverage.completed, 1)
    assert.equal(skipped.schedules[0].invariant.observations, 0)
    assert.equal(skipped.schedules[0].invariant.result, 'incomplete')
    assert.equal(
        cli(skipped.schedules[0].replay.split(' ').slice(1, -1), 5).error.code,
        'DELIVERY_INCOMPLETE'
    )
})

test('A requested delivery outside the pair leaves the original send pending', (t) => {
    const { input, run } = fixture(t)
    const a = input.accounts[0]
    const shard = loadShardAccount(Cell.fromBase64(a.shardAccount).beginParse())
    const state = shard.account!.storage.state
    assert(state.type === 'active')
    state.state.data = beginCell().storeAddress(address(4)).storeUint(0, 32).endCell()
    a.shardAccount = beginCell().store(storeShardAccount(shard)).endCell().toBoc().toString('base64')
    input.events = [input.events[0], { id: 'outside', from: 'start', index: 0, role: 'request' }]
    const report = run(5)
    assert.equal(report.error.code, 'DELIVERY_INCOMPLETE')
    assert.equal(report.schedules[0].reason, 'recipient outside the schedule')
    assert.equal(report.schedules[0].pending[0].dest, address(4).toRawString())
})

test('Two sends to the same peer arrive in output order', (t) => {
    const { input, run, cli } = fixture(t, (source) =>
        source
            .replace('state.amount += a.delta;', 'state.amount = a.delta;')
            .replace(
                'value: 11000000,\n            body: Add { kind: 0, delta: a.delta }',
                'value: 11000000,\n            body: Add { kind: 0, delta: a.delta + 1 }'
            )
    )
    input.events = [
        { id: 'start', input: original(2, 4, 5) },
        { id: 'two', from: 'start', index: 1, role: 'notification' },
        { id: 'one', from: 'start', index: 0, role: 'notification' }
    ]
    input.invariant.assertion = { path: '/b/amount', op: 'eq', value: '6' }
    const report = run()
    assert.equal(report.scheduleCoverage.total, 1)
    assert.equal(report.schedules.length, 1)
    const [only] = report.schedules
    assert.deepEqual(only.order, ['start', 'one', 'two'])
    assert.equal(only.steps[1].state['/b/amount'], '5')
    assert.equal(only.final['/b/amount'], '6')
    assert.ok(BigInt(only.steps[1].message.createdLt) < BigInt(only.steps[2].message.createdLt))
    assert.deepEqual(cli(only.replay.split(' ').slice(1, -1)).schedules, [only])
    input.limits.schedules = 1
    assert.equal(run().scheduleCoverage.total, 1)
    Object.assign(input, { order: ['start', 'two', 'one'] })
    assert.equal(run(2).error.code, 'DELIVERY_ORDER')
    input.events = input.events.slice(0, 2)
    Object.assign(input, { order: ['start', 'two'] })
    assert.equal(run(2).error.code, 'DELIVERY_ORDER')
})

test('Successive transactions of one sender cannot overtake each other', (t) => {
    const { input, run } = fixture(t)
    input.events = [
        { id: 'later', input: original(2, 2, 6, 11) },
        { id: 'first', input: original(2, 2, 5, 9) },
        { id: 'six', from: 'later', index: 0, role: 'notification' },
        { id: 'five', from: 'first', index: 0, role: 'notification' }
    ]
    input.invariant.assertion = { path: '/b/amount', op: 'eq', value: '11' }
    const report = run()
    assert.equal(report.scheduleCoverage.total, 2)
    assert.deepEqual(
        report.schedules.map((s: { order: string[] }) => s.order),
        [
            ['first', 'later', 'five', 'six'],
            ['first', 'five', 'later', 'six']
        ]
    )
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    input.limits.steps = 1
    const unknown = run(5)
    assert.equal(unknown.scheduleCoverage.total, null)
    assert.deepEqual(unknown.scheduleCoverage.untested, { known: false, count: null })
    assert.equal(valid(unknown), true, JSON.stringify(valid.errors))
    unknown.scheduleCoverage.untested.known = true
    assert.equal(valid(unknown), false)
    input.limits.steps = 4
    for (const order of [
        ['later', 'first', 'six', 'five'],
        ['first', 'later', 'six', 'five']
    ]) {
        Object.assign(input, { order })
        assert.equal(run(2).error.code, 'DELIVERY_ORDER')
    }
})

test('Two outputs to different recipients still have two delivery orders', (t) => {
    const { input, run } = fixture(t, (source) =>
        source.replace('dest: state.peer, value: 11000000', 'dest: contract.getAddress(), value: 11000000')
    )
    input.events = [
        { id: 'start', input: original(2, 4, 5) },
        { id: 'peer', from: 'start', index: 0, role: 'notification' },
        { id: 'self', from: 'start', index: 1, role: 'notification' }
    ]
    input.invariant.assertion = { path: '/b/amount', op: 'eq', value: '5' }
    const report = run()
    assert.equal(report.scheduleCoverage.total, 2)
    assert.equal(report.scheduleCoverage.completed, 2)
    assert.deepEqual(
        report.schedules.map((s: { order: string[] }) => s.order),
        [
            ['start', 'peer', 'self'],
            ['start', 'self', 'peer']
        ]
    )
    input.limits.schedules = 1
    const capped = run()
    assert.equal(capped.scheduleCoverage.total, 2)
    assert.deepEqual(capped.scheduleCoverage.untested, { known: true, count: 1 })
})

test('Message identity includes the header and repeated receipts count once', (t) => {
    const { cwd, input, run } = fixture(t)
    input.events = [
        { id: 'start', input: original(2, 4, 5) },
        { id: 'first', from: 'start', index: 0, role: 'notification' },
        { id: 'second', from: 'start', index: 1, role: 'notification', after: ['first'] }
    ]
    input.invariant.assertion = { path: '/b/amount', op: 'eq', value: '10' }
    const report = run(),
        result = report.schedules[0]
    const [a, b] = result.links
    assert.equal(a.message.body, b.message.body)
    assert.notEqual(a.message.hash, b.message.hash)
    assert.deepEqual([a.index, b.index], [0, 1])
    assert.equal(a.notification, true)
    assert.equal(a.returned, false)
    const saved = json(join(cwd, report.bundle))
    const rows = result.steps.map(
        (s: { event: string; field: { path: string; before: string; after: string } }, i: number) => ({
            ...s,
            transaction: Cell.fromBase64(saved.captures[i].steps[0].raw_transaction)
        })
    )
    assert.equal(linkDeliveries([...rows, rows[2]]).filter((x) => x.delivery === 'confirmed').length, 2)
    const partial = linkDeliveries(rows.slice(0, 2))
    assert.equal(partial[0].delivery, 'confirmed')
    assert.equal(partial[1].delivery, 'unconfirmed')
    assert.equal(partial[1].recipient, undefined)
})

test('The bounce flag requests a return, the bounced flag identifies one', (t) => {
    const { input, run } = fixture(t)
    input.events = [
        { id: 'start', input: original(2, 5, 7) },
        { id: 'reject', from: 'start', index: 0, role: 'request' },
        { id: 'bounce', from: 'reject', index: 0, role: 'return' }
    ]
    input.invariant.assertion.value = '107'
    const result = run().schedules[0]
    assert.equal(result.links[0].message.bounce, true)
    assert.equal(result.links[0].message.bounced, false)
    assert.deepEqual(result.links[0].compute, { success: false, exit: 409 })
    assert.equal(result.links[0].field.changed, false)
    assert.equal(result.links[1].message.bounce, false)
    assert.equal(result.links[1].message.bounced, true)
    assert.equal(result.links[1].returned, true)
    assert.deepEqual(result.final, { '/a/amount': '107', '/b/amount': '0' })
    assert.deepEqual(result.pending, [])
    input.invariant.assertion.value = '7'
    const bad = run(4)
    assert.equal(bad.schedules[0].invariant.outcome, 'COUNTEREXAMPLE')
})

test('Discarded prefixes spend the same step budget as selected orders', () => {
    const events: Event[] = Array.from({ length: 8 }, (_, i) => ({ id: 'm' + i, input: 'm' + i }))
    events.push({ id: 'send', input: 'a' }, { id: 'receive', from: 'send', index: 1, role: 'request' })
    const message = { src: 'a', dest: 'b', createdLt: '2' }
    const outputs = new Map([
        [0, message],
        [1, { ...message, createdLt: '3' }]
    ])
    let calls = 0
    const run = {
        start: 0,
        stepLimit: 10,
        header: (id: string) => ({ src: 'external-' + id, dest: id === 'a' ? 'a' : 'b', createdLt: '1' }),
        advance: (state: number, event: Event) => {
            calls++
            return { state: state + 1, sent: event.id === 'send' ? outputs : undefined }
        }
    }
    const plan = deliveryPlan(events, 1, undefined, run)
    assert.equal(calls, 10)
    assert.deepEqual(plan.search, { attempts: 10, limit: 10, exhausted: true })
    assert.equal(plan.total, null)
    assert.deepEqual(plan.schedules, [])
    assert.throws(() => deliveryPlan(events.slice(-2), 1, undefined, run), { code: 'DELIVERY_ORDER' })
})

test('A legal order can start after the search has run out of attempts', () => {
    const events: Event[] = [
        { id: 'a', input: 'a' },
        { id: 'b', input: 'b' },
        { id: 'receipt', from: 'b', index: 0, role: 'request' }
    ]
    const run = {
        start: 0,
        stepLimit: 3,
        header: (src: string) => ({ src, dest: 'sender', createdLt: '1' }),
        advance: (state: number, event: Event) => ({
            state: state + 1,
            sent:
                'input' in event
                    ? new Map([[0, { src: 'sender', dest: 'peer', createdLt: String(state + 2) }]])
                    : undefined
        })
    }
    const limited = deliveryPlan(events, 1, undefined, run)
    assert.deepEqual(limited.search, { attempts: 3, limit: 3, exhausted: true })
    assert.equal(limited.total, null)
    assert.deepEqual(limited.schedules, [])
    const order = ['b', 'a', 'receipt']
    const selected = deliveryPlan(events, 1, order, run)
    assert.deepEqual(selected.search, { attempts: 3, limit: 3, exhausted: false })
    assert.equal(selected.total, 1)
    const full = deliveryPlan(events, 3, undefined, run)
    assert.equal(full.total, 2)
    assert.deepEqual(
        full.schedules.map((s) => s.order),
        [order, ['b', 'receipt', 'a']]
    )
})

test('A search limit leaves the number of untested schedules unknown', (t) => {
    const { input, run } = fixture(t)
    input.events = [
        { id: 'x', input: original(3, 0, 9) },
        { id: 'y', input: original(3, 0, 10, 2, 4) },
        { id: 'send', input: original(2, 4, 5) },
        { id: 'receive', from: 'send', index: 1, role: 'notification' }
    ]
    input.limits = { steps: 4, schedules: 1 }
    const report = run(5)
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    assert.equal(valid(report), true, JSON.stringify(valid.errors))
    assert.equal(report.error.code, 'DELIVERY_SEARCH_LIMIT')
    assert.equal(report.traceCheck, 'incomplete')
    assert.equal(report.bundle, undefined)
    assert.deepEqual(report.schedules, [])
    const coverage = report.scheduleCoverage
    assert.deepEqual(coverage.search, { attempts: 4, limit: 4, exhausted: true })
    assert.equal(coverage.total, null)
    assert.equal(coverage.selected, 0)
    assert.deepEqual(coverage.untested, { known: false, count: null })
    coverage.search.exhausted = false
    assert.equal(valid(report), false)
})

test('A completed order and its counterexample survive a later search limit', (t) => {
    const { input, run, cli } = fixture(t)
    input.events = [
        { id: 'first', input: original(2, 2, 1) },
        { id: 'second', input: original(2, 2, 2, 2, 4) },
        { id: 'third', input: original(3, 0, 2), after: ['second'] },
        { id: 'credit', input: original(3, 0, 3, 2), after: ['third'] },
        { id: 'receive', from: 'first', index: 0, role: 'notification', after: ['credit'] }
    ]
    input.limits = { steps: 5, schedules: 2 }
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    for (const status of [5, 4]) {
        input.invariant.assertion.value = status === 5 ? '3' : '4'
        const report = run(status)
        assert.equal(valid(report), true, JSON.stringify(valid.errors))
        assert.equal(report.error.code, status === 5 ? 'DELIVERY_SEARCH_LIMIT' : 'DELIVERY_INVARIANT')
        assert.deepEqual(report.scheduleCoverage.search, { attempts: 10, limit: 10, exhausted: true })
        assert.equal(report.scheduleCoverage.completed, 1)
        assert.equal(report.scheduleCoverage.total, null)
        const [only] = report.schedules
        assert.deepEqual(only.order, ['first', 'second', 'third', 'credit', 'receive'])
        const replay = cli(only.replay.split(' ').slice(1, -1), status === 5 ? 0 : 4)
        assert.deepEqual(replay.schedules, [only])
        assert.equal(replay.scheduleCoverage.search.exhausted, false)
    }
})

test('An unsupported output in the next order keeps the first result and its replay', (t) => {
    const { cwd, input, run, cli } = fixture(t, (source) =>
        source.replace(
            'state.amount += a.delta;',
            `state.amount += a.delta;
    if (state.amount == 9) {
        createExternalLogMessage({ dest: createAddressNone(), body: a }).send(SEND_MODE_REGULAR);
    }`
        )
    )
    input.events = [
        { id: 'seven', input: original(3, 0, 7) },
        { id: 'nine', input: original(3, 0, 9, 2, 4) }
    ]
    input.invariant.scope = 'each'
    input.invariant.assertion = { path: '/b/amount', op: 'lte', value: '10' }
    input.limits = { steps: 2, schedules: 1 }
    const first = run(4)
    assert.equal(first.schedules[0].invariant.firstFailure, 'nine')
    assert.equal(first.scheduleCoverage.total, 2)
    input.limits.schedules = 8
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    for (const status of [4, 2]) {
        input.invariant.assertion.value = status === 4 ? '10' : '16'
        const report = run(status)
        assert.equal(valid(report), true, JSON.stringify(valid.errors))
        assert.deepEqual(json(join(cwd, report.report)), report)
        assert.equal(report.error.code, status === 4 ? 'DELIVERY_INVARIANT' : 'UNSUPPORTED')
        assert.equal(report.traceCheck, status === 4 ? 'mismatch' : 'incomplete')
        const coverage = report.scheduleCoverage
        assert.equal(coverage.total, null)
        assert.equal(coverage.search.attempts, 3)
        assert.equal(coverage.search.exhausted, false)
        assert.equal(coverage.search.error.code, 'UNSUPPORTED')
        assert.match(coverage.search.error.message, /outgoing message/)
        assert.deepEqual(coverage.untested, { known: false, count: null })
        assert.equal(coverage.selected, 1)
        assert.equal(coverage.completed, 1)
        assert.equal(coverage.interrupted, 0)
        assert.equal(report.schedules.length, 1)
        const [only] = report.schedules
        assert.deepEqual(only.order, ['seven', 'nine'])
        assert.equal(only.invariant.firstFailure, status === 4 ? 'nine' : undefined)
        const replay = cli(only.replay.split(' ').slice(1, -1), status === 4 ? 4 : 0)
        assert.deepEqual(replay.schedules, [only])
        assert.equal(replay.scheduleCoverage.total, 1)
        assert.equal(replay.scheduleCoverage.search.error, undefined)
    }
    input.events.reverse()
    const blocked = run(2)
    assert.equal(blocked.error.code, 'UNSUPPORTED')
    assert.equal(blocked.schedules, undefined)
    assert.equal(blocked.bundle, undefined)
})

test('A later clock overflow keeps the counterexample from the completed order', (t) => {
    const { input, run, cli } = fixture(t)
    input.events = [
        { id: 'send', input: original(2, 2, 11) },
        { id: 'late', input: original(3, 0, 1), delay: 0xffffffff - clock },
        { id: 'receipt', from: 'send', index: 0, role: 'notification', delay: 1, after: ['late'] }
    ]
    input.invariant.assertion = { path: '/a/amount', op: 'lte', value: '10' }
    const report = run(4)
    assert.equal(report.error.code, 'DELIVERY_INVARIANT')
    assert.equal(report.scheduleCoverage.search.error.code, 'DELIVERY_CLOCK')
    assert.equal(report.scheduleCoverage.total, null)
    assert.equal(report.schedules.length, 1)
    const [only] = report.schedules
    assert.deepEqual(only.order, ['send', 'late', 'receipt'])
    assert.equal(only.invariant.firstFailure, 'final')
    assert.deepEqual(cli(only.replay.split(' ').slice(1, -1), 4).schedules, [only])
})

test('A violation before an error in the same order keeps an interrupted counterexample', (t) => {
    const { cwd, input, run, cli } = fixture(t, (source) =>
        source.replace(
            'state.amount += a.delta;',
            `state.amount += a.delta;
    if (state.amount == 20) {
        createExternalLogMessage({ dest: createAddressNone(), body: a }).send(SEND_MODE_REGULAR);
    }`
        )
    )
    input.events = [
        { id: 'eleven', input: original(3, 0, 11) },
        { id: 'nine', input: original(3, 0, 9, 2, 4) },
        { id: 'p', input: original(3, 0, 1, 3, 5) },
        { id: 'q', input: original(3, 0, 2, 4, 6) }
    ]
    input.invariant.scope = 'each'
    input.invariant.assertion = { path: '/b/amount', op: 'lte', value: '10' }
    input.limits = { steps: 4, schedules: 8 }
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    for (const order of [undefined, ['eleven', 'nine', 'q', 'p']]) {
        if (order) Object.assign(input, { order })
        const report = run(4)
        assert.equal(valid(report), true, JSON.stringify(valid.errors))
        assert.deepEqual(json(join(cwd, report.report)), report)
        assert.equal(report.error.code, 'DELIVERY_INVARIANT')
        assert.equal(report.traceCheck, 'mismatch')
        assert.equal(report.scheduleCoverage.scope, order ? 'single-order' : 'declared-events')
        assert.equal(report.scheduleCoverage.total, null)
        assert.equal(report.scheduleCoverage.completed, 0)
        assert.equal(report.scheduleCoverage.interrupted, 1)
        assert.equal(report.scheduleCoverage.search.error.code, 'UNSUPPORTED')
        assert.equal(report.schedules.length, 1)
        const [only] = report.schedules
        assert.deepEqual(only.order, order ?? ['eleven', 'nine', 'p', 'q'])
        assert.equal(only.status, 'interrupted')
        assert.equal(only.firstPending, 'nine')
        assert.equal(only.steps.length, 1)
        assert.equal(only.invariant.firstFailure, 'eleven')
        const replay = cli(only.replay.split(' ').slice(1, -1), 4)
        assert.deepEqual(replay.schedules, [only])
        assert.equal(replay.scheduleCoverage.search.error, undefined)
    }

    delete (input as { order?: string[] }).order
    input.invariant.assertion.value = '15'
    const clean = run(2)
    assert.equal(clean.error.code, 'UNSUPPORTED')
    assert.equal(clean.schedules, undefined)
    assert.equal(clean.bundle, undefined)
})

test('An interrupted selected order repairs an impossible unexecuted tail so replay succeeds', (t) => {
    const { input, run, cli } = fixture(t, (source) =>
        source.replace(
            'state.amount += a.delta;',
            `state.amount += a.delta;
    if (state.amount == 9) {
        createExternalLogMessage({ dest: createAddressNone(), body: a }).send(SEND_MODE_REGULAR);
    }`
        )
    )
    input.events = [
        { id: 'start', input: original(2, 4, 11) },
        { id: 'bad', input: original(3, 0, 9, 1, 4) },
        { id: 'one', from: 'start', index: 0, role: 'notification' },
        { id: 'two', from: 'start', index: 1, role: 'notification' }
    ]
    input.invariant.scope = 'each'
    input.invariant.assertion = { path: '/a/amount', op: 'lte', value: '10' }
    input.limits = { steps: 4, schedules: 8 }
    Object.assign(input, { order: ['start', 'bad', 'two', 'one'] })
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    const report = run(4)
    assert.equal(valid(report), true, JSON.stringify(valid.errors))
    assert.equal(report.error.code, 'DELIVERY_INVARIANT')
    assert.equal(report.scheduleCoverage.search.error.code, 'UNSUPPORTED')
    assert.equal(report.schedules.length, 1)
    const [only] = report.schedules
    assert.deepEqual(only.order, ['start', 'bad', 'one', 'two'])
    assert.equal(only.status, 'interrupted')
    assert.equal(only.firstPending, 'bad')
    assert.equal(only.steps.length, 1)
    assert.equal(only.invariant.firstFailure, 'start')
    const replay = cli(only.replay.split(' ').slice(1, -1), 4)
    assert.deepEqual(replay.schedules, [only])
})

test('A violation before a clock overflow in a later order keeps both orders and replays the failure', (t) => {
    const { input, run, cli } = fixture(t)
    input.events = [
        { id: 'send', input: original(2, 2, 11) },
        { id: 'late', input: original(3, 0, 1), delay: 0xffffffff - clock },
        { id: 'receipt', from: 'send', index: 0, role: 'notification', delay: 1, after: ['late'] }
    ]
    Object.assign(input.invariant, {
        id: 'b-zero-while-a-zero',
        scope: 'each',
        precondition: { path: '/a/amount', op: 'eq', value: '0' },
        assertion: { path: '/b/amount', op: 'eq', value: '0' }
    })
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    const report = run(4)
    assert.equal(valid(report), true, JSON.stringify(valid.errors))
    assert.equal(report.error.code, 'DELIVERY_INVARIANT')
    assert.equal(report.scheduleCoverage.search.error.code, 'DELIVERY_CLOCK')
    assert.equal(report.scheduleCoverage.total, null)
    assert.equal(report.scheduleCoverage.completed, 1)
    assert.equal(report.scheduleCoverage.interrupted, 1)
    assert.equal(report.schedules.length, 2)
    const [matched, violated] = report.schedules
    assert.deepEqual(matched.order, ['send', 'late', 'receipt'])
    assert.equal(matched.invariant.result, 'matched')
    assert.deepEqual(violated.order, ['late', 'send', 'receipt'])
    assert.equal(violated.status, 'interrupted')
    assert.equal(violated.firstPending, 'receipt')
    assert.equal(violated.steps.length, 2)
    assert.equal(violated.invariant.firstFailure, 'late')
    assert.deepEqual(cli(violated.replay.split(' ').slice(1, -1), 4).schedules, [violated])
})

test('A violation before the search limit keeps the interrupted counterexample and its replay', (t) => {
    const { input, run, cli } = fixture(t)
    input.events = [
        { id: 'x', input: original(3, 0, 9) },
        { id: 'y', input: original(3, 0, 10, 2, 4) },
        { id: 'send', input: original(2, 4, 5) },
        { id: 'receive', from: 'send', index: 1, role: 'notification' }
    ]
    input.invariant.scope = 'each'
    input.invariant.assertion = { path: '/b/amount', op: 'lte', value: '6' }
    input.limits = { steps: 4, schedules: 1 }
    const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
    const report = run(4)
    assert.equal(valid(report), true, JSON.stringify(valid.errors))
    assert.equal(report.error.code, 'DELIVERY_INVARIANT')
    assert.equal(report.traceCheck, 'mismatch')
    assert.equal(report.scheduleCoverage.search.exhausted, true)
    assert.equal(report.scheduleCoverage.total, null)
    assert.equal(report.scheduleCoverage.completed, 0)
    assert.equal(report.scheduleCoverage.interrupted, 1)
    assert.equal(report.schedules.length, 1)
    const [only] = report.schedules
    assert.equal(only.status, 'interrupted')
    assert.equal(only.invariant.firstFailure, 'x')
    assert.deepEqual(cli(only.replay.split(' ').slice(1, -1), 4).schedules, [only])
})

test('Replay rejects a truncated violating bundle instead of reporting a step limit', (t) => {
    const { cwd, input, run, cli } = fixture(t)
    input.events = [
        { id: 'eleven', input: original(3, 0, 11) },
        { id: 'two', input: original(3, 0, 2, 2, 4) }
    ]
    input.invariant.scope = 'each'
    input.invariant.assertion = { path: '/b/amount', op: 'lte', value: '10' }
    input.limits = { steps: 2, schedules: 1 }
    const report = run(4)
    const bundlePath = join(cwd, report.bundle)
    const truncated = json(bundlePath)
    assert.equal(truncated.captures.length, 2)
    truncated.captures = truncated.captures.slice(0, 1)
    const damagedPath = join(cwd, 'truncated-delivery.json')
    save(damagedPath, truncated)
    const replayed = cli(
        ['replay', 'truncated-delivery.json', '--bundle-sha256', sha(readFileSync(damagedPath))],
        5
    )
    assert.equal(replayed.error.code, 'DELIVERY_EVIDENCE')
    assert.match(replayed.error.message, /Missing capture/)
    assert.equal(replayed.schedules, undefined)
})

test('The delivery plan stops after an error and keeps completed orders', () => {
    const events = [
        { id: 'a', input: 'a' },
        { id: 'b', input: 'b' },
        { id: 'c', input: 'c' }
    ]
    let calls = 0
    const boom = new Error('boom')
    const plan = deliveryPlan(events, 6, undefined, {
        start: 0,
        header: (dest) => ({ src: 'sender', dest, createdLt: '1' }),
        advance: (state, event) => {
            calls++
            if (calls === 4 && event.id === 'c') throw boom
            return { state: state + 1 }
        }
    })
    assert.equal(plan.error, boom)
    assert.equal(plan.total, null)
    assert.equal(plan.search.attempts, 4)
    assert.equal(plan.search.exhausted, false)
    assert.deepEqual(
        plan.schedules.map((s) => s.order),
        [['a', 'b', 'c']]
    )
    assert.throws(
        () =>
            deliveryPlan(events, 6, undefined, {
                start: 0,
                header: (dest) => ({ src: 'sender', dest, createdLt: '1' }),
                advance: () => {
                    throw boom
                }
            }),
        /boom/
    )
})

test('The delivery plan counts unselected orders without executing them', () => {
    const events = [
        { id: 'a', input: 'a' },
        { id: 'b', input: 'b' },
        { id: 'reply', from: 'a', index: 0, role: 'return' as const }
    ]
    const run = {
        start: 0,
        header: (dest: string) => ({ src: 'sender', dest, createdLt: '1' }),
        advance: (state: number) => ({ state: state + 1 })
    }
    const plan = deliveryPlan(events, 1, undefined, run)
    assert.equal(plan.total, 3)
    assert.equal(plan.schedules.length, 1)
    assert.equal(plan.schedules[0].state, 3)
    assert.throws(() => deliveryPlan(events, 1, ['reply', 'a', 'b'], run), /Unexpected delivery/)
    assert.throws(
        () => deliveryPlan([...events, { ...events[2], id: 'copy' }], 1, undefined, run),
        /Duplicate receipt/
    )
    assert.throws(() => deliveryPlan([{ id: 'a', input: 'a', after: ['a'] }], 1, undefined, run), /Cyclic/)
})

test('An omitted receipt can prevent a later send from reaching the same peer', () => {
    const events: Event[] = [
        { id: 'a', input: 'first' },
        { id: 'b', input: 'second' },
        { id: 'receive', from: 'a', index: 0, role: 'request' }
    ]
    const run = {
        start: 0,
        header: (src: string) => ({ src, dest: 'account', createdLt: '1' }),
        advance: (state: number, event: Event) => ({
            state: state + 1,
            sent:
                'input' in event
                    ? new Map([[0, { src: 'account', dest: 'peer', createdLt: String(10 + state) }]])
                    : undefined
        })
    }
    const full = deliveryPlan(events, 8, undefined, run)
    assert.equal(full.total, 2)
    assert.deepEqual(
        full.schedules.map((s) => s.order),
        [
            ['a', 'b', 'receive'],
            ['a', 'receive', 'b']
        ]
    )
    for (const cap of [1, 2]) {
        const partial = deliveryPlan(events, cap, undefined, run)
        assert.equal(partial.total, null)
        assert.deepEqual(partial.schedules, full.schedules.slice(0, cap))
    }
})

test('A later call can choose a different recipient after another delivery', () => {
    const events: Event[] = [
        { id: 'change', input: 'first' },
        { id: 'send', input: 'second' },
        { id: 'a', from: 'send', index: 0, role: 'request', after: ['change'] },
        { id: 'b', from: 'send', index: 1, role: 'request', after: ['change'] }
    ]
    const run = {
        start: false,
        header: (src: string) => ({ src, dest: 'account', createdLt: '1' }),
        advance: (state: boolean, event: Event) => {
            if (event.id !== 'send') return { state: state || event.id === 'change' }
            return {
                state,
                sent: new Map([
                    [0, { src: 'account', dest: 'peer', createdLt: '9007199254740992' }],
                    [1, { src: 'account', dest: state ? 'peer' : 'account', createdLt: '9007199254740993' }]
                ])
            }
        }
    }
    const plan = deliveryPlan(events, 8, undefined, run)
    assert.equal(plan.total, 3)
    assert.deepEqual(
        plan.schedules.map((s) => s.order),
        [
            ['change', 'send', 'a', 'b'],
            ['send', 'change', 'a', 'b'],
            ['send', 'change', 'b', 'a']
        ]
    )
    const limited = deliveryPlan(events, 1, undefined, run)
    assert.equal(limited.schedules.length, 1)
    assert.equal(limited.total, null)
    const cycle = [...events.slice(0, 2), { ...events[2], after: ['change', 'b'] }, events[3]]
    assert.deepEqual(
        deliveryPlan(cycle, 1, undefined, run).schedules.map((s) => s.order),
        [['send', 'change', 'b', 'a']]
    )
})
