import test from 'node:test'
import { Ajv2020 } from 'ajv/dist/2020.js'
import reportSchema from '../schemas/report.schema.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
    mkdtempSync,
    rmSync,
    readFileSync,
    writeFileSync,
    cpSync,
    mkdirSync,
    existsSync,
    symlinkSync,
    renameSync,
    unlinkSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import {
    Address,
    beginCell,
    Cell,
    loadTransaction,
    storeTransaction,
    loadShardAccount,
    storeShardAccount
} from '@ton/core'
import { sha, save, json } from '../src/proof.ts'
import { manifest, loadCase } from '../src/snapshot-input.ts'
import { runActon } from '../src/snapshot-acton.ts'
import { observeFields } from '../src/snapshot-fields.ts'
import { validateSteps } from '../src/snapshot-trace.ts'
import type { RawStep, RequiredField } from '../src/snapshot-types.ts'
import { ToolError } from '../src/types.ts'

const failure = (exit: number) => (e: unknown) => e instanceof ToolError && e.exit === exit
function counter(t: test.TestContext, sends: boolean | 'seeded' = false, extraMode?: number, width = 32) {
    const cwd = mkdtempSync(join(tmpdir(), 'snapshot test '))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    // Remove the contract sources after compilation so the runner has only the saved cells
    execFileSync('acton', ['new', 'fixture', '--template', 'empty', '--name', 'fixture'], { cwd })
    const fixture = join(cwd, 'fixture')
    cpSync('examples/single/contracts', join(fixture, 'contracts'), { recursive: true })
    cpSync('examples/single/Acton.toml', join(fixture, 'Acton.toml'))
    if (width !== 32) {
        const types = join(fixture, 'contracts/types.tolk')
        writeFileSync(types, readFileSync(types, 'utf8').replace('n: uint32', 'n: uint' + width))
    }
    if (sends) {
        const file = join(fixture, 'contracts/Counter.tolk')
        const source = readFileSync(file, 'utf8')
        writeFileSync(
            file,
            source.replace(
                'contract.setData(s.toCell());',
                `contract.setData(s.toCell());
    ${sends === 'seeded' ? 'if (a.q == 2 && random.range(2) == 0) { return; }' : ''}
    if (a.q == 2) {
        reserveGramsOnBalance(500000000, RESERVE_MODE_EXACT_AMOUNT);
        ${
            extraMode === undefined
                ? ''
                : `createMessage({
            bounce: BounceMode.NoBounce,
            dest: in.senderAddress,
            value: 12000000,
            body: a
        }).send(${extraMode});`
        }
    }
    createMessage({
        bounce: BounceMode.NoBounce,
        dest: in.senderAddress,
        value: 10000000,
        body: a
    }).send(a.q == 2 ? SEND_MODE_CARRY_ALL_BALANCE : SEND_MODE_REGULAR);`
            )
        )
    }
    execFileSync('acton', ['build', '--output-boc', 'build/boc'], { cwd: fixture })
    function boc(file: string, cell: Cell) {
        const bytes = cell.toBoc()
        writeFileSync(join(cwd, file), bytes)
        return { file, sha256: sha(bytes), hash: cell.hash().toString('hex') }
    }
    const sender = new Address(0, Buffer.alloc(32, 1)),
        address = new Address(0, Buffer.alloc(32, 2)).toRawString()
    const code = boc('counter.boc', Cell.fromBoc(readFileSync(join(fixture, 'build/boc/Counter.boc')))[0])
    rmSync(fixture, { recursive: true })
    const data = boc(
        'initial.boc',
        beginCell()
            .storeAddress(sender)
            .storeUint(0, 64 + width)
            .endCell()
    )
    const account = {
        type: 'active',
        network: 'local',
        balance: '1000000000',
        address,
        code,
        data,
        origin: { source: 'synthetic', capturedAt: '2026-12-22T00:00:00Z' }
    }
    const messages = [1, 2].map((q) => ({
        sender: sender.toRawString(),
        destination: address,
        value: '100000000',
        bounce: false,
        body: boc(
            q + '.boc',
            beginCell().storeUint(0x41444431, 32).storeUint(q, 64).storeUint(7, 32).endCell()
        )
    }))
    const input = {
        schema: 1,
        profile: 'ton-snapshot-v1',
        assumptions: [],
        decoder: 'decoder.mjs',
        model: 'main.rt',
        emulator: { clock: 1750000000, seed: '42', acton: '1.2.1' },
        cases: [{ id: 'counter', account, messages }]
    }
    return { cwd, input, account }
}

