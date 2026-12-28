import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { batch, batchRoots, checkBatchType, checkTraceInput } from '../lib/batch.ts'
import { checkConsumer, CheckFailure, sources, stage } from '../lib/consumer.ts'
import { hash, identity, read, root } from '../lib/data.ts'
import { generate, manifestBytes } from '../lib/generator.ts'
import { checkCase, Divergence, mixedFile, programs, replayMixed } from '../lib/mixed.ts'
import { instance } from '../lib/p02.ts'
import type { Capture } from '../lib/references.ts'
import { run } from '../lib/run.ts'
import { lock } from '../lib/sources.ts'
import { type Corpus, vectors } from '../lib/vectors.ts'

const inputs = programs()
const encode = (value: unknown) => Buffer.from(JSON.stringify(value))
const fift = lock.fift.mixedBuildSha256
const pin = lock.evidence['fixtures/cp0-arith-v1/mixed-captures.json']

test('The frozen manifest covers the whole instruction space in reproducible mixed programs', () => {
    assert.deepEqual(inputs, generate().programs)
    const encodings = new Set<string>(),
        ids = new Set<string>()
    let rows = 0
    for (const [i, q] of inputs.entries()) {
        assert.equal(q.case, 'm' + String(i).padStart(3, '0'))
        const instructions = instance(encode(q)).witness.instructions
        assert.ok(new Set(instructions.map((r) => r.id)).size > 1)
        for (const row of instructions) {
            encodings.add(row.bits)
            ids.add(row.id)
            rows++
        }
    }
    assert.equal(new Set(inputs.map((q) => q.codeBocHex)).size, 256)
    assert.equal(encodings.size, 282)
    assert.equal(ids.size, 12)
    assert.equal(rows, 1104)
    const prefix = inputs[14]
    const { outcome } = run(encode(prefix))
    assert.ok(outcome.kind === 'halt' && outcome.exitCode === 0)
    assert.equal(outcome.stack.length, prefix.stack.length)
    assert.deepEqual(outcome.stack.slice(0, -1), prefix.stack.slice(0, -1))
    assert.equal(run(encode({ ...prefix, fuel: 1 })).outcome.kind, 'cutoff')
})

test('Equal outcomes cannot conceal a different fuel, gas, code reference or initial stack', () => {
    const [add, prefix] = [vectors[0].request, inputs[0]]
    const { Trial0, Trial1 } = batch([add, prefix])
    assert.deepEqual(run(encode(add)).outcome, run(encode({ ...add, fuel: add.fuel - 1 })).outcome)
    for (const change of [
        Trial0.replace('512 1000000', '511 1000000'),
        Trial0.replace('512 1000000', '512 1000001'),
        Trial0.replace('Literal0', 'Literal1')
    ]) {
        assert.throws(() => checkTraceInput(change, add, 0), /Wrong trace input/)
    }
    assert.throws(
        () => checkTraceInput(Trial1.replace('I.neg_succ 0', 'I.of_nat 0'), prefix, 1),
        /Wrong initial integer/
    )
    assert.throws(() => checkTraceInput(Trial1.replace('V.integer (I.of_nat 1), ', ''), prefix, 1), /depth/)
})

