import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { checkConsumer, CheckFailure, checkProject, sources, stage } from '../lib/consumer.ts'
import { hash, root } from '../lib/data.ts'
import { checkInput, derivation, inspect, modules, rules } from '../lib/rules.ts'
import { vectors } from '../lib/vectors.ts'

const encode = (value: unknown) => Buffer.from(JSON.stringify(value))
const min = -(1n << 256n)
const max = -min - 1n
const int = (n: bigint | number) => ({ int: String(n) })
const nil = { null: true }
const nan = { nan: true }
const v01 = encode(vectors[0].request)
const v21 = encode(vectors[20].request)

function input(
    code: string,
    values: (bigint | number | null)[] = [],
    gas: number | bigint = 1000000,
    fuel = 512
) {
    const header = Buffer.from([code.length / 2 + 2, 0, 0, code.length])
    return encode({
        ...vectors[0].request,
        codeBocHex: 'b5ee9c720101010100' + header.toString('hex') + code,
        stack: values.map((n) => (n === null ? nil : int(n))),
        gasLimit: String(gas),
        fuel
    })
}
const moves = (raw: Buffer) => derivation(raw).witness.moves
const record = (raw: Buffer) => rules.withConsumer(raw, (_, w) => w)

test('P03 preserves the bottom of the stack and admits NaN only after execution', () => {
    const prefix = [min, null, max]
    assert.deepEqual(moves(input('83ff2001', prefix))[2].stack, [int(min), nil, int(max), nan, nan])
    assert.deepEqual(moves(input('2001', [3, null]))[0].stack, [int(3), nil, nil])
    assert.deepEqual(moves(input('01', [min, 2, 9]))[0].stack, [int(min), int(9), int(2)])
    assert.deepEqual(moves(input('a1', [...prefix, 9, 4]))[0].stack, [int(min), nil, int(max), int(5)])
    assert.deepEqual(moves(input('a0', [max, -1]))[0].stack, [int(max - 1n)])
    for (const args of [
        [max, 1],
        [min, -1]
    ]) {
        assert.equal(moves(input('a0', args))[0].fault, 4)
        assert.deepEqual(moves(input('b7a0', [null, ...args]))[0].stack, [nil, nan])
    }
    assert.equal(moves(input('a3', [min]))[0].fault, 4)
    for (const bad of [
        input('', [min - 1n]),
        input('', [max + 1n]),
        input('', Array(33).fill(0)),
        input('', [], 1n << 63n),
        input('', [], 5, 0),
        encode({ ...vectors[0].request, stack: [nan] })
    ])
        assert.throws(() => derivation(bad), { code: 'INVALID_REQUEST' })
})

test('P04 fits the quotient after wide multiplication and rounds in the requested direction', () => {
    for (const [x, y, d, down, up] of [
        [5, 1, 2, 2, 3],
        [-5, 1, 2, -3, -2],
        [5, 1, -2, -3, -2],
        [-5, 1, -2, 2, 3],
        [3, -2, 2, -3, -3],
        [3, 2, -2, -3, -3],
        [0, -5, -1, 0, 0],
        [min, min, min, min, min],
        [max, max, max, max, max]
    ]) {
        for (const [op, want] of [
            ['a984', down],
            ['a986', up]
        ] as const) {
            const m = moves(input(op, [null, x, y, d]))[0]
            assert.equal(m.destination, 'running')
            assert.deepEqual(m.stack, [nil, int(want)])
        }
    }
    for (const op of ['a984', 'a986']) {
        for (const values of [
            [5, 1, 0],
            [min, -1, 1],
            [max, 2, 1]
        ])
            assert.equal(moves(input(op, values))[0].fault, 4)
    }
    assert.deepEqual(moves(v21).at(-1)?.stack, [int(317)])
})

