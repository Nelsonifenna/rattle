import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Address, beginCell, Cell } from '@ton/core'
import { base, json } from '../../src/proof.ts'
import { prepareActon, testActon } from '../../src/acton.ts'
import { callOracle } from '../../src/wire.ts'
import { loadManifest } from '../../src/manifest.ts'
import { readCase } from '../../src/trace.ts'
import { prepareCase } from '../../src/compare.ts'
import { type Request, type Schema } from '../../src/types.ts'

const source = join(base, 'research/accounting')
const work = mkdtempSync(join(tmpdir(), 'public accounting '))
const issuer = new Address(0, Buffer.alloc(32, 1))
const desk = new Address(0, Buffer.alloc(32, 2))
const totals = new Address(0, Buffer.alloc(32, 3))
const shift = (q: bigint, slot: number, up: boolean, d: number) =>
    beginCell()
        .storeUint(0x53484654, 32)
        .storeUint(q, 64)
        .storeUint(slot, 8)
        .storeBit(up)
        .storeUint(d, 8)
        .endCell()
const record = (fresh: number) =>
    beginCell()
        .storeUint(0x52454344, 32)
        .storeUint(3, 64)
        .storeUint(1, 8)
        .storeUint(0, 8)
        .storeUint(1, 8)
        .storeUint(fresh, 8)
        .storeUint(0, 8)
        .endCell()
const bounce = (fresh: number) =>
    beginCell().storeUint(0xffffffff, 32).storeSlice(record(fresh).beginParse()).endCell()
const ack = (q: number) => beginCell().storeUint(0x41434b31, 32).storeUint(q, 64).endCell()
const state = (q: number, busy = false, failed = false) =>
    beginCell()
        .storeAddress(issuer)
        .storeAddress(totals)
        .storeBit(true)
        .storeUint(254, 8)
        .storeUint(0, 8)
        .storeUint(busy ? 2 : 0, 8)
        .storeUint(busy ? 0 : 1, 8)
        .storeUint(q, 64)
        .storeBit(busy)
        .storeBit(failed)
        .storeUint(busy ? 1 : 0, 8)
        .storeUint(0, 8)
        .storeUint(busy ? 1 : 0, 8)
        .endCell()

function command(project: string, args: string[], code = 0) {
    const r = spawnSync(process.execPath, [join(base, 'src/cli.ts'), ...args, '--json'], {
        cwd: project,
        encoding: 'utf8'
    })
    assert.equal(r.status, code, r.stderr + r.stdout)
    return JSON.parse(r.stdout)
}