test('Counter starts at the saved address and carries the full shard into step two', (t) => {
    const { cwd, input, account } = counter(t)
    const sender = Address.parse(input.cases[0].messages[0].sender)
    const spec = manifest(JSON.stringify(input))
    const c = loadCase(cwd, spec.cases[0])
    const { steps } = runActon(c, spec.emulator)
    const result = validateSteps(c, steps, spec.emulator)
    assert.equal(result.length, 2)
    assert(result[0].pre.equals(c.data))
    assert(result[0].post.equals(result[1].pre))
    assert.equal(
        result[1].post
            .beginParse()
            .skip(267 + 64)
            .loadUint(32),
        14
    )
    const check = (changes: Partial<typeof c>) =>
        assert.throws(() => validateSteps({ ...c, ...changes }, steps, spec.emulator), failure(5))
    check({ code: Cell.EMPTY })
    check({ data: Cell.EMPTY })
    for (const edit of [{ balance: '1' }, { address: sender.toRawString() }])
        check({ spec: { ...c.spec, account: { ...c.spec.account, ...edit } } })
    for (const edit of [
        { shard_account_before: steps[0].shard_account_before },
        { actions: null },
        { lt: '1' }
    ])
        assert.throws(() => validateSteps(c, [steps[0], { ...steps[1], ...edit }], spec.emulator), failure(5))
    assert.throws(() => validateSteps(c, steps.slice(1), spec.emulator), failure(5))
    assert.throws(() => manifest(JSON.stringify({ ...input, profile: 'ton-internal-v1' })), failure(2))
    input.cases[0].messages[0].destination = sender.toRawString()
    assert.throws(() => manifest(JSON.stringify(input)), failure(2))
    input.cases[0].messages[0].destination = account.address
    account.type = 'frozen'
    assert.throws(() => manifest(JSON.stringify(input)), failure(2))
    writeFileSync(join(cwd, 'initial.boc'), Cell.EMPTY.toBoc())
    assert.throws(() => loadCase(cwd, c.spec), failure(5))
})
test('Only snapshot run accepts --manifest with --dev', () => {
    for (const args of [
        ['snapshot', 'run', '--manifest', 'snapshot.json'],
        ['check', '--dev'],
        ['check', '--manifest', 'snapshot.json']
    ]) {
        const r = spawnSync(process.execPath, [resolve('src/cli.ts'), ...args, '--json'], {
            encoding: 'utf8'
        })
        assert.equal(r.status, 2, r.stderr)
        assert.equal(JSON.parse(r.stdout).error.code, 'USAGE')
    }
})

// CI runs the driver tests before installing Rattle
// The compiler stub copies a shell oracle into the same cache as a development build
function project(t: test.TestContext, sends: boolean | 'seeded' = false, extraMode?: number) {
    const { cwd, input } = counter(t, sends, extraMode)
    const tool = join(cwd, 'tool'),
        build = join(cwd, 'source/rattle/build')
    mkdirSync(build, { recursive: true })
    for (const dir of ['src', 'schemas']) cpSync(dir, join(tool, dir), { recursive: true })
    cpSync('fixtures/baseline.json', join(tool, 'fixtures/baseline.json'))
    symlinkSync(resolve('node_modules'), join(tool, 'node_modules'))
    for (const dir of [tool, build]) writeFileSync(join(dir, 'REVISION'), 'a'.repeat(40))
    writeFileSync(
        join(build, 'rattle'),
        `#!/bin/sh
set -eu
test "$1" = build && test "$2" = --unproved || exit 1
while test "$1" != --output; do shift; done
for arg do
    case "$arg" in
        oracle=*) path=\${arg#oracle=}; cp "\${path%%,*}" "$2" ;;
    esac
done
chmod +x "$2"
`,
        { mode: 0o700 }
    )
    const main = join(cwd, 'main.rt'),
        decoder = join(cwd, input.decoder),
        file = join(cwd, 'snapshot.json')
    writeFileSync(main, '#!/bin/sh\necho "$(($1 + $2))"\n')
    writeFileSync(
        decoder,
        `
export const state = cell => ({'/counter/n':String(cell.beginParse().skip(331).loadUint(32))})
export function request(body, message) {
    const s = body.beginParse().skip(32)
    return {q:String(s.loadUintBig(64)), delta:String(s.loadUint(32)), destination:message.sender}
}
export const args = (state, request) => [state['/counter/n'], request.delta]
export function predict(value, state, {q,destination}) {
    const modes = q === '2' ? ${extraMode === undefined ? "['128']" : `['${extraMode}', '128']`} : ['0']
    return {
        state:{'/counter/n':value}, exit:0,
        sends:modes.map(mode => ({q,destination,mode,bounce:'false'}))
    }
}
export const send = ({body,destination,mode,bounce}) => ({
    q:String(body.beginParse().skip(32).loadUintBig(64)), destination, mode:String(mode), bounce:String(bounce)
})
`
    )
    save(file, input)
    function cli(args: string[], exit: number) {
        const offline = args[0] === 'replay'
        const r = spawnSync(process.execPath, [join(tool, 'src/cli.ts'), ...args, '--json'], {
            encoding: 'utf8',
            cwd,
            env: {
                ...process.env,
                RATTLE_SOURCE: offline ? '/absent' : join(cwd, 'source'),
                PATH: offline ? '' : process.env.PATH
            }
        })
        assert.equal(r.status, exit, r.stderr + r.stdout)
        return JSON.parse(r.stdout)
    }
    const run = (exit: number) => cli(['snapshot', 'run', '--manifest', 'snapshot.json', '--dev'], exit)
    return { cwd, input, file, main, decoder, run, cli }
}