test('The checked type must include exactly one listing, trace and P09 conclusion per request', () => {
    const programs = [vectors[0].request, vectors[19].request]
    const first =
        '("TvmConsumer.P02.Claim" "TvmConsumer.Literal0.input" "TvmConsumer.Literal0.code" (\\nat 5) (\\nat 3) "TvmConsumer.Listing0.expected" "TvmConsumer.Listing0.listing" × "TvmConsumer.Trial0.Trace" × "TvmConsumer.Moves.Claim" (\\nat 512) (\\nat 1000000) "TvmConsumer.Literal0.input" "TvmConsumer.Execution0.initial" "TvmConsumer.Execution0.moves" × "TvmConsumer.P09.Claim" "TvmConsumer.P09.cp0-arith-v1" (\\nat 19) "TvmConsumer.P09.oracle60-v1" (\\nat 512) (\\nat 1000000) "TvmConsumer.Literal0.input" "TvmConsumer.Execution0.initial" "TvmConsumer.Execution0.moves" "TvmConsumer.Outcome0.expected")'
    const second =
        '("TvmConsumer.P02.Claim" "TvmConsumer.Literal1.input" "TvmConsumer.Literal1.code" (\\nat 0) (\\nat 0) "TvmConsumer.Listing1.expected" "TvmConsumer.Listing1.listing" × "TvmConsumer.Trial1.Trace" × "TvmConsumer.Moves.Claim" (\\nat 512) (\\nat 5) "TvmConsumer.Literal1.input" "TvmConsumer.Execution1.initial" "TvmConsumer.Execution1.moves" × "TvmConsumer.P09.Claim" "TvmConsumer.P09.cp0-arith-v1" (\\nat 19) "TvmConsumer.P09.oracle60-v1" (\\nat 512) (\\nat 5) "TvmConsumer.Literal1.input" "TvmConsumer.Execution1.initial" "TvmConsumer.Execution1.moves" "TvmConsumer.Outcome1.expected")'
    const pair = '(' + first + ' × ' + second + ')'
    checkBatchType(pair, programs)
    for (const wrong of [
        first,
        pair + ' × ' + first,
        pair.replace(second, first),
        second + ' × ' + first,
        pair.replace('Literal1.code', 'Literal0.code'),
        pair.replace('nat 3', 'nat 4'),
        pair.replace('Outcome1.expected', 'Outcome0.expected'),
        pair.replace('nat 19', 'nat 18'),
        pair.replace('Listing0.listing', 'Listing1.listing'),
        pair.replace('Trial1.Trace', 'Trial0.Trace'),
        pair.replace('Execution1.moves', 'Execution0.moves'),
        pair.replace('Execution0.initial', 'Execution1.initial'),
        pair.replace('nat 512', 'nat 511'),
        pair.replace('nat 1000000', 'nat 999999')
    ])
        assert.throws(() => checkBatchType(wrong, programs), { phase: 'core', status: 3 })
})

test('Manifest rejects reordering, new seed, swapped bytes and an extra field', () => {
    const text = manifestBytes().toString()
    for (const changed of [
        text.replace('cp0-mixed-v1', 'cp0-mixed-v2'),
        text.replace(String(generate().seed), '0'),
        text.replace(inputs[0].codeBocHex, inputs[1].codeBocHex),
        text.replace('m000', 'm001'),
        text.replace('"programs":', '"proof":true,"programs":'),
        text
            .split('\n')
            .map((line, i, lines) => (i === 5 ? lines[6] : i === 6 ? lines[5] : line))
            .join('\n')
    ]) {
        assert.notEqual(changed, text)
        assert.throws(() => programs(Buffer.from(changed)), /manifest/)
    }
})

test('Offline comparison rejects new pins for altered, missing or misbound runner evidence', () => {
    const saved = readFileSync(mixedFile)
    assert.throws(() => replayMixed(saved, '0'.repeat(64), fift), /digest/)
    assert.throws(() => replayMixed(saved, pin, '0'.repeat(64)), /identity/)
    const attempt = (data: unknown) => {
        const bytes = encode(data)
        return replayMixed(bytes, hash(bytes), fift)
    }
    const original = read<Corpus>(mixedFile)
    const records = original.captures
    const first = records.m000
    for (const edited of [
        { ...original, adapterSha256: '0'.repeat(64) },
        { ...original, captures: { ...records, m000: records.m001 } },
        { ...original, captures: { ...records, m000: undefined } },
        { ...original, captures: { ...records, m255: undefined, m256: records.m255 } },
        { ...original, captures: { ...records, m000: { ...first, checked: true } } },
        { ...original, captures: { ...records, m000: { ...first, fift: { ...first.fift, status: 1 } } } }
    ])
        assert.throws(() => attempt(edited), { status: 5 })
    const duplicate = Buffer.from('{"schema":"tvm.captures.v1",' + saved.toString().slice(1))
    assert.throws(() => replayMixed(duplicate, hash(duplicate), fift))
})