test('P03–P05 charge first, then test depth, tags, NaN and arithmetic, then charge the transfer', () => {
    for (const [op, values, why] of [
        ['a0', [null], 2],
        ['a984', [null, 0], 2],
        ['83ffa984', [null], 2],
        ['83ffa0', [null], 7],
        ['83ff01b7a0', [null], 7],
        ['a984', [null, 2, 0], 7],
        ['83ffa986', [null, 1], 7],
        ['83ffa0', [3], 4],
        ['83ffb7a0a3', [3], 4]
    ] as const) {
        const [fault, exit] = moves(input(op, [...values])).slice(-2)
        assert.equal(fault.fault, why)
        assert.equal(fault.destination, 'handling')
        assert.deepEqual(fault.stack, [int(0), int(why)])
        assert.deepEqual(exit, {
            ...fault,
            event: 'exc-quit',
            bits: null,
            destination: 'failed',
            stack: [int(0)]
        })
    }
    for (const [limit, charged, why, event] of [
        [17, 18, null, 'execute'],
        [18, 68, 2, 'transfer'],
        [67, 68, 2, 'transfer']
    ] as const) {
        assert.deepEqual(moves(input('a0', [null], limit)), [
            {
                event,
                bits: 'a0',
                fault: why,
                destination: 'depleted',
                pc: 8,
                paid: String(charged),
                stack: [int(charged)]
            }
        ])
    }
    const exact = moves(input('a0', [null], 68))
    assert.deepEqual(
        exact.map((m) => m.destination),
        ['handling', 'failed']
    )
    assert.deepEqual(moves(input('a0', [null], 68, 1)), exact.slice(0, 1))
    assert.equal(moves(input('', [], 4))[0].destination, 'depleted')
    assert.deepEqual(
        moves(input('', [], 5)).map((m) => m.destination),
        ['returning', 'succeeded']
    )
    assert.deepEqual(
        moves(input('', [], 5, 1)).map((m) => m.destination),
        ['returning']
    )
    assert.deepEqual(
        moves(v01).map((m) => [m.event, m.pc, m.paid]),
        [
            ['execute', 16, '26'],
            ['execute', 32, '52'],
            ['execute', 40, '70'],
            ['ret', 40, '75'],
            ['quit', 40, '75']
        ]
    )
})

test('Read back the exact top-first input and budgets before submitting a chain', () => {
    const raw = input('a1', [null, 9, -4])
    const {
        generated: { Execution }
    } = derivation(raw)
    const q = JSON.parse(raw.toString())
    checkInput(Execution, q)
    for (const [before, after] of [
        ['I.neg_succ 3', 'I.of_nat 4'],
        ['I.of_nat 9', 'I.of_nat 8'],
        ['V.null', 'V.nan'],
        [
            'V.integer (I.neg_succ 3), V.integer (I.of_nat 9)',
            'V.integer (I.of_nat 9), V.integer (I.neg_succ 3)'
        ],
        ['512 1000000', '511 1000000'],
        ['512 1000000', '512 1000001'],
        ['Literal as L', 'Literal2 as L']
    ]) {
        const bad = Execution.replaceAll(before, after)
        assert.notEqual(bad, Execution)
        assert.throws(() => checkInput(bad, q))
    }
    assert.throws(() => checkInput(Execution + 'initial = []\n', q))
})

test('Offline P03–P05 replay rejects rehashed changes to moves, inputs and proof evidence', () => {
    const w = record(v01)
    const saved = encode(w)
    const replay = (b: Buffer) => rules.replay(v01, b, hash(b))
    assert.deepEqual(replay(saved), {
        status: 0,
        obligation: 'P03-P05',
        replayed: true,
        witnessSha256: hash(saved),
        proof: 'not-run',
        coreRecheck: 'not-run'
    })
    assert.throws(() => rules.replay(v01, saved, '0'.repeat(64)), /digest/)
    const other = record(input('80158015a0'))
    assert.deepEqual(other.moves.at(-1), w.moves.at(-1))
    for (const change of [
        { moves: other.moves, executionSha256: other.executionSha256 },
        { moves: w.moves.slice(0, -1) },
        { moves: w.moves.toReversed() },
        { moves: [...w.moves, w.moves.at(-1)] },
        { gasLimit: '1000001' },
        { fuel: 511 },
        { stack: [int(1)] },
        { executionSha256: hash('changed') },
        { modelSha256: hash('other model') },
        { consumerSha256: hash('other consumer') },
        ...[
            { bits: '8015' },
            { pc: 24 },
            { paid: '27' },
            { stack: [int(-20)] },
            { destination: 'succeeded' },
            { event: 'transfer', fault: 2 }
        ].map((edit) => ({
            moves: [{ ...w.moves[0], ...edit }, ...w.moves.slice(1)]
        }))
    ])
        assert.throws(() => replay(encode({ ...w, ...change })), /P03-P05 witness differs at/)
    for (const change of [
        { moves: [{ ...w.moves[0], commit: true }] },
        { roots: w.roots.slice(0, -1) },
        { roots: w.roots.toReversed() },
        { proof: 'checked' },
        { stack: [nan] },
        { obligation: 'P05' }
    ])
        assert.throws(() => replay(encode({ ...w, ...change })), /Malformed P03-P05/)
    assert.throws(() => replay(Buffer.from('{"fuel":512,' + saved.toString().slice(1))))
    assert.throws(() => rules.replay(input('80158015a0'), saved, hash(saved)), /requestSha256/)
})