test('Required fields distinguish a missing path from a step without a reply', (t) => {
    const { cwd, decoder, input, file, run, cli } = project(t)
    const count = { path: '/counter/n', when: 'always', sources: ['model', 'local'] }
    const reply = { path: '/sends/0/q', when: 'sent', sources: ['model', 'local'] }
    const manifest = { ...input, requiredFields: [count, reply] }
    save(file, manifest)
    const code = `
export const state = cell => ({'/counter/n':String(cell.beginParse().skip(331).loadUint(32))})
export const request = body => ({delta:String(body.beginParse().skip(96).loadUint(32))})
export const args = (state, request) => [state['/counter/n'], request.delta]
export const predict = value => ({state:{'/counter/n':value}, exit:0, sends:[]})
`
    writeFileSync(decoder, code)
    const matched = run(0)
    const rows = matched.coverage.counter.observations
    assert.deepEqual(matched.coverage.counter.comparisons, { local: 2, saved: 0 })
    assert.equal(rows[1].requiredFields[0].model, '14')
    assert.equal(rows[1].requiredFields[0].local, '14')
    assert.equal(rows[1].requiredFields[1].status, 'not-applicable')
    assert.deepEqual(matched.coverage.counter.uncheckedSteps, [])
    const replay = cli(
        ['replay', matched.bundle, '--case', 'counter', '--bundle-sha256', matched.bundleSha256],
        0
    )
    assert.deepEqual(replay.coverage, matched.coverage)

    writeFileSync(decoder, code.replaceAll('/counter/n', '/counter/other'))
    const missing = run(5)
    assert.equal(missing.error.code, 'SNAPSHOT_FIELD_MISSING')
    assert.equal(missing.error.path, count.path)
    assert.deepEqual(missing.error.missing, ['model', 'local'])
    assert.deepEqual(missing.coverage.counter.uncheckedSteps, [2])
    assert.equal(missing.coverage.counter.steps, 0)
    assert(existsSync(join(cwd, missing.report)))

    writeFileSync(decoder, code.replace('exit:0', 'exit:17'))
    const wrong = run(4)
    assert.equal(wrong.error.path, '/exit')
    assert.equal(wrong.error.expected, 17)
    assert.equal(wrong.error.actual, 0)
    assert.deepEqual(wrong.coverage.counter.uncheckedSteps, [2])
    assert.equal(wrong.coverage.counter.observations.length, 1)
})

test('A required send field preserves the first exit, state or send count mismatch', (t) => {
    const { decoder, input, file, run, cli } = project(t, true)
    const reply = { path: '/sends/0/q', when: 'sent', sources: ['model', 'local'] }
    save(file, { ...input, requiredFields: [reply] })
    const source = readFileSync(decoder, 'utf8')
    const noSend = source.replace('sends:modes.map', 'sends:[].map')
    for (const [model, code, path, expected, actual] of [
        [noSend.replace('exit:0', 'exit:401'), 'EXIT_MISMATCH', '/exit', 401, 0],
        [noSend.replace("'/counter/n':value", "'/counter/n':'8'"), 'STATE_MISMATCH', '/counter/n', '8', '7'],
        [noSend, 'MESSAGE_MISMATCH', '/sends/length', 0, 1]
    ] as const) {
        writeFileSync(decoder, model)
        const wrong = run(4)
        assert.equal(wrong.traceCheck, 'mismatch')
        assert.equal(wrong.error.code, code)
        assert.equal(wrong.error.path, path)
        assert.equal(wrong.error.expected, expected)
        assert.equal(wrong.error.actual, actual)
        const replay = cli(
            ['replay', wrong.bundle, '--case', 'counter', '--bundle-sha256', wrong.bundleSha256],
            4
        )
        assert.deepEqual(replay.error, wrong.error)
    }

    writeFileSync(decoder, source.replace('({q,destination,mode,bounce:', '({destination,mode,bounce:'))
    const missing = run(5)
    assert.equal(missing.error.code, 'SNAPSHOT_FIELD_MISSING')
    assert.deepEqual(missing.error.missing, ['model'])
    writeFileSync(decoder, source)
    save(file, { ...input, requiredFields: [{ ...reply, when: 'always', path: '/sends/1/q' }] })
    assert.deepEqual(run(5).error.missing, ['model', 'local'])
})

test('Counter compares the model, local execution and a pinned saved transaction separately', (t) => {
    const { cwd, input, file, run, cli } = project(t, true)
    const requiredFields = [
        { path: '/counter/n', when: 'always', sources: ['model', 'local', 'saved'] },
        { path: '/sends/0/q', when: 'sent', sources: ['model', 'local'] }
    ]
    const spec = manifest(JSON.stringify(input))
    const { steps } = runActon(loadCase(cwd, spec.cases[0]), spec.emulator)
    function pin(rows: unknown[]) {
        const path = join(cwd, 'saved.json')
        save(path, rows)
        const saved = { file: 'saved.json', sha256: sha(readFileSync(path)) }
        save(file, { ...input, requiredFields, cases: [{ ...input.cases[0], saved }] })
    }
    pin(steps)
    const matched = run(0)
    const evidence = matched.coverage.counter
    assert.deepEqual(evidence.comparisons, { local: 4, saved: 2 })
    const [value, reply] = evidence.observations[1].requiredFields
    assert.deepEqual([value.model, value.local, value.saved], ['14', '14', '14'])
    assert.equal(reply.status, 'matched')
    assert.equal(reply.local, '2')
    assert.equal(
        evidence.observations[1].savedTransaction,
        Cell.fromBase64(steps[1].raw_transaction).hash().toString('hex')
    )
    const replay = (expected: number) =>
        cli(
            ['replay', matched.bundle, '--case', 'counter', '--bundle-sha256', matched.bundleSha256],
            expected
        )
    assert.deepEqual(replay(0).coverage, matched.coverage)
    save(join(cwd, 'saved.json'), [])
    assert.equal(replay(5).error.code, 'SNAPSHOT_DIGEST')
    pin(steps.slice(0, 1))
    const missing = run(5)
    assert.deepEqual(missing.error.missing, ['saved'])
    assert.equal(missing.error.path, '/counter/n')
    assert.equal(missing.coverage.counter.comparisons.saved, 1)
    pin([steps[1]])
    assert.equal(run(5).error.code, 'SNAPSHOT_EVIDENCE')
})

