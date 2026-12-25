import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { model, read } from '../lib/data.ts'
import { inputs, difference } from '../lib/step-model.ts'
import { interpret, resolveEdge } from '../lib/step-ir.ts'
import { reference } from '../lib/step-reference.ts'
import { compareStep, executors, recordings } from '../lib/step-compare.ts'
import { evaluate } from '../lib/step-antt.ts'

const { rows } = recordings()
const input = (id: string) => inputs.find((x) => x.id === id)!
const baseline = (id: string) =>
    reference(
        input(id),
        rows.find((x) => x.id === id)!
    )

test('Replay the independent VM log for every intermediate program', () => {
    assert.equal(rows.length, 26)
    for (const x of inputs) assert.equal(difference(baseline(x.id), interpret(x)), undefined, x.id)
    assert.throws(() => reference(input('V04'), rows[4]), /Different reference inputs/)
    const row = rows[0]
    assert.throws(
        () =>
            reference(input(row.id), {
                ...row,
                log: row.log.replace(/STEP [0-9A-F]{64}/, 'STEP ' + '0'.repeat(64))
            }),
        /Invalid VM log/
    )
})

test('Resolve both nested calls and restore c4 only on the saved return', () => {
    const saved = interpret(input('Saved')),
        live = interpret(input('Live'))
    assert.equal(input('Saved').codeBocHex, input('Live').codeBocHex)
    for (const r of [saved, live]) {
        assert.deepEqual(
            r.edges.map((e) => [e.pc, e.target]),
            [
                [248, 40],
                [224, 80],
                [224, 232],
                [248, 256]
            ]
        )
        assert.equal(r.steps[7].c4, 'original')
        assert.equal(r.steps[18].c4, 'empty')
        assert.equal(r.final.gas, 987)
    }
    assert.equal(saved.steps[18].saved, 'original')
    assert.equal(live.steps[18].saved, 'none')
    assert.equal(saved.steps[19].c4, 'original')
    assert.equal(live.steps[19].c4, 'empty')
    assert.equal(saved.final.c4, 'original')
    assert.equal(live.final.c4, 'empty')
    assert.equal(resolveEdge(224, undefined, 'none').status, 'unchecked')
    assert.equal(resolveEdge(224, { pc: 232, end: 248 }, undefined).status, 'unchecked')
    const unknown = { ...input('Saved'), codeBocHex: input('Saved').codeBocHex.replace('ed4401', 'ffff01') }
    assert.throws(() => interpret(unknown), {
        status: 5,
        code: 'UNCHECKED_PATH',
        message: 'Unchecked instruction or target at bit 0'
    })
    assert.throws(() => interpret({ ...input('Saved'), fuel: 8 }), /stopped at bit 80/)
})

test('Keep the final return, instruction exhaustion and exception charge separate', () => {
    for (const [id, gas, exit] of [
        ['V04', 23, 0],
        ['V05', 23, -14],
        ['V06', 68, 2],
        ['V07', 68, 7],
        ['V08', 68, 4],
        ['V19', 68, -14],
        ['V24', 18, -14]
    ] as const) {
        const run = baseline(id)
        assert.deepEqual([run.final.gas, run.final.exit, run.final.committed], [gas, exit, exit === 0])
    }
    const before = baseline('Saved'),
        after = structuredClone(before)
    after.steps[19].pc++
    const d = compareStep(input('Saved'), before, interpret(input('Saved')), after).firstDifference
    assert.deepEqual([d?.field, d?.expected, d?.actual, d?.transition.pc], ['pc', 232, 233, 224])
})

test('Identify the two evaluators and the trace adapters by file digest', () => {
    const versions = executors()
    for (const name of ['Program.antt', 'Continuation.antt'])
        assert.match(versions.antt[name], /^[a-f0-9]{64}$/)
    for (const name of ['step-ir.ts', 'step-antt.ts', 'step-reference.ts'])
        assert.match(versions.adapters[name], /^[a-f0-9]{64}$/)
    assert.notEqual(versions.antt['Program.antt'], versions.antt['Continuation.antt'])
})

const checker = process.env.RATTLE_TVM_ANTT
if (checker)
    test('Detect the first divergent ADD and return in a checked copy, then replay the original', () => {
        const base = join(model, 'antt'),
            dir = mkdtempSync(join(tmpdir(), 'tvm-rule-'))
        const cases = [input('V04'), input('Saved')]
        try {
            const project = read<{ mounts: Record<string, string> }>(join(base, 'antt-project.json'))
            for (const [key, path] of Object.entries(project.mounts))
                project.mounts[key] = resolve(base, path)
            writeFileSync(join(dir, 'antt-project.json'), JSON.stringify(project))
            cpSync(join(base, 'src'), join(dir, 'src'), { recursive: true })
            const change = (name: string, from: string, to: string) => {
                const path = join(dir, 'src', name + '.antt')
                const text = readFileSync(path, 'utf8')
                assert.ok(text.includes(from))
                writeFileSync(path, text.replace(from, to))
            }
            change('Program', 'apply-op sum xs = add-stack add xs', 'apply-op sum xs = binary false xs')
            change(
                'Continuation',
                'move implicit-return pc _ gas xs k v = ret pc gas xs k v',
                'move implicit-return pc _ gas xs (resume p end (restore old) k) v = ret pc gas xs (resume p end keep k) v\nmove implicit-return pc _ gas xs k v = ret pc gas xs k v'
            )
            const compare = (source: string) =>
                evaluate(checker, cases, source).map(({ result }, i) => {
                    const x = cases[i]
                    return compareStep(x, baseline(x.id), interpret(x), result)
                })
            const [add, ret] = compare(dir)
            assert.equal(add.comparison, 'mismatch')
            assert.equal(ret.comparison, 'mismatch')
            assert.deepEqual(add.firstDifference, {
                executor: 'antt',
                step: 1,
                pc: 8,
                field: 'stack',
                expected: ['42'],
                actual: ['-8'],
                transition: { index: 0, pc: 0, op: 'ADD' }
            })
            assert.deepEqual(ret.firstDifference, {
                executor: 'antt',
                step: 19,
                pc: 232,
                field: 'c4',
                expected: 'original',
                actual: 'empty',
                transition: { index: 18, pc: 224, op: 'implicit RET' }
            })
            for (const row of compare(base)) assert.equal(row.comparison, 'matched')
        } finally {
            rmSync(dir, { recursive: true, force: true })
        }
    })
