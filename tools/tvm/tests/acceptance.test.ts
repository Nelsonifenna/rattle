import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    unlinkSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { clearSlot, commands, openReceipt, withQualificationSlot } from '../lib/acceptance.ts'
import { batchReport, batchRoots } from '../lib/batch.ts'
import { checkHistory, closure } from '../lib/closure.ts'
import {
    checkerTimeoutMs,
    checkConsumer,
    CheckFailure,
    checkProject,
    sources,
    stage,
    tree
} from '../lib/consumer.ts'
import { checkControls, expectedControls, statements } from '../lib/controls.ts'
import { canonical, hash, identity, model, read } from '../lib/data.ts'
import { Divergence, mixedFile } from '../lib/mixed.ts'
import { checkDefinitions, checkRunStatements } from '../lib/obligations.ts'
import { assumptions } from '../lib/proof.ts'
import {
    type Artifacts,
    claims,
    inspectRuns,
    limitations,
    readArtifacts,
    requiredIds,
    suite
} from '../lib/qualification.ts'
import { type References } from '../lib/reference-set.ts'
import { referenceTimeoutMs } from '../lib/sources.ts'
import { captureFile, type Corpus, vectors } from '../lib/vectors.ts'

const zero = '0'.repeat(64)
const encode = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n')
const profile = 'cp0-arith-v1'
function directory(t: TestContext) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm-acceptance-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    return dir
}

// Only exercise the receipt reader with this synthetic transport fixture.
// Real qualification must execute both runners on every input.
function fixture() {
    const { cases, resultsSha256 } = suite()
    const base = read<Corpus>(captureFile)
    const mixed = read<Corpus>(mixedFile)
    const references: References = {
        schema: 'tvm.references.v1',
        origin: 'fresh',
        binaries: { ...base.binaries, fift: hash('test Fift') },
        adapterSha256: base.adapterSha256,
        runs: [
            ...vectors.map((v) => base.captures[v.id]),
            ...cases.slice(24).map((q) => mixed.captures[q.case])
        ]
    }
    const { generatedSha256, adapterSha256 } = batchReport(cases)
    const proof: Artifacts['proof'] = {
        schema: 'tvm.qualification.v1',
        roots: batchRoots,
        generatedSha256,
        adapterSha256,
        resultsSha256,
        cases: inspectRuns(cases, references, resultsSha256, references.binaries.fift),
        proof: 'checked',
        coreRecheck: 'checked',
        comparison: 'matched',
        replay: 'matched'
    }
    return { cases, artifacts: { proof, references, controls: expectedControls() } }
}

