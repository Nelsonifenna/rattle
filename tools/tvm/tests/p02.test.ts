import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { checkConsumer, CheckFailure, checkProject, sources, stage } from '../lib/consumer.ts'
import { fixtures, hash, root } from '../lib/data.ts'
import { checkListing, instance, modules, p02 } from '../lib/p02.ts'
import { decode, type Instruction } from '../lib/profile.ts'
import { run } from '../lib/run.ts'
import { vectors } from '../lib/vectors.ts'

const original = join(fixtures, 'add42.json')
const raw = readFileSync(original)
const encode = (value: unknown) => Buffer.from(JSON.stringify(value))
function boc(hex: string) {
    return 'b5ee9c720101010100' + Buffer.from([hex.length / 2 + 2, 0, 0, hex.length]).toString('hex') + hex
}
const input = (hex: string) => encode({ ...vectors[0].request, codeBocHex: boc(hex) })

test('P02 exhausts all one- and two-byte streams against the instruction table', () => {
    const table = new Map<string, Instruction[]>()
    function add(bits: string, id: string, operand?: number) {
        table.set(bits, [
            { id, offset: 0, width: bits.length * 4, ...(operand === undefined ? {} : { operand }) }
        ])
    }
    for (const [hex, id] of Object.entries({
        '01': 'SWAP',
        '20': 'DUP',
        a0: 'ADD',
        a1: 'SUB',
        a3: 'NEGATE',
        a8: 'MUL',
        '83ff': 'PUSHNAN',
        b7a0: 'QADD',
        a984: 'MULDIV',
        a986: 'MULDIVC'
    }))
        add(hex, id)
    for (let i = -5; i <= 10; i++) add('7' + (i < 0 ? 16 + i : i).toString(16), 'PUSHINT_4', i)
    for (let i = -128; i <= 127; i++)
        add('80' + (i < 0 ? 256 + i : i).toString(16).padStart(2, '0'), 'PUSHINT_8', i)
    assert.equal(table.size, 282)
    const single = [...table].filter(([bits]) => bits.length === 2)
    for (const [left, [a]] of single)
        for (const [right, [b]] of single) table.set(left + right, [a, { ...b, offset: 8 }])
    assert.equal(table.size, 766)
    for (const size of [1, 2])
        for (let n = 0; n < 256 ** size; n++) {
            const hex = n.toString(16).padStart(2 * size, '0')
            const expected = table.get(hex)
            if (expected) {
                assert.deepEqual(decode(boc(hex)), expected)
                assert.deepEqual(
                    instance(input(hex)).witness.instructions,
                    expected.map((x) => ({
                        ...x,
                        operand: x.operand ?? null,
                        bits: hex.slice(x.offset / 4, (x.offset + x.width) / 4)
                    }))
                )
            } else assert.throws(() => decode(boc(hex)), { code: 'UNSUPPORTED_PROFILE' }, hex)
        }
})

test('P02 and run reject a bad suffix even after an underflow or out-of-gas prefix', () => {
    for (const prefix of ['a0', '807f', '70'.repeat(125)])
        for (const tail of ['80', '83', 'a9', 'b7', '83fe', 'a985', 'b7a1', '00']) {
            const bad = encode({
                ...vectors[0].request,
                codeBocHex: boc(prefix + tail),
                fuel: 1,
                gasLimit: prefix === 'a0' ? '100' : '0'
            })
            for (const tryIt of [instance, run]) {
                assert.throws(() => tryIt(bad), {
                    code: 'UNSUPPORTED_PROFILE',
                    message: 'Unknown or truncated opcode at bit ' + 4 * prefix.length
                })
            }
        }
    const empty = instance(input('')).witness
    assert.deepEqual(empty.instructions, [])
    const max = instance(input('7f'.repeat(127))).witness
    assert.equal(max.instructionCount, 127)
    assert.equal(max.totalBits, 1016)
    assert.equal(max.instructions.at(-1)?.offset, 1008)
    assert.equal(max.instructions.at(-1)?.operand, -1)
})