test('Counter compares the saved send count before it checks the reply fields', (t) => {
    const { cwd, input, decoder, file, run, cli } = project(t, 'seeded')
    const spec = manifest(JSON.stringify(input))
    const c = loadCase(cwd, spec.cases[0])
    // Both runs use the same code, initial account and requests. Only seed 43 gives a second reply
    const silent = runActon(c, { ...spec.emulator, seed: '42' }).steps
    const replying = runActon(c, { ...spec.emulator, seed: '43' }).steps
    const source = readFileSync(decoder, 'utf8')
    const reply = { path: '/sends/0/q', when: 'sent', sources: ['model', 'local', 'saved'] }
    function pin(seed: string, rows: RawStep[], requiredFields = [reply]) {
        const path = join(cwd, 'saved.json')
        save(path, rows)
        const saved = { file: 'saved.json', sha256: sha(readFileSync(path)) }
        save(file, {
            ...input,
            emulator: { ...input.emulator, seed },
            requiredFields,
            cases: [{ ...input.cases[0], saved }]
        })
        const noReply = source.replace('sends:modes.map', "sends:(q === '2' ? [] : modes).map")
        writeFileSync(decoder, seed === '42' ? noReply : source)
    }
    for (const [seed, rows, expected, actual] of [
        ['43', silent, 1, 0],
        ['42', replying, 0, 1]
    ] as const) {
        pin(seed, rows)
        const wrong = run(4)
        const hash = Cell.fromBase64(rows[1].raw_transaction).hash().toString('hex')
        assert.equal(wrong.error.code, 'MESSAGE_MISMATCH')
        assert.equal(wrong.error.path, '/sends/length')
        assert.equal(wrong.error.source, 'saved')
        assert.deepEqual([wrong.error.expected, wrong.error.actual], [expected, actual])
        assert.equal(wrong.error.transaction, hash)
        assert.equal(wrong.lt, rows[1].lt)
        assert.notEqual(wrong.coverage.counter.observations[1].transaction, hash)
        assert.deepEqual(wrong.coverage.counter.comparisons, { local: 1, saved: 1 })
        const replay = cli(
            ['replay', wrong.bundle, '--case', 'counter', '--bundle-sha256', wrong.bundleSha256],
            4
        )
        assert.deepEqual(replay.error, wrong.error)
        assert.equal(replay.lt, wrong.lt)
    }

    pin('43', silent.slice(0, 1))
    const missing = run(5)
    assert.equal(missing.error.code, 'SNAPSHOT_FIELD_MISSING')
    assert.deepEqual(missing.error.missing, ['saved'])
    assert.equal(missing.coverage.counter.comparisons.saved, 1)

    pin('43', silent, [
        { ...reply, sources: ['model', 'local'] },
        { path: '/counter/n', when: 'always', sources: ['model', 'local', 'saved'] }
    ])
    assert.equal(run(0).traceCheck, 'matched')
})

test('A saved reply without a required field is incomplete at equal send counts', () => {
    const rule: RequiredField = { path: '/sends/0/q', when: 'sent', sources: ['model', 'local', 'saved'] }
    const model = { exit: 0, state: {}, sends: [{ q: '1' }] }
    const saved = { ...model, sends: [{}], lt: '200', hash: 'b'.repeat(64) }
    const location = { lt: '100', transaction: 'a'.repeat(64) }
    assert.throws(() => observeFields([rule], model, model, saved, location, [], { local: 0, saved: 0 }), {
        exit: 5,
        code: 'SNAPSHOT_FIELD_MISSING',
        details: { lt: saved.lt, transaction: saved.hash, path: rule.path, missing: ['saved'] }
    })
})

test('A saved field mismatch identifies the transaction with the differing value', (t) => {
    const { cwd, input, file, run, cli } = project(t, true)
    const spec = manifest(JSON.stringify(input))
    const { steps } = runActon(loadCase(cwd, spec.cases[0]), spec.emulator)
    const last = steps[1]
    const tx = loadTransaction(Cell.fromBase64(last.raw_transaction).beginParse())
    const shard = loadShardAccount(Cell.fromBase64(last.shard_account).beginParse())
    const storage = shard.account!.storage
    assert(storage.state.type === 'active')
    const state = storage.state.state
    // Give the saved step its own LT and counter, keeping both references consistent
    tx.lt += 100n
    shard.lastTransactionLt = tx.lt
    storage.lastTransLt += 100n
    state.data = beginCell().storeBits(state.data!.beginParse().loadBits(331)).storeUint(15, 32).endCell()
    const account = () => beginCell().store(storeShardAccount(shard)).endCell()
    tx.stateUpdate.newHash = account().refs[0].hash()
    const cell = beginCell().store(storeTransaction(tx)).endCell()
    const hash = cell.hash().toString('hex')
    shard.lastTransactionHash = BigInt('0x' + hash)
    const path = join(cwd, 'saved.json')
    save(path, [
        steps[0],
        {
            ...last,
            lt: String(tx.lt),
            raw_transaction: cell.toBoc().toString('base64'),
            shard_account: account().toBoc().toString('base64')
        }
    ])
    const saved = { file: 'saved.json', sha256: sha(readFileSync(path)) }
    save(file, {
        ...input,
        requiredFields: [{ path: '/counter/n', when: 'always', sources: ['model', 'local', 'saved'] }],
        cases: [{ ...input.cases[0], saved }]
    })
    const wrong = run(4)
    assert.equal(wrong.error.source, 'saved')
    assert.deepEqual([wrong.error.expected, wrong.error.actual], ['14', '15'])
    assert.equal(wrong.lt, String(tx.lt))
    assert.equal(wrong.error.transaction, hash)
    const observation = wrong.coverage.counter.observations[1]
    assert.notEqual(observation.lt, wrong.lt)
    assert.notEqual(observation.transaction, hash)
    assert.equal(observation.savedLt, wrong.lt)
    assert.equal(observation.savedTransaction, hash)
    const replay = cli(
        ['replay', wrong.bundle, '--case', 'counter', '--bundle-sha256', wrong.bundleSha256],
        4
    )
    assert.equal(replay.lt, wrong.lt)
    assert.deepEqual(replay.error, wrong.error)
})