test('Each required ID, root, immediate and negative judgment belongs to the reviewed suite', () => {
    assert.equal(new Set(requiredIds).size, 12)
    assert.equal(batchRoots.length, 59)
    assert.deepEqual(claims.flatMap((c) => c.roots).sort(), [...batchRoots].sort())
    assert.equal(claims.length, 9)
    for (const [i, claim] of claims.entries()) {
        assert.equal(claim.id, 'P0' + (i + 1))
        assert.ok(claim.roots.length > 0)
        for (const dependency of claim.dependsOn)
            assert.ok(claims.slice(0, i).some((c) => c.id === dependency))
    }
    const { controls } = expectedControls()
    assert.deepEqual(
        controls.map((c) => c.id),
        [
            'duplicate-key',
            'wrong-profile',
            'truncated-immediate',
            'excess-trailer',
            'outside-profile',
            'second-root',
            'cutoff',
            'stale-digest',
            'add-result',
            'scaled-result',
            'gas',
            'stack-order',
            'commit-on-failure',
            'raw-exit',
            'missing-commit',
            'disconnected',
            'missing-event',
            'opcode',
            'equal-answer',
            'cutoff-as-halt',
            'missing-library',
            'reindexed-result'
        ]
    )
    const { bad, good } = statements()
    assert.equal(Object.keys(bad).length, 12)
    assert.match(bad.BadEqualAnswer, /128, 21, 128, 21, 160/)
    assert.match(bad.BadAddResult, /I.of_nat 43/)
    assert.match(bad.BadScaledResult, /I.of_nat 318/)
    assert.match(good.Outcome, /O.cutoff \(P.returning/)
    assert.equal(new Set(controls.map((c) => c.inputSha256)).size, 22)
})

test('A receipt binds the exact binary paths by content and the canonical UTF-8 tree by name', () => {
    const a = Buffer.from('content'),
        b = Buffer.from('β')
    const files = new Map([
        ['δ', b],
        ['sub/a', a]
    ])
    assert.equal(tree(files), hash('sub/a\t7\t' + hash(a) + '\nδ\t2\t' + hash(b) + '\n'))
    for (const path of ['/abs', 'sub/../other', 'sub/./other', 'a//b', 'a\\b', 'a\nb', 'a\tb', ''])
        assert.throws(() => tree(new Map([[path, b]])), /source path/)
    const tools = {
        checker: join(model, 'consumer/src/P06.antt'),
        core: join(model, 'consumer/src/P07.antt')
    }
    const first = closure(tools)
    const swapped = closure({ checker: tools.core, core: tools.checker })
    assert.notEqual(first.fields.checkerSha256, swapped.fields.checkerSha256)
    assert.equal(first.fields.mountsSha256, swapped.fields.mountsSha256)
    const old = first.indices(a, a, a)
    for (const [key, inputs] of [
        ['proofIndexSha256', [b, a, a]],
        ['controlsIndexSha256', [a, a, b]],
        ['referenceIndexSha256', [a, b, a]]
    ] as const) {
        const changed = first.indices(...inputs)
        assert.deepEqual(
            Object.keys(old).filter((k) => old[k as keyof typeof old] !== changed[k as keyof typeof old]),
            [key]
        )
    }
})

test('Qualification requires a clean merged commit and unchanged dependencies on a later checkout', () => {
    const head = 'a'.repeat(40),
        main = 'b'.repeat(40),
        old = 'c'.repeat(40)
    let status = '',
        changes = '',
        merged = head,
        ancestor = old
    const git = (...args: string[]) => {
        switch (args[0]) {
            case 'rev-parse':
                return args.at(-1) === 'HEAD' ? head : main
            case 'status':
                return status
            case 'merge-base':
                return args[2] === main ? merged : ancestor
            case 'diff':
                for (const path of [
                    'tools/tvm',
                    'tvm-model/consumer',
                    'tvm-model/profiles',
                    'tvm-model/antt',
                    'tvm-model/sources.lock.json',
                    'antt',
                    'spec/tvm.spec.md',
                    'tools/tolk/src/json.ts'
                ])
                    assert.ok(args.includes(path))
                return changes
            default:
                throw new Error(args.join(' '))
        }
    }
    assert.equal(checkHistory(git), head)
    merged = old
    assert.throws(() => checkHistory(git), /origin\/main/)
    assert.equal(checkHistory(git, undefined, true), head)
    assert.equal(checkHistory(git, old), head)
    changes = 'tvm-model/profiles/oracle60-v1.json'
    assert.throws(() => checkHistory(git, old), /dependencies/)
    changes = ''
    ancestor = main
    assert.throws(() => checkHistory(git, old), /ancestor/)
    assert.throws(() => checkHistory(git, '--help'), /revision/)
    status = '?? unreviewed.antt'
    assert.throws(() => checkHistory(git, undefined, true), /clean checkout/)
})

test('An interrupted qualification cannot keep an earlier receipt or delete unrelated data', (t) => {
    const dir = directory(t)
    const target = join(dir, profile)
    mkdirSync(target)
    const receipt = join(target, 'receipt.json')
    const other = join(target, 'unrelated')
    writeFileSync(receipt, 'old')
    writeFileSync(other, 'keep')
    assert.throws(() => clearSlot(dir), /Unexpected file/)
    assert.equal(existsSync(receipt), false)
    assert.equal(existsSync(other), true)
    unlinkSync(other)
    const victim = join(dir, 'other-profile.json')
    writeFileSync(victim, 'old')
    symlinkSync(victim, receipt)
    assert.throws(() => clearSlot(dir), /Unexpected file/)
    assert.ok(existsSync(victim))
    unlinkSync(receipt)
    for (const name of ['proof', 'references', 'controls', 'receipt'])
        writeFileSync(join(target, name + '.json'), 'old')
    assert.equal(clearSlot(dir), target)
    assert.equal(existsSync(target), false)
    symlinkSync(dir, target)
    assert.throws(() => clearSlot(dir), /destination/)
    assert.ok(existsSync(victim))
})

test('A killed issuer releases the lock and only the next owner can reclaim partial output', (t) => {
    const parent = directory(t)
    const staging = join(parent, '.' + profile + '.working')
    const target = join(parent, profile)
    mkdirSync(target)
    writeFileSync(join(target, 'receipt.json'), 'old')
    const child = `
        import { withQualificationSlot } from ${JSON.stringify(import.meta.resolve('../lib/acceptance.ts'))}
        import { writeFileSync } from 'node:fs'
        import { join } from 'node:path'
        withQualificationSlot(process.argv[1], false, (slot) => {
            writeFileSync(join(slot, 'proof.json'), 'partial')
            process.kill(process.pid, 'SIGKILL')
        })
    `
    const killed = spawnSync(process.execPath, ['--input-type=module', '-e', child, parent], {
        encoding: 'utf8',
        timeout: 30000
    })
    assert.equal(killed.signal, 'SIGKILL', killed.stderr)
    assert.equal(existsSync(target), false)
    assert.equal(readFileSync(join(staging, 'proof.json'), 'utf8'), 'partial')
    withQualificationSlot(parent, false, (slot, dest) => {
        assert.deepEqual(readdirSync(slot), [])
        assert.equal(dest, target)
        writeFileSync(join(slot, 'receipt.json'), 'new')
        renameSync(slot, target)
    })
    assert.equal(existsSync(staging), false)
    assert.equal(readFileSync(join(target, 'receipt.json'), 'utf8'), 'new')
})

test('Concurrent qualification cannot clear a live slot or invalidate a receipt during preflight', (t) => {
    const parent = directory(t)
    const target = join(parent, profile)
    mkdirSync(target)
    const receipt = join(target, 'receipt.json')
    writeFileSync(receipt, 'published')
    withQualificationSlot(parent, true, (slot, dest) => {
        assert.equal(dest, undefined)
        const partial = join(slot, 'proof.json')
        writeFileSync(partial, 'working')
        for (const preflight of [true, false]) {
            assert.throws(() => withQualificationSlot(parent, preflight, () => assert.fail()), {
                status: 5,
                code: 'QUALIFICATION_BUSY'
            })
            assert.equal(readFileSync(partial, 'utf8'), 'working')
            assert.equal(readFileSync(receipt, 'utf8'), 'published')
        }
    })
    assert.equal(readFileSync(receipt, 'utf8'), 'published')
})

test('Recovery refuses links and unrelated files in the interrupted staging directory', (t) => {
    const parent = directory(t)
    const slot = join(parent, '.' + profile + '.working')
    const victim = join(parent, 'untouched')
    mkdirSync(victim)
    writeFileSync(join(victim, 'receipt.json'), 'keep')
    const recover = () => withQualificationSlot(parent, true, () => assert.fail())
    symlinkSync(victim, slot)
    assert.throws(recover, /Unexpected receipt destination/)
    unlinkSync(slot)
    mkdirSync(slot)
    symlinkSync(join(victim, 'receipt.json'), join(slot, 'receipt.json'))
    assert.throws(recover, /Unexpected file/)
    writeFileSync(join(slot, 'other'), 'unrelated')
    unlinkSync(join(slot, 'receipt.json'))
    writeFileSync(join(slot, 'receipt.json'), 'unrecognised directory')
    assert.throws(recover, /Unexpected file/)
    assert.equal(readFileSync(join(slot, 'receipt.json'), 'utf8'), 'unrecognised directory')
    assert.equal(readFileSync(join(slot, 'other'), 'utf8'), 'unrelated')
    assert.equal(readFileSync(join(victim, 'receipt.json'), 'utf8'), 'keep')
})

test('Recomputing the indices cannot license a different claim, runner result or refusal', (t) => {
    const dir = directory(t)
    const { artifacts, cases } = fixture()
    const receipt = join(dir, 'receipt.json')
    const inputs = closure({
        checker: join(model, 'consumer/src/P06.antt'),
        core: join(model, 'consumer/src/P07.antt')
    })
    const fiftSha256 = artifacts.references.binaries.fift
    function write(value: Artifacts, edits: Record<string, unknown> = {}) {
        const proof = encode(value.proof),
            controls = encode(value.controls),
            refs = encode(value.references)
        const record = {
            schema: 'tvm.acceptance.v1',
            revision: 'a'.repeat(40),
            profile,
            fiftSha256,
            ...inputs.fields,
            ...inputs.indices(proof, refs, controls),
            requiredIds,
            claims,
            counts: { catalogue: 919, qualified: 12, encodings: 282, vectors: 24, mixed: 256, controls: 22 },
            assumptions,
            limitations,
            metrics: {
                commands: commands(fiftSha256),
                wallMs: 1,
                peakKiB: 1,
                fuel: 512,
                maxSteps: 129,
                checkerTimeoutMs,
                referenceTimeoutMs
            },
            status: 'accepted',
            ...edits
        }
        for (const [name, bytes] of [
            ['proof', proof],
            ['controls', controls],
            ['references', refs]
        ] as const)
            writeFileSync(join(dir, name + '.json'), bytes)
        const bytes = encode(record)
        writeFileSync(receipt, bytes)
        return hash(bytes)
    }
    const pin = write(artifacts)
    const checked = openReceipt(receipt, pin, inputs)
    assert.equal(canonical(checked.saved), canonical(artifacts))
    assert.throws(() => openReceipt(receipt, zero, inputs), /digest/)
    assert.throws(() => openReceipt(receipt, pin, inputs, zero), /Fift binary/)
    for (const field of Object.keys(inputs.fields))
        assert.throws(
            () => openReceipt(receipt, write(artifacts, { [field]: zero }), inputs),
            /Stale receipt field/
        )
    for (const edits of [
        { assumptions: assumptions.slice(1) },
        { requiredIds: [...requiredIds.slice(0, 11), 'NOP'] },
        { claims: claims.map((c) => (c.id === 'P09' ? { ...c, dependsOn: [] } : c)) },
        { limitations: limitations.slice(1) },
        { status: 'pending' },
        { unreviewed: true }
    ])
        assert.throws(() => openReceipt(receipt, write(artifacts, edits), inputs), { status: 5 })
    for (const mutate of [
        (a: Artifacts) => {
            a.proof.roots.pop()
        },
        (a: Artifacts) => {
            a.proof.generatedSha256 = zero
        },
        (a: Artifacts) => {
            a.controls.controls[0].reason = 'timeout'
        },
        (a: Artifacts) => {
            a.controls.controls[8].inputSha256 = zero
        },
        (a: Artifacts) => {
            a.controls.controls.pop()
        },
        (a: Artifacts) => {
            a.references.runs[1] = a.references.runs[0]
        },
        (a: Artifacts) => {
            a.references.origin = 'pinned'
        }
    ]) {
        const next = structuredClone(artifacts)
        mutate(next)
        assert.throws(() => readArtifacts(next.proof, next.references, next.controls, cases, fiftSha256), {
            status: 5
        })
    }
    const stale = structuredClone(artifacts)
    stale.controls.controls[10].inputSha256 = identity('other false claim')
    assert.throws(() => openReceipt(receipt, write(stale), inputs), /negative control/)
    const wrong = structuredClone(artifacts)
    wrong.proof.cases[0].traceSha256 = zero
    assert.throws(() => openReceipt(receipt, write(wrong), inputs), /saved runs/)
    const fabricated = structuredClone(artifacts)
    const v = fabricated.references.runs[0]
    v.lean.stdout = v.lean.stdout.replace('"42"', '"43"')
    v.fift.stdout = v.fift.stdout.replace('int:42', 'int:43')
    assert.throws(
        () => openReceipt(receipt, write(fabricated), inputs),
        (e: unknown) => e instanceof Divergence && e.input.case === 'add42' && e.prefix.length > 0
    )
    const original = write(artifacts)
    assert.equal(original, pin)
    writeFileSync(join(dir, 'extra.antt'), '')
    assert.throws(() => openReceipt(receipt, pin, inputs), /membership/)
})

test('Repeated data declarations must agree on every constructor type', () => {
    const header = 'data "TvmConsumer.P05.Reached" : Type 0 where'
    const first = '  "TvmConsumer.P05.first" : "TvmConsumer.P05.Reached"'
    const block = [header, first, '  "TvmConsumer.P05.next" : A → B'].join('\n')
    const changed = block.replace('A → B', 'B → A')
    for (const scope of ['rules', 'run'] as const) {
        assert.throws(() => checkDefinitions(block + '\n\n' + changed, scope), {
            phase: 'core',
            status: 3,
            message: 'Conflicting definitions for P05.Reached'
        })
    }
})

const antt = process.env.RATTLE_TVM_ANTT
const core = process.env.RATTLE_TVM_CORE
if (core) {
    assert.ok(antt)
    const tools = { checker: resolve(antt), core: resolve(core) }
    test('Every intentional refusal is observed at its own statement and the control set is reproducible', () => {
        assert.deepEqual(checkControls(tools), expectedControls())
    })
    // Both changes still elaborate with all 58 printed theorem types intact.
    // The dependency check must reject the weakened declaration itself.
    function refusePredicate(module: string, weaken: (text: string) => string) {
        const { files } = sources([])
        const key = 'tvm-model/consumer/src/' + module + '.antt'
        const original = files.get(key)!.toString()
        const weakened = weaken(original)
        assert.notEqual(original, weakened)
        files.set(key, Buffer.from(weakened))
        stage(files, {}, (dir, audit) => {
            assert.throws(
                () =>
                    checkProject(
                        dir,
                        audit,
                        tools.checker,
                        tools.core,
                        ['P05', 'P06', 'P07', 'P08', 'P09', 'Published'],
                        batchRoots.slice(0, -1),
                        checkRunStatements
                    ),
                { phase: 'core', status: 3, message: 'Changed consumer predicate in ' + module }
            )
        })
    }
    test('Removing the commit premise while preserving every public type fails dependency inspection', () => {
        refusePredicate('P09', (source) =>
            source.replace('× Expected limit out obs (count ms)', '× Unit {0}').replace('result.1)', 'tt)')
        )
    })
    test('Restricting P05.Reached to the initial state fails even with unchanged root types', () => {
        refusePredicate('P05', (source) =>
            source
                .replace(/  next : \{s t : State\}[\s\S]*?→ Reached limit origin t\n/, '')
                .replace(/^path limit origin _ \(next .*\n/m, '')
        )
    })
    test('The unmodified consumer rejects a changed transfer cost, a false fuel bound and a lost commit', () => {
        for (const [name, original, change] of [
            ['Gas', '(transfer op _) = 10 + bits op + 50', '(transfer op _) = 10 + bits op + 49'],
            ['Run', '→ 129 ≤ fuel', '→ 128 ≤ fuel'],
            ['Observation', 'writes quit = 1', 'writes quit = 0']
        ]) {
            const { files } = sources([])
            const path = 'tvm-model/antt/src/' + name + '.antt'
            const source = files.get(path)!.toString()
            const mutant = source.replace(original, change)
            assert.notEqual(mutant, source)
            files.set(path, Buffer.from(mutant))
            stage(files, {}, (dir) =>
                assert.throws(
                    () => checkConsumer(dir, tools.checker, ['P09']),
                    (e: unknown) =>
                        e instanceof CheckFailure &&
                        e.status === 3 &&
                        e.message.includes(name + '.antt') &&
                        /TypeMismatch|omega|rejected/.test(e.message)
                )
            )
        }
    })
}