test('P02 reads back the operation list, original bytes, signs, cursor and claim', () => {
    const {
        generated: { Listing },
        witness: w
    } = instance(input('7b8080a984a986'))
    const check = (s: string) => checkListing(s, w.payloadHex, w.instructions)
    check(Listing)
    for (const [before, after] of [
        ['tiny 123', 'signed 123'],
        ['(neg_succ 4)', '(of_nat 5)'],
        ['(neg_succ 127)', '(of_nat 128)'],
        ['row 8 16', 'row 16 16'],
        ['row 8 16', 'row 8 8'],
        ['128, 128', '128, 127'],
        ['128, 128', '384, 128'],
        ['floor-product', 'ceil-product'],
        ['L.code 7 4', 'L.code 7 3']
    ]) {
        const edited = Listing.replaceAll(before, after)
        assert.notEqual(edited, Listing)
        assert.throws(() => check(edited))
    }
    assert.throws(() => check(Listing + 'listing = []\n'))
    assert.throws(() => checkListing(Listing, w.payloadHex + 'a0', w.instructions), /Incomplete/)
})

test('P02 offline replay rejects re-pinned semantic edits and a same-result substitution', () => {
    const w = p02.withConsumer(raw, (_, w) => w)
    const saved = encode(w)
    const replay = (b: Buffer) => p02.replay(raw, b, hash(b))
    assert.equal(replay(saved).proof, 'not-run')
    assert.throws(() => p02.replay(raw, saved, '0'.repeat(64)), /digest/)
    const other = input('80158015a0')
    assert.deepEqual(run(raw).outcome, run(other).outcome)
    const replacement = instance(other).witness
    for (const change of [
        { instructions: replacement.instructions, listingSha256: replacement.listingSha256 },
        { instructions: w.instructions.toReversed() },
        { instructions: w.instructions.slice(0, 2) },
        { instructionCount: 2 },
        { totalBits: 32 },
        { listingSha256: '0'.repeat(64) },
        ...[{ id: 'MUL' }, { bits: '8015' }, { operand: -20 }, { offset: 8 }, { width: 8 }].map((edit) => ({
            instructions: [{ ...w.instructions[0], ...edit }, ...w.instructions.slice(1)]
        }))
    ])
        assert.throws(() => replay(encode({ ...w, ...change })), /P02 witness differs at/)
    for (const change of [
        { instructions: [{ ...w.instructions[0], target: 0 }] },
        { roots: w.roots.slice(0, -1) },
        { roots: w.roots.toReversed() },
        { obligation: 'P01' },
        { proof: 'checked' }
    ])
        assert.throws(() => replay(encode({ ...w, ...change })), /Malformed P02/)
    assert.throws(() => replay(Buffer.from('{"instructionCount":3,' + saved.toString().slice(1))))
    assert.throws(() => p02.replay(other, saved, hash(saved)), /requestSha256/)
})