test('Snapshot rejects ambiguous required paths and missing comparison sources', (t) => {
    const { input } = counter(t)
    const count = { path: '/counter/n', when: 'always', sources: ['model', 'local'] }
    for (const requiredFields of [
        [count, count],
        [{ ...count, sources: ['saved'] }],
        [{ ...count, when: 'sent' }],
        [{ ...count, path: '/sends/01/destination' }],
        [{ ...count, sources: ['model', 'local', 'oracle'] }]
    ])
        assert.throws(() => manifest(JSON.stringify({ ...input, requiredFields })), failure(2))
})

test('Counter exit 402 is unsupported and leaves no development executable', (t) => {
    const { cwd, input, file, run } = project(t)
    input.cases[0].messages.reverse()
    save(file, input)
    const rejected = run(2)
    assert.equal(rejected.error.code, 'UNSUPPORTED')
    assert.match(rejected.error.message, /counter step 2 Compute exit 402/)
    assert.equal(rejected.error.step, 2)
    assert(!existsSync(join(cwd, '.rattle-tolk/snapshot-dev', rejected.runId)))
    unlinkSync(join(cwd, 'initial.boc'))
    assert.equal(run(2).error.code, 'SNAPSHOT_MISSING')
    unlinkSync(file)
    assert.equal(run(2).error.code, 'SNAPSHOT_MISSING')
})

test('Snapshot CLI checks send modes 0 and 128 and replays the first disagreement offline', (t) => {
    const { cwd, main, decoder, file, run, cli } = project(t, true)
    const matched = run(0)
    assert.equal(matched.traceCheck, 'matched')
    assert.equal(matched.modelProof, 'unproved')
    assert.deepEqual(json(join(cwd, matched.report)), matched)
    const { observations: rows, sendsChecked, deliveriesFollowed } = matched.coverage.counter
    assert.equal(sendsChecked, 2)
    assert.equal(deliveriesFollowed, 0)
    assert.deepEqual(rows[0].actions, [{ type: 'sendMsg', mode: 0 }])
    assert.deepEqual(rows[1].actions, [
        { type: 'reserve', mode: 0 },
        { type: 'sendMsg', mode: 128 }
    ])
    for (const row of rows) assert.equal(row.sends[0].nominal, '10000000')
    assert(BigInt(rows[0].sends[0].actual) < 10000000n)
    assert(BigInt(rows[1].sends[0].actual) > 10000000n)
    const replay = (report: typeof matched, exit: number, digest = report.bundleSha256) =>
        cli(['replay', report.bundle, '--case', 'counter', '--bundle-sha256', digest], exit)
    assert.equal(replay(matched, 0).traceCheck, 'matched')
    const original = readFileSync(main)
    writeFileSync(main, '#!/bin/sh\necho "$(($1 + $2 + ($1 > 0)))"\n')
    const wrong = run(4)
    writeFileSync(main, original)
    const step = json(join(cwd, wrong.bundle)).cases[0].steps[1]
    assert.equal(wrong.case, 'counter')
    assert.equal(wrong.lt, step.lt)
    assert.equal(wrong.error.transaction, Cell.fromBase64(step.raw_transaction).hash().toString('hex'))
    assert.equal(wrong.error.code, 'STATE_MISMATCH')
    assert.equal(wrong.error.step, 2)
    assert.equal(wrong.error.path, '/counter/n')
    assert.equal(wrong.error.expected, '15')
    assert.equal(wrong.error.actual, '14')
    assert.deepEqual(replay(wrong, 4).error, wrong.error)
    const oracle = join(cwd, '.rattle-tolk/snapshot-dev', matched.runId, 'oracle')
    for (const path of [file, decoder, oracle, join(cwd, matched.bundle)]) {
        const bytes = readFileSync(path)
        writeFileSync(path, Buffer.concat([bytes, Buffer.of(32)]))
        assert.equal(replay(matched, 5).error.code, 'SNAPSHOT_INTEGRITY')
        writeFileSync(path, bytes)
    }
    renameSync(oracle, oracle + '.saved')
    symlinkSync(oracle + '.saved', oracle)
    assert.equal(replay(matched, 5).error.code, 'SNAPSHOT_INTEGRITY')
    unlinkSync(oracle)
    renameSync(oracle + '.saved', oracle)
    const bundle = join(cwd, matched.bundle)
    const changed = json(bundle)
    changed.runId = '-'.repeat(36)
    save(bundle, changed)
    assert.equal(replay(matched, 5, sha(readFileSync(bundle))).error.code, 'SNAPSHOT_INTEGRITY')
    writeFileSync(decoder, readFileSync(decoder, 'utf8').replace("'/counter/n':value", "'/wrong':value"))
    assert.match(run(5).error.message, /field layout/)
})