const changedCases = [
    [input('a1', [9, 4]), input('a1', [4, 9]), 'I.of_nat 5', 'I.neg_succ 4'],
    [input('a984', [5, 1, -2]), input('a986', [5, 1, -2]), 'I.neg_succ 2', 'I.neg_succ 1'],
    [input('a0', [null]), input('a0', [null, 1]), 'V.underflow', 'V.type-error']
] as const

test('Recalculate both digests after reversing SUB, rounding up or raising a type error first', () => {
    for (const [raw, other, before, after] of changedCases) {
        const {
            generated: { Execution }
        } = derivation(raw)
        const wrong = Execution.replaceAll(before, after)
        const w = record(raw)
        const changed = moves(other).map((m, i) => ({ ...m, bits: w.moves[i].bits }))
        // Keep the original request, decoded instruction and initial stack.
        // Replace all later states and their generated proof input together.
        assert.notEqual(wrong, Execution)
        assert.notDeepEqual(changed, w.moves)
        const saved = encode({ ...w, moves: changed, executionSha256: hash(wrong) })
        assert.throws(
            () => rules.replay(raw, saved, hash(saved)),
            /witness differs at (executionSha256|moves)/
        )
        const alteredMoves = encode({ ...w, moves: changed })
        assert.throws(() => rules.replay(raw, alteredMoves, hash(alteredMoves)), /witness differs at moves/)
    }
})