function probe(project: string, report: any, pair: boolean) {
    const schema: Schema = json(join(project, 'verification/generated/schema.json'))
    const binary = join(project, '.rattle-tolk/models', report.model.key, 'oracle')
    const book = (p: number, n: number) =>
        beginCell()
            .storeAddress(issuer)
            .storeUint(254, 8)
            .storeUint(0, 8)
            .storeUint(0, 8)
            .storeUint(1, 8)
            .storeUint(p, 8)
            .storeUint(n, 8)
            .storeUint(2, 64)
            .endCell()
    const baseRequest = {
        kind: 1,
        self: desk,
        sender: issuer,
        bounced: false,
        value: 500000000n,
        state: pair ? state(2) : book(254, 1),
        body: shift(3n, 1, true, 3)
    }
    function request(exit: number, override: Partial<Request> = {}) {
        const input = { ...baseRequest, ...override }
        const r = callOracle(binary, schema, input)
        assert.equal(r.exit, exit)
        if (exit) {
            assert(r.next.equals(input.state))
            assert.equal(r.sends.length, 0)
        }
        return r
    }
    request(401, { sender: totals, body: shift(2n, 2, true, 0) })
    request(402, { body: shift(2n, 2, true, 0) })
    request(403, { body: shift(3n, 0, true, 2) })
    request(400, { body: beginCell().storeUint(1, 1).endCell() })
    assert.throws(() => request(0, { body: beginCell().storeRef(Cell.EMPTY).endCell() }), {
        exit: 2,
        code: 'UNSUPPORTED'
    })
    if (!pair) {
        request(405)
        request(404, { state: book(253, 0) })
        const max = (1n << 64n) - 1n
        const r = request(0, { body: shift(max, 1, true, 2) })
        assert(
            r.next.equals(
                beginCell()
                    .storeAddress(issuer)
                    .storeUint(254, 8)
                    .storeUint(0, 8)
                    .storeUint(1, 8)
                    .storeUint(0, 8)
                    .storeUint(255, 8)
                    .storeUint(0, 8)
                    .storeUint(max, 64)
                    .endCell()
            )
        )
        request(402, { state: r.next, body: shift(0n, 1, true, 1) })
        return
    }
    const issued = request(0)
    assert(issued.next.equals(state(3, true)))
    assert.equal(issued.sends.length, 1)
    const [send] = issued.sends
    assert(send.dest.equals(totals) && send.bounce && send.body.equals(record(2)))
    assert.equal(send.value, 200000000n)
    assert.equal(send.mode, 0)
    const pool = beginCell().storeAddress(desk).storeUint(254, 8).storeUint(1, 8).storeUint(2, 64).endCell()
    const delivery = { kind: 2, self: totals, sender: desk, state: pool, body: record(2) }
    request(405, delivery)
    request(401, { ...delivery, sender: issuer })
    const accepted = request(0, { ...delivery, body: record(1) })
    assert(accepted.sends[0].body.equals(ack(3)) && !accepted.sends[0].bounce)
    request(402, { ...delivery, state: accepted.next, body: record(1) })
    const reply = { sender: totals, state: issued.next, bounced: true, body: bounce(2) }
    request(401, { ...reply, sender: issuer })
    request(400, { ...reply, bounced: false })
    request(402, { ...reply, body: bounce(1) })
    request(402, { ...reply, bounced: false, body: ack(2) })
    request(404, { state: issued.next })
    const restored = request(0, reply)
    assert(restored.next.equals(state(3, false, true)))
    request(404, { ...reply, state: restored.next })
    request(404, { ...reply, state: restored.next, body: ack(3), bounced: false })
    request(402, { state: restored.next })
    const m = loadManifest(project)
    const build = join(project, '.rattle-tolk/runs/latest/build')
    const rows = readCase(build, m.cases[0], m)
    const returned = rows.find(
        (o) => o.raw.inMessage?.info.type === 'internal' && o.raw.inMessage.info.bounced
    )!
    assert(returned && returned.raw.inMessage!.body.equals(bounce(2)))
    const refusal = rows.find((o) => o.traceIndex === returned.traceIndex && o.lt === returned.parent)!
    assert(refusal.pre?.equals(refusal.post))
    assert.throws(
        () =>
            prepareCase(
                m.cases[0],
                m,
                schema,
                rows.filter((o) => o !== returned),
                report.code
            ),
        { exit: 5, code: 'BOUNCE_INVALID' }
    )
}

function check(name: 'register' | 'pair') {
    const project = join(work, name)
    cpSync(join(source, name), project, {
        recursive: true,
        filter: (path) => !path.endsWith('/.rattle-tolk')
    })
    const build = prepareActon(project, join(work, name + '-subject'))
    cpSync(join(source, name + '.subject.tolk.in'), join(build, '../tests/subject.test.tolk'))
    testActon(build)
    const report = command(project, ['check'])
    assert.equal(report.modelProof, 'proved')
    assert.equal(report.traceCheck, 'matched')
    assert.equal(report.tolkEquivalence, 'not-proved')
    probe(project, report, name === 'pair')
    const play = ['replay', '.rattle-tolk/runs/latest/bundle.json', '--case', 'public-' + name]
    assert.equal(command(project, play).observations, report.observations)
    const file = join(project, 'contracts', name === 'pair' ? 'Desk.tolk' : 'Register.tolk')
    const text = readFileSync(file, 'utf8')
    const wrong =
        name === 'pair'
            ? text.replace('s.bN = s.oldN;', 's.bN = 0;')
            : text.replace('s.N = totalN;', 's.N = 0;')
    assert.notEqual(text, wrong)
    writeFileSync(file, wrong)
    const bad = command(project, ['test'], 4)
    assert.equal(bad.error.path, name === 'pair' ? '/desk/bN' : '/book/N')
    assert.deepEqual(command(project, play, 4).error, bad.error)
    writeFileSync(file, text)
    assert.equal(command(project, ['test']).observations, report.observations)
    if (name === 'pair') {
        const path = join(project, 'contracts/Totals.tolk')
        const original = readFileSync(path, 'utf8')
        const silent = original.replace(
            '    createMessage({',
            '    if (m.q == 1) { return; }\n    createMessage({'
        )
        assert.notEqual(silent, original)
        writeFileSync(path, silent)
        const stranded = command(project, ['test'], 4)
        assert.equal(stranded.error.code, 'ACTION_MISMATCH')
        assert.equal(stranded.error.path, '/totals/actions')
        assert.deepEqual(command(project, play, 4).error, stranded.error)
        writeFileSync(path, original)
        assert.equal(command(project, ['test']).observations, report.observations)
    }
    console.log(name, report.coverage, report.observations, bad.error.path)
}

try {
    check('register')
    check('pair')
} finally {
    if (process.env.KEEP_ACCOUNTING_RUNS === '1') console.log('Accounting evidence', work)
    else rmSync(work, { recursive: true, force: true })
}