test('Snapshot replays a separately paid send before carrying the balance offline', (t) => {
    const { run, cli } = project(t, true, 1)
    const matched = run(0)
    const [, last] = matched.coverage.counter.observations
    assert.deepEqual(last.actions, [
        { type: 'reserve', mode: 0 },
        { type: 'sendMsg', mode: 1 },
        { type: 'sendMsg', mode: 128 }
    ])
    assert.equal(last.sends.length, 2)
    assert.equal(last.sends[0].nominal, '12000000')
    assert.equal(last.sends[0].actual, last.sends[0].nominal)
    assert.equal(last.sends[1].mode, 128)
    const replay = cli(
        ['replay', matched.bundle, '--case', 'counter', '--bundle-sha256', matched.bundleSha256],
        0
    )
    assert.equal(replay.traceCheck, 'matched')
    assert.deepEqual(replay.coverage.counter.observations, matched.coverage.counter.observations)
})

test('Snapshot names the unsupported action and mode', (t) => {
    const { run } = project(t, true, 2)
    assert.match(run(2).error.message, /action 2 sendMsg mode 2, expected 0, 1 or 128/)
})

test('A failed reserve is unsupported and a damaged send is inconsistent evidence', (t) => {
    const { cwd, input, account } = counter(t, true, 1)
    const spec = manifest(JSON.stringify(input))
    const c = loadCase(cwd, spec.cases[0])
    const { steps } = runActon(c, spec.emulator)
    validateSteps(c, steps, spec.emulator)
    const [first, last] = steps
    for (const field of ['src', 'dest', 'bounce', 'value', 'body', 'count']) {
        const tx = loadTransaction(Cell.fromBase64(last.raw_transaction).beginParse())
        const m = tx.outMessages.get(0)!
        assert(m.info.type === 'internal')
        const other = new Address(0, Buffer.alloc(32, 3))
        if (field === 'src') m.info.src = other
        if (field === 'dest') m.info.dest = other
        if (field === 'bounce') m.info.bounce = !m.info.bounce
        if (field === 'value') m.info.value.coins--
        if (field === 'body') m.body = Cell.EMPTY
        if (field === 'count') tx.outMessagesCount++
        // Keep the transaction reference consistent so the check reaches the action list
        const cell = beginCell().store(storeTransaction(tx)).endCell()
        const shard = loadShardAccount(Cell.fromBase64(last.shard_account).beginParse())
        shard.lastTransactionHash = BigInt('0x' + cell.hash().toString('hex'))
        const changed = {
            ...last,
            raw_transaction: cell.toBoc().toString('base64'),
            shard_account: beginCell().store(storeShardAccount(shard)).endCell().toBoc().toString('base64')
        }
        const detail =
            field === 'count'
                ? 'action count'
                : field === 'value'
                  ? 'action 2 sendMsg mode 1 outMessages/0/value'
                  : 'action 2 outMessages/0'
        assert.throws(
            () => validateSteps(c, [first, changed], spec.emulator),
            (e) => e instanceof ToolError && e.exit === 5 && e.message.endsWith(detail)
        )
    }
    account.balance = '100000000'
    const poor = loadCase(cwd, manifest(JSON.stringify(input)).cases[0])
    const failed = runActon(poor, spec.emulator)
    assert.throws(
        () => validateSteps(poor, failed.steps, spec.emulator),
        (e) => e instanceof ToolError && e.exit === 2 && e.message.includes('Action result 37')
    )
})

const validReport = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(reportSchema)
const invariant = {
    id: 'nonnegative',
    precondition: { path: '/exit', op: 'eq', value: '0' },
    assertion: { path: '/counter/n', op: 'gte', value: '0' },
    scope: { messages: [1, 2] }
}

test('Snapshot rules distinguish finite checks, counterexamples and diagnostics on replay', (t) => {
    const { input, run, cli, file } = project(t, true)
    const upper = { ...invariant, id: 'upper', assertion: { path: '/counter/n', op: 'lte', value: '7' } }
    const properties = [
        invariant,
        upper,
        { ...upper, id: 'notice', diagnostic: true },
        { ...upper, id: 'disabled', selected: false }
    ]
    save(file, { ...input, properties })
    const report = run(0)
    assert.equal(validReport(report), true, JSON.stringify(validReport.errors))
    assert.equal(report.status, 'completed')
    assert.deepEqual(
        report.properties.map((p: any) => p.outcome),
        ['UNKNOWN', 'COUNTEREXAMPLE', 'WARNING', 'NOT_CHECKED']
    )
    assert.equal(report.properties[0].observed, 2)
    const row = report.properties[1].counterexample
    assert.deepEqual(row.input, input.cases[0].messages[1])
    assert.equal(row.message, 2)
    assert.equal(row.actual, '14')
    assert.equal(row.replay, report.replay)
    const replay = cli(
        ['replay', report.bundle, '--case', 'counter', '--bundle-sha256', report.bundleSha256],
        0
    )
    assert.deepEqual(replay.properties, report.properties)
    assert.equal(validReport(replay), true, JSON.stringify(validReport.errors))
    assert.equal(
        validReport({ ...report, properties: [{ ...report.properties[0], outcome: 'PROVED' }] }),
        false
    )
    for (const bad of [
        [invariant, invariant],
        [{ ...invariant, scope: { cases: ['missing'] } }],
        [{ ...invariant, scope: { messages: [0] } }],
        [{ ...invariant, proof: true }]
    ])
        assert.throws(() => manifest(JSON.stringify({ ...input, properties: bad })), failure(2))
    assert.throws(
        () => manifest(JSON.stringify({ ...input, ruleCheck: { definition: 'add', spec: 'x', proof: 'y' } })),
        failure(2)
    )
})

