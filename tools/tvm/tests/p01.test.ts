import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { checkProject, sources, stage } from '../lib/consumer.ts'
import { fixtures, hash, root } from '../lib/data.ts'
import {
    checkConsumer,
    checkLiterals,
    checkRoots,
    envelope,
    envelopeRoots,
    literal,
    CheckFailure,
    replayP01,
    withConsumer
} from '../lib/p01.ts'
import { interpret } from '../lib/step-ir.ts'
import { inputs } from '../lib/step-model.ts'
import { vectors } from '../lib/vectors.ts'

const original = join(fixtures, 'add42.json')
const raw = readFileSync(original)
const boc = vectors[0].request.codeBocHex
const swapped = boc.replace('80148016', '80158015')
const encode = (data: unknown) => Buffer.from(JSON.stringify(data))
const bytes = (hex: string) => Buffer.from(hex, 'hex')
const maximum = 'b5ee9c720101010100810000fe' + '70'.repeat(127)

function scratch(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm p01 '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

function cli(status: number, ...args: string[]) {
    const p = spawnSync(process.execPath, [join(root, 'tools/tvm/p01.ts'), ...args, '--json'], {
        encoding: 'utf8',
        env: { PATH: '' },
        timeout: 240000
    })
    assert.equal(p.status, status, p.stderr + p.stdout)
    const result = JSON.parse(p.stdout)
    assert.equal(result.status, status)
    assert.equal(result.scope, 'cp0-arith-v1 single-root byte envelope only')
    return result
}

test('P01 reads back both literal lists at every accepted byte length', () => {
    for (let n = 0; n <= 127; n++) {
        const input = Buffer.concat([
            bytes('b5ee9c720101010100'),
            Buffer.from([n + 2, 0, 0, n * 2]),
            Buffer.alloc(n, 0x70)
        ])
        checkLiterals(literal(input, input.subarray(13), n), input.toString('hex'))
    }
    const replacement = literal(bytes(swapped), bytes(swapped).subarray(13), 5)
    assert.throws(() => checkLiterals(replacement, boc), /Literal bytes/)
    assert.throws(() => checkLiterals(replacement.replace('181 ∷', '437 ∷'), swapped), /Invalid octet/)
    assert.throws(
        () => checkLiterals(replacement.replace('Claim input code 5', 'Claim input code 4'), swapped),
        /Wrong literal/
    )
    assert.throws(() => checkLiterals(replacement + 'input = []\n', swapped), /Expected one/)
})

test('P01 replay rejects fresh pins for changed inputs, payloads, roots and source trees', () => {
    const record = withConsumer(raw, (_, w) => w)
    const saved = encode(record)
    assert.equal(replayP01(raw, saved, hash(saved)).proof, 'not-run')
    assert.throws(() => replayP01(raw, saved, '0'.repeat(64)), /digest/)
    const attempt = (edited: Buffer) => replayP01(raw, edited, hash(edited))
    // Both 20 + 22 and 21 + 21 leave 42 with the same instruction widths.
    assert.deepEqual(interpret({ ...inputs[0], codeBocHex: swapped }).final, interpret(inputs[0]).final)
    const alteredCode = swapped.slice(26)
    const forged = {
        ...record,
        payloadHex: alteredCode,
        literalSha256: hash(literal(bytes(boc), bytes(alteredCode), 5))
    }
    assert.throws(() => attempt(encode(forged)), /differs at payloadHex/)
    assert.throws(() => attempt(encode({ ...forged, codeBocHex: swapped })), /differs at codeBocHex/)
    assert.throws(() => attempt(encode({ ...record, byteLength: 4 })), /differs at byteLength/)
    for (const field of [
        'requestSha256',
        'literalSha256',
        'modelSha256',
        'consumerSha256',
        'mountsSha256',
        'adapterSha256'
    ])
        assert.throws(
            () => attempt(encode({ ...record, [field]: 'f'.repeat(64) })),
            new RegExp('differs at ' + field)
        )
    for (const change of [
        { rootIndex: 1 },
        { roots: record.roots.slice(1) },
        { roots: [...record.roots].reverse() },
        { proof: 'checked' },
        { payloadHex: 'A0' },
        { profile: 'other' },
        { byteLength: 128 }
    ])
        assert.throws(() => attempt(encode({ ...record, ...change })), /Malformed P01/)
    assert.throws(() => attempt(Buffer.from('{"byteLength":5,' + saved.toString().slice(1))))
    assert.throws(() => attempt(Buffer.from([0xff])))
    const replaced = encode({ ...vectors[0].request, codeBocHex: swapped })
    assert.throws(() => replayP01(replaced, saved, hash(saved)), /differs at requestSha256/)
})

test('P01 binds the empty payload and the maximum, and rejects malformed envelopes before staging', () => {
    for (const hex of [vectors[19].request.codeBocHex, maximum]) {
        const input = encode({ ...vectors[0].request, codeBocHex: hex })
        const record = withConsumer(input, (_, w) => w)
        assert.equal(record.byteLength, hex === maximum ? 127 : 0)
        assert.equal(record.payloadHex, hex.slice(26))
        const data = encode(record)
        assert.equal(replayP01(input, data, hash(data)).replayed, true)
    }
    for (const hex of [
        boc + '00',
        boc.slice(0, -2),
        boc.replace('070000', '070100'),
        boc.replace('0101010100', '0101010200'),
        boc.slice(0, 24) + '0c' + boc.slice(26)
    ]) {
        const bad = encode({ ...vectors[0].request, codeBocHex: hex })
        assert.throws(() => withConsumer(bad, () => assert.fail('staged invalid request')), { status: 2 })
    }
})

test('P01 requires each independent root and both kernel verdicts with no axioms', () => {
    const record = withConsumer(raw, (_, w) => w)
    const summary =
        '74 modules checked; not checked: 0 files with statements alone, 0 second files with the same items; not read: 1 other file'
    const result = [
        'kernel: new',
        summary,
        'kernel: proved',
        summary,
        ...record.roots.flatMap((name) => [
            '"' + name + '" : statement',
            '-- it rests on 1 other item; axioms: none'
        ]),
        'passed'
    ].join('\n')
    checkRoots(result)
    for (const token of ['kernel: new', 'kernel: proved', 'passed', ...record.roots])
        assert.throws(() => checkRoots(result.replace(token, 'missing')))
    assert.throws(
        () => checkRoots(result.replace('0 files with statements', '1 file with statements')),
        /Incomplete object/
    )
    assert.throws(() => checkRoots(result.replace('proved\n' + summary, 'proved\n')), /Incomplete object/)
    assert.throws(() => checkRoots(result.replace('axioms: none', 'axioms: trusted')), /conditional root/)
})

test('P01 checks usage and never treats a tool error as a successful proof', (t) => {
    const file = join(scratch(t), 'missing')
    const options = ['--request', original, '--witness', file]
    assert.equal(cli(2, 'replay', ...options, '--witness-sha256', 'bad').code, 'USAGE')
    assert.equal(
        cli(2, 'replay', ...options, '--witness-sha256', '0'.repeat(64), '--antt', file).code,
        'USAGE'
    )
    assert.equal(
        cli(2, 'check', ...options, '--request', original, '--antt', file, '--core', file).code,
        'USAGE'
    )
    assert.equal(cli(5, 'check', ...options, '--antt', file, '--core', file).proof, 'not-run')
    assert.equal(
        cli(5, 'check', ...options, '--antt', '/bin/false', '--core', '/bin/true').code,
        'INCOMPLETE_EVIDENCE'
    )
    const empty = cli(5, 'check', ...options, '--antt', '/bin/true', '--core', '/bin/true')
    assert.equal(empty.proof, 'inconclusive')
    assert.equal(empty.coreRecheck, 'not-run')
    assert.match(empty.message, /Missing admission/)
    assert.throws(() => readFileSync(file), { code: 'ENOENT' })
})

const antt = process.env.RATTLE_TVM_ANTT
const core = process.env.RATTLE_TVM_CORE
if (core) {
    assert.ok(antt, 'Set RATTLE_TVM_ANTT with RATTLE_TVM_CORE')
    const checker = resolve(antt)
    // Alter only the disposable project or its fresh cache, then run the real checker.
    function beforeCheck(t: TestContext, binary: string, change: string) {
        const file = join(scratch(t), 'checker')
        symlinkSync(resolve(binary), file + '.real')
        writeFileSync(file, `#!/bin/sh\nset -eu\n${change}\nexec "$0.real" "$@"\n`, { mode: 0o700 })
        return file
    }

    test('P01 rejects an unapproved axiom already present when the project is staged', () => {
        const { generated } = envelope(raw)
        generated.Literal += '\naxiom undeclared : ℕ\n'
        // Put the project-level refusal beyond the 2000-character report limit.
        const other = Object.fromEntries(
            Array.from({ length: 45 }, (_, i) => ['Other' + i, 'pub example : Unit {0}\nexample = tt\n'])
        )
        stage(sources([]).files, { ...generated, ...other }, (dir, audit) => {
            assert.throws(
                () => checkProject(dir, audit, checker, resolve(core), ['P01', 'Literal'], envelopeRoots),
                (e: unknown) =>
                    e instanceof CheckFailure &&
                    e.status === 3 &&
                    e.phase === 'consumer' &&
                    e.message.includes('AxiomNotAccepted')
            )
        })
    })

    test('P01 cannot attribute an axiom added by the checker to the original input', (t) => {
        const file = join(scratch(t), 'witness.json')
        const options = ['check', '--request', original, '--witness', file]
        const inject = beforeCheck(t, checker, "printf '\\naxiom undeclared : ℕ\\n' >> src/Literal.antt")
        const result = cli(5, ...options, '--antt', inject, '--core', resolve(core))
        assert.equal(result.code, 'INCOMPLETE_EVIDENCE')
        assert.equal(result.proof, 'inconclusive')
        assert.equal(result.coreRecheck, 'not-run')
        assert.match(result.message, /Changed proof input .*Literal\.antt/)
        assert.throws(() => readFileSync(file), { code: 'ENOENT' })
    })

    test('P01 reports a damaged object as inconclusive and a missing theorem as rejected', (t) => {
        const file = join(scratch(t), 'witness.json')
        const options = ['check', '--request', original, '--witness', file, '--antt', checker, '--core']
        const damage = beforeCheck(t, core, `printf '\\n' >> "$ANTT_CACHE_DIR/TvmConsumer.Literal.oantt"`)
        const broken = cli(5, ...options, damage)
        assert.equal(broken.code, 'INCOMPLETE_EVIDENCE')
        assert.equal(broken.proof, 'inconclusive')
        assert.equal(broken.coreRecheck, 'inconclusive')
        assert.match(broken.message, /Literal\.oantt.*is damaged/)
        assert.throws(() => readFileSync(file), { code: 'ENOENT' })

        const absent = beforeCheck(t, core, 'set -- --show TvmConsumer.P01.missing "$@"')
        const missing = cli(3, ...options, absent)
        assert.equal(missing.code, 'P01_REJECTED')
        assert.equal(missing.coreRecheck, 'rejected')
        assert.match(missing.message, /no definition named "TvmConsumer.P01.missing"/)
        assert.throws(() => readFileSync(file), { code: 'ENOENT' })
    })

    for (const name of ['P01', 'Literal']) {
        test(`P01 reports an incomplete cache when antt succeeds without the ${name} object`, (t) => {
            const file = join(scratch(t), 'witness.json')
            const options = ['check', '--request', original, '--witness', file]
            const object = 'TvmConsumer.' + name + '.oantt'
            // Model a failed cache write without exhausting the host filesystem.
            const omit = beforeCheck(
                t,
                checker,
                `if [ "$2" = src ]; then
    "$0.real" "$@"
    /bin/rm "$ANTT_CACHE_DIR/${object}"
    exit 0
fi`
            )
            const result = cli(5, ...options, '--antt', omit, '--core', resolve(core))
            assert.equal(result.code, 'INCOMPLETE_EVIDENCE')
            assert.equal(result.proof, 'inconclusive')
            assert.equal(result.coreRecheck, 'not-run')
            assert.ok(result.message.includes(object), result.message)
            assert.throws(() => readFileSync(file), { code: 'ENOENT' })
        })
    }

    test('P01 distinguishes unproved and ill-typed core items from unreadable inputs', (t) => {
        const file = join(scratch(t), 'witness.json')
        const options = ['check', '--request', original, '--witness', file, '--antt', checker, '--core']
        for (const [source, reason] of [
            ['axiom unproved : Type 0', /these have no proof,.*unproved/],
            ['wrong : Type 0\nwrong = Type 0', /the kernel refuses this \(TypeMismatch\)/]
        ] as const) {
            const extra = beforeCheck(
                t,
                core,
                `printf '%s\\n' '${source}' > extra.core.antt
set -- "$@" extra.core.antt`
            )
            const result = cli(3, ...options, extra)
            assert.equal(result.code, 'P01_REJECTED')
            assert.equal(result.proof, 'inconclusive')
            assert.equal(result.coreRecheck, 'rejected')
            assert.match(result.message, reason)
            assert.throws(() => readFileSync(file), { code: 'ENOENT' })
        }
    })

    test('The P01 consumer checks the original BoC in both kernels and replays with an empty PATH', (t) => {
        const file = join(scratch(t), 'witness.json')
        const options = ['--request', original, '--witness', file]
        const result = cli(0, 'check', ...options, '--antt', checker, '--core', resolve(core))
        assert.equal(result.proof, 'checked')
        assert.equal(result.coreRecheck, 'checked')
        assert.equal(result.roots.length, 7)
        const saved = readFileSync(file)
        assert.equal(result.witnessSha256, hash(saved))
        const r = cli(0, 'replay', ...options, '--witness-sha256', result.witnessSha256)
        assert.equal(r.proof, 'not-run')
        assert.equal(r.coreRecheck, 'not-run')
        const lie = encode({ ...JSON.parse(saved.toString()), payloadHex: swapped.slice(26) })
        writeFileSync(file, lie)
        assert.match(
            cli(5, 'replay', ...options, '--witness-sha256', hash(lie)).message,
            /differs at payloadHex/
        )
    })

    test('A fresh checker refuses the wrong code, length and root even with freshly generated terms', () => {
        withConsumer(raw, (dir) => {
            const file = join(dir, 'tvm-model/consumer/src/Literal.antt')
            for (const [source, goal] of [
                [literal(bytes(boc), bytes(swapped).subarray(13), 5), 'exact-code'],
                [literal(bytes(boc), bytes(boc).subarray(13), 4), 'exact-size'],
                [
                    literal(bytes(boc.replace('070000', '070100')), bytes(boc).subarray(13), 5),
                    'admitted-input'
                ]
            ]) {
                writeFileSync(file, source)
                assert.throws(
                    () => checkConsumer(dir, checker),
                    (e: unknown) =>
                        e instanceof CheckFailure &&
                        e.status === 3 &&
                        e.message.includes('TypeMismatch: in `' + goal + '`')
                )
            }
        })
    })

    test('The P01 consumer rejects a weaker conclusion, an extra premise and a missing proof', () => {
        withConsumer(raw, (dir) => {
            const file = join(dir, 'tvm-model/antt/src/Envelope.antt')
            const text = readFileSync(file, 'utf8')
            const prefix = text.slice(0, text.indexOf('pub binding :'))
            const signature = text.slice(0, text.indexOf('binding left right l r ='))
            assert.ok(prefix.includes('pub round-trip') && signature.includes('pub binding :'))
            function reject(source: string, reason: string) {
                writeFileSync(file, source)
                assert.throws(
                    () => checkConsumer(dir, checker),
                    (e: unknown) =>
                        e instanceof CheckFailure &&
                        e.status === 3 &&
                        e.message.includes('P01.antt') &&
                        e.message.includes(reason)
                )
            }
            const mismatch = 'TypeMismatch: in `binding`'
            reject(
                prefix + 'pub binding : (left right : Bytes) → left ≡ left\nbinding left right = refl\n',
                mismatch
            )
            // This proof is valid only because it asks the caller to assume the result.
            reject(
                signature.replace(
                    '→ (payload left ≡ payload right) ↔',
                    '→ left ≡ right\n    → (payload left ≡ payload right) ↔'
                ) + 'binding left right l r eq = (λ _. eq, ap payload)\n',
                mismatch
            )
            reject(signature + 'binding left right l r = ?missing\n', 'has 1 hole')
        })
    })
}