function scratch(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm p02 '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}
function cli(expected: number, ...args: string[]) {
    const child = spawnSync(process.execPath, [join(root, 'tools/tvm/p02.ts'), ...args, '--json'], {
        encoding: 'utf8',
        env: { PATH: '' },
        timeout: 240000
    })
    assert.equal(child.status, expected, child.stderr + child.stdout)
    const report = JSON.parse(child.stdout)
    assert.equal(report.status, expected)
    assert.equal(report.scope, p02.scope)
    return report
}

const antt = process.env.RATTLE_TVM_ANTT
const core = process.env.RATTLE_TVM_CORE
if (core) {
    assert.ok(antt, 'Set RATTLE_TVM_ANTT with RATTLE_TVM_CORE')
    const checker = resolve(antt)
    test('Both kernels accept the listing and replay uses an empty PATH', (t) => {
        const dir = scratch(t)
        for (const [i, payload] of [
            '',
            '7a7b7f807f808080ff83ffa0b7a0a1a3a8a984a9862001',
            '7f'.repeat(127)
        ].entries()) {
            const q = join(dir, i + '.json'),
                file = q + '.witness'
            writeFileSync(q, input(payload))
            const opts = ['--request', q, '--witness', file]
            const result = cli(0, 'check', ...opts, '--antt', checker, '--core', resolve(core))
            assert.equal(result.proof, 'checked')
            assert.equal(result.coreRecheck, 'checked')
            assert.equal(result.roots.length, 22)
            assert.equal(hash(readFileSync(file)), result.witnessSha256)
            const saved = cli(0, 'replay', ...opts, '--witness-sha256', result.witnessSha256)
            assert.equal(saved.proof, 'not-run')
            assert.equal(saved.coreRecheck, 'not-run')
        }
    })

    test('A new proof refuses changed operands, byte boundaries, counts and equal-output code', () => {
        p02.withConsumer(raw, (dir) => {
            const file = join(dir, 'tvm-model/consumer/src/Listing.antt')
            const source = readFileSync(file, 'utf8')
            for (const [edited, goal] of [
                [instance(input('80158015a0')).generated.Listing, 'decoded'],
                [source.replace('of_nat 20', 'of_nat 21'), 'fields'],
                [source.replace('row 16 16', 'row 8 16'), 'fields'],
                [source.replace('row 32 8', 'row 32 16'), 'fields'],
                [source.replace('count expected ≡ 3', 'count expected ≡ 2'), 'amount']
            ]) {
                writeFileSync(file, edited)
                assert.throws(
                    () => checkConsumer(dir, checker, modules),
                    (e: unknown) =>
                        e instanceof CheckFailure &&
                        e.status === 3 &&
                        e.message.includes('TypeMismatch: in `' + goal + '`')
                )
            }
        })
    })
    test('The consumer refuses loss of the suffix, a smaller domain and a missing proof', () => {
        p02.withConsumer(raw, (dir) => {
            const file = join(dir, 'tvm-model/antt/src/Decode.antt')
            const source = readFileSync(file, 'utf8')
            const start = source.slice(0, source.indexOf('pub signed-value :'))
            assert.ok(start.includes('pub tiny-value'))
            const weak =
                source.slice(0, source.indexOf('pub unique :')) +
                'pub unique : (a b : Op) (xs ys : Bytes) → Admitted a → Admitted b → put a xs ≡ put b ys → a ≡ b\n' +
                'unique a b xs ys ha hb e = sym (reads a xs ha) ∙ ap decode e ∙ reads b ys hb\n\n' +
                source.slice(source.indexOf('abbrev pub Head :'))
            for (const [edited, reason] of [
                [weak, 'TypeMismatch: in `unique`'],
                [
                    start +
                        'pub signed-value : (x : ℕ) → x < 128 → int8 x ≡ of_nat x\nsigned-value x h = grind linear\n',
                    'TypeMismatch: in `signed-value`'
                ],
                [
                    source.replace('signed-value x h = grind linear', 'signed-value x h = ?missing'),
                    'has 1 hole'
                ]
            ]) {
                writeFileSync(file, edited)
                assert.throws(
                    () => checkConsumer(dir, checker, modules),
                    (e: unknown) =>
                        e instanceof CheckFailure &&
                        e.status === 3 &&
                        e.message.includes('P02.antt') &&
                        e.message.includes(reason)
                )
            }
        })
    })

    test('The model must reject bad tails, keep widths and distinguish signs and rounding modes', () => {
        p02.withConsumer(raw, (dir) => {
            const file = join(dir, 'tvm-model/antt/src/Program.antt')
            const source = readFileSync(file, 'utf8')
            for (const [before, after, goal] of [
                ['&& complete (stream (payload bytes))', '', 'bad-tail'],
                ['size quiet = 2', 'size quiet = 1', 'similar'],
                ['eqb y 132) floor-product', 'eqb y 132) ceil-product', 'similar'],
                ['ltb x 128) (of_nat x)', 'ltb x 127) (of_nat x)', 'values']
            ]) {
                const changed = source.replace(before, after)
                assert.notEqual(changed, source)
                writeFileSync(file, changed)
                assert.throws(
                    () => checkConsumer(dir, checker, modules),
                    (e: unknown) =>
                        e instanceof CheckFailure &&
                        e.status === 3 &&
                        e.message.includes('DecodeBoundaries.antt') &&
                        e.message.includes('TypeMismatch: in `' + goal + '`')
                )
            }
        })
    })

    test('A lost listing object is inconclusive and cannot publish a witness', (t) => {
        const dir = scratch(t),
            file = join(dir, 'witness.json'),
            script = join(dir, 'checker')
        symlinkSync(checker, script + '.real')
        writeFileSync(
            script,
            `#!/bin/sh
set -eu
"$0.real" "$@"
if [ "$2" = src ]; then /bin/rm "$ANTT_CACHE_DIR/TvmConsumer.Listing.oantt"; fi
`,
            { mode: 0o700 }
        )
        const r = cli(
            5,
            'check',
            '--request',
            original,
            '--witness',
            file,
            '--antt',
            script,
            '--core',
            resolve(core)
        )
        assert.equal(r.proof, 'inconclusive')
        assert.equal(r.coreRecheck, 'not-run')
        assert.match(r.message, /Listing\.oantt/)
        assert.ok(!existsSync(file))
    })

    test('The same mismatched listing is a proof rejection when staged from the start', () => {
        const { generated, witness } = instance(raw)
        generated.Listing = instance(input('80158015a0')).generated.Listing
        stage(sources([]).files, generated, (dir, audit) => {
            assert.throws(
                () => checkProject(dir, audit, checker, resolve(core), modules, witness.roots),
                (e: unknown) =>
                    e instanceof CheckFailure &&
                    e.status === 3 &&
                    e.phase === 'consumer' &&
                    e.message.includes('TypeMismatch: in `decoded`')
            )
        })
    })

    test('Rejection of a rewritten listing is inconclusive at each checker invocation', (t) => {
        const dir = scratch(t)
        const replacement = instance(input('80158015a0')).generated.Listing
        writeFileSync(join(dir, 'Listing.antt'), replacement)
        // Keep the 20 + 22 literal. Both invocations of antt would reject
        // this 21 + 21 listing. Ask the core checker for a missing theorem
        // to exercise a real rejection after the cache is complete.
        const copy = '/bin/cp "${0%/*}"/Listing.antt src/Listing.antt'
        const missing = 'set -- --show TvmConsumer.P02.missing "$@"'
        const kernel = resolve(core)
        for (const [phase, action] of [
            ['no-cache', copy],
            ['cache', `if [ "$2" = src ]; then ${copy}; fi`],
            ['core', copy + '\n' + missing],
            ['unchanged', missing]
        ]) {
            const file = join(dir, phase + '.json')
            const wrapper = join(dir, phase)
            const isCore = phase === 'core' || phase === 'unchanged'
            symlinkSync(isCore ? kernel : checker, wrapper + '.real')
            writeFileSync(wrapper, `#!/bin/sh\nset -eu\n${action}\nexec "$0.real" "$@"\n`, {
                mode: 0o700
            })
            const options = ['check', '--request', original, '--witness', file]
            const tools = ['--antt', isCore ? checker : wrapper, '--core', isCore ? wrapper : kernel]
            const result = cli(phase === 'unchanged' ? 3 : 5, ...options, ...tools)
            assert.ok(!existsSync(file))
            assert.equal(result.proof, 'inconclusive')
            if (phase === 'unchanged') {
                assert.equal(result.code, 'P02_REJECTED')
                assert.equal(result.coreRecheck, 'rejected')
                assert.match(result.message, /no definition named "TvmConsumer\.P02\.missing"/)
            } else {
                assert.equal(result.code, 'INCOMPLETE_EVIDENCE')
                assert.equal(result.coreRecheck, isCore ? 'inconclusive' : 'not-run')
                assert.match(result.message, /Changed proof input .*Listing\.antt/)
            }
        }
    })

    test('The witness cannot outlive a consistent rewrite of the staged source', (t) => {
        const dir = scratch(t),
            file = join(dir, 'witness.json'),
            script = join(dir, 'checker')
        const { generated } = instance(input('80158015a0'))
        for (const [name, source] of Object.entries(generated))
            writeFileSync(join(dir, name + '.antt'), source)
        symlinkSync(checker, script + '.real')
        // The replacement is a valid proof of 21 + 21. Keep both generated
        // modules consistent so only binding to the original request can fail.
        writeFileSync(
            script,
            `#!/bin/sh
set -eu
/bin/cp "\${0%/*}"/Literal.antt src/Literal.antt
/bin/cp "\${0%/*}"/Listing.antt src/Listing.antt
exec "$0.real" "$@"
`,
            { mode: 0o700 }
        )
        const r = cli(
            5,
            'check',
            '--request',
            original,
            '--witness',
            file,
            '--antt',
            script,
            '--core',
            resolve(core)
        )
        assert.equal(r.proof, 'inconclusive')
        assert.equal(r.coreRecheck, 'not-run')
        assert.match(r.message, /Changed proof input .*Literal\.antt/)
        assert.ok(!existsSync(file))
    })
}