test('Even mutually consistent runner edits must match the candidate, including its step count', () => {
    const data = read<Corpus>(mixedFile)
    const original = data.captures.m000
    const wrong = structuredClone(original)
    const lean = JSON.parse(wrong.lean.stdout)
    const before = lean.observation.gasConsumed
    lean.observation.gasConsumed = String(BigInt(before) - 1n)
    lean.observation.gasRemaining = String(BigInt(lean.observation.gasRemaining) + 1n)
    wrong.lean.stdout = JSON.stringify(lean)
    wrong.fift.stdout = wrong.fift.stdout.replace(
        'GAS\t' + before + '\n',
        'GAS\t' + lean.observation.gasConsumed + '\n'
    )
    assert.notEqual(wrong.fift.stdout, original.fift.stdout)
    data.captures.m000 = wrong
    const raw = encode(data)
    assert.throws(
        () => replayMixed(raw, hash(raw), fift),
        (e: unknown) =>
            e instanceof Divergence &&
            e.input.case === 'm000' &&
            e.prefix.length > 0 &&
            identity(e.firstDifference) ===
                identity({
                    path: '/gasConsumed',
                    source: 'candidate',
                    expected: lean.observation.gasConsumed,
                    actual: before
                })
    )
    const mutate = (record: Capture, edit: (v: ReturnType<typeof JSON.parse>) => void) => {
        const value = JSON.parse(record.lean.stdout)
        edit(value)
        return { ...record, lean: { ...record.lean, stdout: JSON.stringify(value) } }
    }
    assert.throws(
        () =>
            checkCase(
                inputs[0],
                mutate(original, (v) => v.steps--)
            ),
        { status: 4 }
    )
    assert.throws(
        () =>
            checkCase(
                inputs[0],
                mutate(original, (v) => v.observation.stack.reverse())
            ),
        { status: 4 }
    )
    assert.throws(
        () =>
            checkCase(
                inputs[9],
                mutate(data.captures.m009, (v) => {
                    v.observation.committed = true
                    v.observation.committedState = { c4: v.observation.liveC4, c5: v.observation.liveC5 }
                })
            ),
        { status: 4 }
    )
})