test('Use a separate model and decoder for 16-bit and 32-bit counters, including offline replay', (t) => {
    const { cwd, input, file, run, cli, decoder } = project(t, true)
    const other = counter(t, true, undefined, 16)
    const first = input.cases[0],
        second = other.input.cases[0]
    second.id = 'short'
    for (const artifact of [second.account.code, second.account.data]) {
        cpSync(join(other.cwd, artifact.file), join(cwd, 'small-' + artifact.file))
        artifact.file = 'small-' + artifact.file
    }
    const a = first.account.code.hash,
        b = second.account.code.hash
    assert.notEqual(a, b)
    writeFileSync(join(cwd, 'small.rt'), '#!/bin/sh\necho "$(($2 + $1))"\n')
    const narrow = readFileSync(decoder, 'utf8').replace('loadUint(32)', 'loadUint(16)')
    writeFileSync(join(cwd, 'small.mjs'), narrow)
    const before = {
        source: 'counter v1',
        interval: { through: input.emulator.clock },
        configuration: { network: 'local' },
        evidence: 'documented'
    }
    const after = {
        ...before,
        interval: { ...before.interval },
        source: 'counter v2',
        evidence: 'observed',
        reason: 'local examples'
    }
    const large = {
        codeHash: a,
        model: input.model,
        decoder: input.decoder,
        layout: 'owner,64,32',
        rules: [before]
    }
    const small = {
        codeHash: b,
        model: 'small.rt',
        decoder: 'small.mjs',
        layout: 'owner,64,16',
        rules: [after]
    }
    const spec = {
        ...input,
        model: undefined,
        decoder: undefined,
        cases: [first, second],
        versions: [large, small]
    }
    save(file, spec)
    const report = run(0)
    assert.equal(report.traceCheck, 'matched')
    assert.deepEqual(report.versionSelection.short.assumptions, ['counter v2'])
    assert.notEqual(report.bindings[a].model.executable, report.bindings[b].model.executable)
    assert.notEqual(report.bindings[a].decoder, report.bindings[b].decoder)
    for (const id of ['counter', 'short']) {
        const observation = report.coverage[id].observations[1]
        assert.equal(observation.state['/counter/n'], '14')
        assert.equal(observation.cells, undefined)
        const replay = cli(['replay', report.bundle, '--case', id, '--bundle-sha256', report.bundleSha256], 0)
        assert.deepEqual(replay.coverage[id], report.coverage[id])
        assert.deepEqual(replay.coverageOrder, [id])
    }
    assert.equal(report.crossVersion.compatible, 0)
    assert.equal(validReport(report), true, JSON.stringify(validReport.errors))
    assert.deepEqual(report.crossVersion.pairs[0].reasons, ['state layout differs', 'initial data differs'])
    writeFileSync(join(cwd, 'small.mjs'), narrow + '\n')
    assert.equal(
        cli(['replay', report.bundle, '--case', 'short', '--bundle-sha256', report.bundleSha256], 5).error
            .code,
        'SNAPSHOT_INTEGRITY'
    )
    assert.equal(
        cli(['replay', report.bundle, '--case', 'counter', '--bundle-sha256', report.bundleSha256], 0)
            .traceCheck,
        'matched'
    )
    writeFileSync(join(cwd, 'small.mjs'), narrow)
    after.interval.through--
    save(file, spec)
    const expired = run(0)
    assert.deepEqual(expired.versionSelection.short.applicableRules, [])
    assert.equal(expired.versionSelection.short.excluded[0].reason, 'outside interval')
    assert.equal(expired.versionSelection.counter.applicableRules.length, 1)
    assert.ok(expired.crossVersion.pairs[0].reasons.includes('short rules out of scope'))
    save(file, { ...spec, versions: [large] })
    const unknown = run(5)
    assert.equal(unknown.traceCheck, 'incomplete')
    assert.equal(unknown.versionSelection.short.status, 'unknown')
    assert.equal(unknown.versionSelection.short.diagnostics.length, 4)
    assert.equal(unknown.coverage.counter.steps, 2)
    assert.equal(unknown.coverage.short, undefined)
    save(file, { ...spec, versions: [large, small, { ...small, layout: 'duplicate' }] })
    assert.equal(run(5).versionSelection.short.status, 'ambiguous')
    assert.throws(() => manifest(JSON.stringify({ ...input, versions: [large] })), failure(2))
    assert.throws(
        () =>
            manifest(
                JSON.stringify({
                    ...spec,
                    versions: [{ ...small, rules: [{ ...after, interval: { from: 5, through: 3 } }] }]
                })
            ),
        failure(2)
    )
})