const antt = process.env.RATTLE_TVM_ANTT
const core = process.env.RATTLE_TVM_CORE
if (core) {
    assert.ok(antt, 'Set RATTLE_TVM_ANTT with RATTLE_TVM_CORE')
    const checker = resolve(antt),
        kernel = resolve(core)
    function cli(status: number, ...args: string[]) {
        const result = spawnSync(process.execPath, [join(root, 'tools/tvm/rules.ts'), ...args, '--json'], {
            env: { PATH: '' },
            encoding: 'utf8',
            timeout: 300000
        })
        assert.equal(result.status, status, result.stderr + result.stdout)
        const report = JSON.parse(result.stdout)
        assert.equal(report.status, status)
        assert.equal(report.scope, rules.scope)
        return report
    }

    test('Both kernels accept full and fuel-limited chains, replay needs no tools', (t) => {
        const dir = mkdtempSync(join(tmpdir(), 'tvm rules '))
        t.after(() => rmSync(dir, { recursive: true, force: true }))
        for (const [i, raw] of [
            input('', [], 5, 1),
            input('a0', [null], 68, 1),
            input('20'.repeat(127), Array(32).fill(min), (1n << 63n) - 1n, 1000000)
        ].entries()) {
            const q = join(dir, i + '.json'),
                file = q + '.witness'
            writeFileSync(q, raw)
            const options = ['--request', q, '--witness', file]
            const result = cli(0, 'check', ...options, '--antt', checker, '--core', kernel)
            assert.equal(result.proof, 'checked')
            assert.equal(result.coreRecheck, 'checked')
            const saved = readFileSync(file)
            const w = JSON.parse(saved.toString())
            assert.deepEqual(result.roots, w.roots)
            assert.ok(w.roots.includes('TvmConsumer.P05.checked'))
            assert.equal(result.witnessSha256, hash(saved))
            assert.deepEqual(w.moves, moves(raw))
            assert.equal(w.moves.length, i === 2 ? 129 : 1)
            if (i === 2) assert.equal(w.moves.at(-1).stack.length, 159)
            const report = cli(0, 'replay', ...options, '--witness-sha256', hash(saved))
            assert.equal(report.proof, 'not-run')
            assert.equal(report.coreRecheck, 'not-run')
            w.moves.at(-1).paid = '0'
            const forged = encode(w)
            writeFileSync(file, forged)
            const bad = cli(5, 'replay', ...options, '--witness-sha256', hash(forged))
            assert.match(bad.message, /witness differs at moves/)
        }
        const file = join(dir, 'no-output')
        const failure = cli(
            5,
            'check',
            '--request',
            join(dir, '0.json'),
            '--witness',
            file,
            '--antt',
            join(dir, 'missing'),
            '--core',
            kernel
        )
        assert.equal(failure.proof, 'not-run')
        assert.ok(!existsSync(file))
    })

    function rejects(generated: ReturnType<typeof derivation>['generated'], expected = /TypeMismatch/) {
        stage(sources([]).files, generated, (dir, audit) => {
            assert.throws(
                () => checkConsumer(dir, checker, modules),
                (e: unknown) => {
                    assert.ok(e instanceof CheckFailure)
                    assert.equal(e.status, 3, e.message)
                    assert.match(e.message, /src\/Execution\.antt:\d+:\d+:/, e.message)
                    assert.match(e.message, expected, e.message)
                    return true
                }
            )
            audit('consumer')
        })
    }

    test('A fresh derivation rejects false states, fault precedence and early or late quit', () => {
        for (const [raw, , before, after] of changedCases) {
            const { generated } = derivation(raw)
            rejects({ ...generated, Execution: generated.Execution.replaceAll(before, after) })
        }
        for (const [raw, before, after] of [
            [input('a0', [null], 67), 'P.depleted 8 68', 'P.depleted 8 67'],
            [input('a1', [9, 4]), 'P.drop 1', 'P.drop 0'],
            [input('a0', [null], 68), 'P.handling 8 68', 'P.handling 8 18'],
            [input('', [], 5, 1), '1 5 L.input', '2 5 L.input'],
            [input('', [], 5, 2), '2 5 L.input', '1 5 L.input']
        ] as const) {
            const { generated } = derivation(raw)
            const Execution = generated.Execution.replaceAll(before, after)
            assert.notEqual(Execution, generated.Execution)
            // An extra move beyond zero fuel is a tuple offered as a proof of bottom.
            const expected = before === '2 5 L.input' ? /ExpectedRecord: .*⊥/ : /TypeMismatch/
            rejects({ ...generated, Execution }, expected)
        }
    })

    // Change the implementation and its own rules together. Each producer
    // must still check on its own before testing the separate consumer.
    test('The consumer refuses internally consistent changes to each side of the producer proof', () => {
        const changes = [
            [
                ['Program', 'x -ᵢ y', 'y -ᵢ x'],
                ['Operations', 'x - y', 'y - x']
            ],
            [
                ['Program', 'floor-product xs = scaled false', 'floor-product xs = scaled true'],
                ['Operations', 'Triple false xs out', 'Triple true xs out'],
                ['Operations', 'triple false xs out', 'triple true xs out']
            ],
            [
                ['Program', 'scaled _ [ _, _ ] = err underflow', 'scaled _ [ _, _ ] = err type-error'],
                [
                    'Operations',
                    'Triple _ [ _, _ ] out = out ≡ err underflow',
                    'Triple _ [ _, _ ] out = out ≡ err type-error'
                ]
            ],
            [
                // Keep the producer's ledger and exact transfer boundary
                // consistent with its dispatcher and relational rules.
                ['Program', 'paid + 50', 'paid + 49'],
                ['Step', '+ 50', '+ 49'],
                ['Gas', '+ 50', '+ 49']
            ]
        ]
        for (const edits of changes) {
            const { files } = sources([])
            for (const [name, before, after] of edits) {
                const path = 'tvm-model/antt/src/' + name + '.antt'
                const original = files.get(path)!.toString()
                const changed = original.replaceAll(before, after)
                assert.notEqual(changed, original, before)
                files.set(path, Buffer.from(changed))
            }
            stage(files, {}, (dir, audit) => {
                const producer = spawnSync(checker, ['check', '--no-cache', 'src'], {
                    cwd: join(dir, 'tvm-model/antt'),
                    timeout: 240000,
                    encoding: 'utf8'
                })
                assert.equal(producer.status, 0, producer.stderr + producer.stdout)
                assert.throws(
                    () => checkConsumer(dir, checker, ['P03', 'P04', 'P05']),
                    (e: unknown) => {
                        assert.ok(e instanceof CheckFailure)
                        assert.equal(e.status, 3, e.message)
                        assert.match(e.message, /TypeMismatch/, e.message)
                        const gas = edits.some(([name]) => name === 'Gas')
                        assert.match(e.message, gas ? /P05\.antt/ : /P04\.antt/, e.message)
                        return true
                    }
                )
                audit('consumer')
            })
        }
    })

    test('A weaker axiom-free theorem under the right name cannot replace reachable-step soundness', () => {
        const { files } = sources([])
        const { generated, witness } = derivation(v01)
        const path = 'tvm-model/consumer/src/P05.antt'
        const source = files.get(path)!.toString()
        const body = source.indexOf('  pub checked :')
        assert.ok(body > 0)
        files.set(path, Buffer.from(source.slice(0, body) + '  pub checked : Unit {0}\n  checked = tt\n'))
        stage(files, generated, (dir, audit) => {
            assert.throws(
                () =>
                    checkProject(dir, audit, checker, kernel, modules, witness.roots, (types) =>
                        inspect(types, witness)
                    ),
                {
                    phase: 'core',
                    status: 3,
                    message: 'Wrong theorem type for TvmConsumer.P05.checked'
                }
            )
        })
    })
}