function cli(status: number, ...args: string[]) {
    const child = spawnSync(process.execPath, [join(root, 'tools/tvm/mixed.ts'), ...args, '--json'], {
        encoding: 'utf8',
        env: { PATH: '' },
        timeout: 600000
    })
    assert.equal(child.status, status, child.stderr + child.stdout)
    const result = JSON.parse(child.stdout)
    assert.equal(result.status, status)
    return result
}
test('Closed replay reproduces the 280 inputs and traces offline and never reports a proof', (t) => {
    const report = cli(0, 'replay')
    assert.equal(report.mixed, 256)
    assert.equal(report.vectors, 24)
    assert.equal(report.capturesSha256, pin)
    assert.equal(report.proof, 'not-run')
    assert.equal(report.coreRecheck, 'not-run')
    assert.deepEqual(report.roots, [])
    assert.deepEqual(report.mixedExits, { '0': 144, '2': 32, '4': 32, '7': 16, '-14': 32 })
    const opts = ['--captures', mixedFile, '--captures-sha256', pin, '--fift-sha256', fift]
    assert.deepEqual(cli(0, 'replay', ...opts), report)
    for (const flags of [
        ['--captures', mixedFile],
        ['--core', 'file'],
        [...opts, '--captures', mixedFile]
    ])
        cli(2, 'replay', ...flags)
    const dir = mkdtempSync(join(tmpdir(), 'mixed '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const original = read<Corpus>(mixedFile)
    const result = original.captures.m000.fift
    result.stdout = result.stdout.replace(/GAS\t\d+\n/, 'GAS\t0\n')
    const raw = encode(original)
    const file = join(dir, 'changed.json')
    writeFileSync(file, raw)
    const failure = cli(
        4,
        'replay',
        '--captures',
        file,
        '--captures-sha256',
        hash(raw),
        '--fift-sha256',
        fift
    )
    assert.deepEqual(failure.input, inputs[0])
    assert.equal(failure.firstDifference.path, '/gasConsumed')
    assert.equal(failure.firstDifference.source, 'fift')
    assert.deepEqual(failure.prefix, run(encode(inputs[0])).trace.events)
})

test('A batch refusal identifies the failed claim after a long admission log', () => {
    stage(sources([]).files, {}, (dir) => {
        const tool = join(dir, 'reject')
        const summary = 'src/Trial.antt: 2 declaration(s) admitted, 0 rejected, 0 with holes\n'
        const mismatch = 'src/Batch.antt:17:13: TypeMismatch: in `checked`'
        const missing = '../antt/src/Decode.antt: has 1 hole'
        const skipped = 'src/P02.antt:97:5: DependsOnUnadmitted: signed-value'
        for (const [cause, diagnostic] of [
            ['', mismatch],
            ['', 'antt-project.json: AxiomNotAccepted: undeclared'],
            [missing + '\n', skipped]
        ]) {
            const report =
                cause +
                summary.repeat(300) +
                'antt-project.json: library summary, 1 not,\nsrc/Trial.antt:1:1: warning: unused import\n' +
                diagnostic
            writeFileSync(tool, "#!/bin/sh\n/bin/cat <<'EOF'\n" + report + '\nEOF\nexit 1\n', { mode: 0o700 })
            assert.throws(() => checkConsumer(dir, tool, ['Batch']), {
                status: 3,
                phase: 'consumer',
                message: cause + diagnostic + '\n'
            })
        }
    })
})

const antt = process.env.RATTLE_TVM_ANTT
const core = process.env.RATTLE_TVM_CORE
if (core) {
    assert.ok(antt, 'Set RATTLE_TVM_ANTT with RATTLE_TVM_CORE')
    const checker = resolve(antt)
    test('The joint root includes each literal, listing, mark projection and step derivation', () => {
        const result = cli(0, 'check', '--antt', checker, '--core', resolve(core))
        assert.deepEqual(result.roots, batchRoots)
        assert.equal(result.proof, 'checked')
        assert.equal(result.coreRecheck, 'checked')
        const second = cli(0, 'replay')
        for (const key of [
            'resultsSha256',
            'modelSha256',
            'consumerSha256',
            'adapterSha256',
            'mountsSha256',
            'generatedSha256'
        ])
            assert.equal(result[key], second[key], key)
    })
    test('A fresh kernel judgment refuses rebinding, dropped steps, stack swaps, false gas and commits', () => {
        const terms = batch([vectors[0].request, vectors[4].request, vectors[20].request])
        const modules = ['P01', 'P02', ...Object.keys(terms)]
        stage(sources([]).files, terms, (dir) => {
            for (const [module, before, after] of [
                ['Batch', 'R0.checked', 'R1.checked'],
                ['Batch', 'E0.checked', 'E1.checked'],
                ['Execution0', 'P.running 32 52', 'P.running 32 51'],
                ['Trial0', 'P.step 0 0 (P.signed 20) [], ', ''],
                ['Trial0', 'P.number 22 0, P.number 20 0', 'P.number 20 0, P.number 22 0'],
                ['Trial0', 'P.halt 75 0', 'P.halt 74 0'],
                ['Trial0', 'P.halt 75 0 B.true [ P.number 42 0 ]', 'P.halt 75 0 B.true [ P.number 43 0 ]'],
                ['Trial2', 'P.halt 67 0 B.true [ P.number 317 0 ]', 'P.halt 67 0 B.true [ P.number 318 0 ]'],
                ['Trial1', 'P.exhausted 23', 'P.halt 23 0 B.true [ P.number 42 0 ]']
            ]) {
                const path = join(dir, 'tvm-model/consumer/src', module + '.antt')
                const changed = terms[module].replace(before, after)
                assert.notEqual(changed, terms[module])
                // An exhaustion has no commit flag. Supply the import for
                // the forged halt so a scope error cannot pass this test.
                const header = before === 'P.exhausted 23' ? 'use std.Bool as B\n' : ''
                writeFileSync(path, header + changed)
                assert.throws(
                    () => checkConsumer(dir, checker, modules),
                    (e: unknown) =>
                        e instanceof CheckFailure &&
                        e.status === 3 &&
                        e.message.includes(module + '.antt') &&
                        e.message.includes('TypeMismatch')
                )
                writeFileSync(path, terms[module])
            }
        })
    })
}