// Acceptance runs after the pinned compiler is installed
if (process.env.RATTLE_TOLK_RULE_TEST === '1')
    test('Checked snapshot rule follows the direct call and its exact specification', (t) => {
        const { cwd, input, file, main } = project(t, true)
        const root = resolve('tests/fixtures/rule')
        cpSync(root, cwd, { recursive: true })
        const ruleCheck = { definition: 'add', spec: 'Spec.antt', proof: 'Proof.antt' }
        save(file, { ...input, rule: 'lib.rt', ruleCheck, properties: [invariant] })
        function run(args: string[], status = 0) {
            const offline = args[0] === 'replay'
            const r = spawnSync(process.execPath, [resolve('src/cli.ts'), ...args, '--json'], {
                encoding: 'utf8',
                cwd,
                env: offline ? { ...process.env, PATH: '', RATTLE_SOURCE: '/absent' } : process.env
            })
            assert.equal(r.status, status, r.stderr + r.stdout)
            return JSON.parse(r.stdout)
        }
        const args = ['snapshot', 'run', '--dev', '--manifest', 'snapshot.json']
        const report = run(args)
        assert.equal(validReport(report), true, JSON.stringify(validReport.errors))
        assert.equal(report.modelProof, 'unproved')
        assert.equal(report.tolkEquivalence, 'not-proved')
        assert.equal(report.properties[0].outcome, 'UNKNOWN')
        assert.equal(report.properties[1].outcome, 'PROVED')
        assert.equal(report.ruleEvidence.callSite, 'main.rt:8')
        assert.equal(report.ruleEvidence.inputs.spec, sha(readFileSync(join(root, 'Spec.antt'))))
        assert.equal(report.ruleEvidence.executable, report.model.executable)
        assert.deepEqual(report.coverage.counter.observations[1].ruleCall, {
            definition: 'add',
            args: ['7', '7'],
            result: '14'
        })
        const replay = ['replay', report.bundle, '--case', 'counter', '--bundle-sha256', report.bundleSha256]
        assert.deepEqual(run(replay).properties, report.properties)
        const spec = join(cwd, ruleCheck.spec)
        const original = readFileSync(spec, 'utf8')
        writeFileSync(spec, original.replace('x + y', 'x + x'))
        assert.equal(run(replay, 5).error.code, 'RULE_INTEGRITY')
        assert.equal(run(args, 3).error.code, 'RULE_REJECTED')
        writeFileSync(spec, original)
        writeFileSync(main, readFileSync(main, 'utf8').replace('rule::add(x, y)', '(x as u64) + (y as u64)'))
        const inline = run(args)
        assert.equal(inline.traceCheck, 'matched')
        assert.equal(inline.ruleEvidence.connection, 'unknown')
        assert.deepEqual(inline.checkedProperties, [])
        assert.equal(inline.properties[1].outcome, 'UNKNOWN')
        assert.equal(inline.model.rule, report.model.rule)
        assert.equal(inline.coverage.counter.observations[0].ruleCall, undefined)
    })

test('Compare predicted storage and message bodies after the decoded fields', (t) => {
    const { input, run, cli, decoder } = project(t, true)
    const source = readFileSync(decoder, 'utf8')
    const messages = input.cases[0].messages
    const owner = Address.parse(messages[0].sender)
    const predict = (wrong = false, bytes = false, extra = false) => {
        const cells = messages.map((m, i) => {
            const post = beginCell()
                .storeAddress(owner)
                .storeUint(i + 1, 64)
                .storeUint(7 * (i + 1) + (wrong && i === 1 ? 1 : 0), 32)
                .storeUint(0, extra ? 1 : 0)
                .endCell()
            const body = beginCell()
                .storeUint(0x41444431, 32)
                .storeUint(i + 1, 64)
                .storeUint(7, 32)
                .endCell()
            assert.equal(body.hash().toString('hex'), m.body.hash)
            return {
                post: {
                    boc: post.toBoc({ idx: true }).toString('base64'),
                    compareCanonicalBytes: bytes,
                    fields: [{ path: '/counter/n', expected: { bitOffset: 331, bitWidth: extra ? 33 : 32 } }]
                },
                bodies: [{ boc: body.toBoc().toString('base64') }]
            }
        })
        writeFileSync(
            decoder,
            source.replace('state:{', 'cells:' + JSON.stringify(cells) + '[Number(q)-1],state:{')
        )
    }
    predict()
    const matched = run(0)
    const { cells } = matched.coverage.counter.observations[1]
    assert.equal(cells[0].fields[0].actual.unsigned, '14')
    assert.equal(cells[0].representation.status, 'equal')
    assert.equal(cells[1].path, '/sends/0/body')
    predict(true)
    const mismatch = run(4)
    assert.equal(mismatch.error.code, 'CELL_MISMATCH')
    const difference = mismatch.coverage.counter.observations[1].cells[0]
    assert.equal(difference.representation.firstDifference.bitOffset, 362)
    assert.equal(difference.fields[0].expected.unsigned, '15')
    const replay = cli(
        ['replay', mismatch.bundle, '--case', 'counter', '--bundle-sha256', mismatch.bundleSha256],
        4
    )
    assert.deepEqual(replay.coverage.counter, mismatch.coverage.counter)
    predict(false, false, true)
    const shorter = run(4)
    assert.equal(shorter.error.code, 'CELL_MISMATCH')
    const cell = shorter.coverage.counter.observations[0].cells[0]
    assert.equal(cell.representation.firstDifference.kind, 'width')
    assert.equal(cell.fields[0].actual.missing, 'Field outside cell')
    predict(false, true)
    const changed = run(4)
    assert.equal(changed.error.code, 'BOC_MISMATCH')
    assert.equal(changed.coverage.counter.observations[0].cells[0].representation.status, 'equal')
})
