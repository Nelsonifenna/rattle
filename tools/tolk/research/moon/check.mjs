import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'

const cli = process.env.RATTLE_TOLK_CLI ?? resolve(import.meta.dirname, '../../src/cli.ts')
const cwd = resolve(process.argv[2] ?? '.')
if (!existsSync(join(cwd, 'snapshot.json'))) {
    console.error('BLOCKED: run prepare.mjs with the original captures')
    process.exit(5)
}
function call(args, exit, offline = false) {
    const env = offline ? { ...process.env, PATH: '', RATTLE_SOURCE: '/absent' } : process.env
    const r = spawnSync(process.execPath, [cli, ...args, '--json'], { cwd, env, encoding: 'utf8' })
    assert.equal(r.status, exit, r.stderr + r.stdout)
    const result = JSON.parse(r.stdout)
    assert.notEqual(result.status, 'pass')
    assert.equal(result.tolkEquivalence, 'not-proved')
    return result
}
function run(exit = 0) {
    return call(['snapshot', 'run', '--dev', '--manifest', 'snapshot.json'], exit)
}
function replay(result, exit = 0, id = 'USDT') {
    return call(['replay', result.bundle, '--case', id, '--bundle-sha256', result.bundleSha256], exit, true)
}
function change(name, edit, test) {
    const file = join(cwd, name),
        bytes = readFileSync(file)
    try {
        writeFileSync(file, edit(bytes))
        return test()
    } finally {
        writeFileSync(file, bytes)
    }
}
function verify(result) {
    assert.equal(result.traceCheck, 'matched')
    assert.equal(result.modelProof, 'unproved')
    assert.deepEqual(result.coverageOrder, ['USDT', 'CELL', 'LONG', 'KABAN'])
    for (const [id, pool] of Object.entries(result.coverage)) {
        assert.equal(pool.sendsChecked, 6)
        assert.equal(pool.deliveriesFollowed, 0)
        const rows = pool.observations
        assert.equal(rows.length, 6)
        for (const [i, row] of rows.entries()) {
            assert.equal(row.exit, 0)
            assert.equal(row.sends.length, 1)
            assert.equal(row.sends[0].fields.query, String(i + 1))
            assert.equal(row.sends[0].fields.operation, i === 1 ? '0xff32da99' : '0x0f8a7ea5')
            assert.deepEqual(
                row.actions,
                i === 1
                    ? [
                          { type: 'reserve', mode: 0 },
                          { type: 'sendMsg', mode: 128 }
                      ]
                    : [{ type: 'sendMsg', mode: 0 }]
            )
            if (i) assert.equal(row.pre, rows[i - 1].post)
        }
        assert.equal(rows[1].pre, rows[2].pre)
        assert.notEqual(rows[2].pre, rows[2].post)
        assert.equal(replay(result, 0, id).traceCheck, 'matched')
    }
    const rows = result.coverage.USDT.observations
    assert.deepEqual(
        [0, 1, 2, 5].map((i) => rows[i].sends[0].fields.amount),
        ['714703', '1234567891', '880262', '703711']
    )
    assert.deepEqual([rows[1].request.minimum, rows[2].request.minimum], ['880263', '880262'])
    const delta = (key) => BigInt(rows[2].state['/moon/' + key]) - BigInt(rows[1].state['/moon/' + key])
    assert.equal(delta('protocol'), 1234567n)
    assert.equal(1234567891n - delta('protocol') - delta('x'), 3703703n)
}
// When requested, check the rule before running the development model
const checkedProperties = []
if (process.argv.includes('--prove-rule')) {
    const rule = JSON.parse(
        execFileSync('bash', [join(import.meta.dirname, 'check-rule.sh')], { encoding: 'utf8' })
    )
    assert.equal(
        rule.source,
        createHash('sha256')
            .update(readFileSync(join(cwd, 'lib.rt')))
            .digest('hex')
    )
    checkedProperties.push(rule)
}
const first = run()
verify(first)
const mutant = change(
    'lib.rt',
    (b) => b.toString().replace('paid >= minimum', 'paid > minimum'),
    () => run(4)
)
assert.equal(mutant.case, 'USDT')
assert.equal(mutant.error.step, 3)
assert.equal(mutant.error.code, 'STATE_MISMATCH')
assert.equal(mutant.error.path, '/moon/x')
assert.equal(mutant.error.expected, '939485891297')
assert.equal(mutant.error.actual, '940715520918')
const restored = run()
verify(restored)
for (const id of first.coverageOrder) {
    const normalized = (r) =>
        r.coverage[id].observations.map(({ request, pre, post, state, sends }) => ({
            request,
            pre,
            post,
            state,
            sends
        }))
    assert.deepEqual(normalized(first), normalized(restored))
}
assert.deepEqual(replay(mutant, 4).error, mutant.error)
const wrongAmount = change(
    'main.rt',
    (b) => b.toString().replace('protocol + cut, paid,', 'protocol + cut, paid + 1,'),
    () => run(4)
)
assert.equal(wrongAmount.error.path, '/sends/0/amount')
assert.equal(wrongAmount.error.step, 1)
const lowBit = change(
    'main.rt',
    (b) => b.toString().replace('high as u64, low as u64', 'high as u64, (low as u64) ^ 1'),
    () => run(4)
)
assert.equal(lowBit.error.path, '/moon/growth')
assert.equal(lowBit.error.step, 1)
assert([1n, -1n].includes(BigInt(lowBit.error.expected) - BigInt(lowBit.error.actual)))
for (const name of [
    'USDT-data.boc',
    'USDT-code.boc',
    'decoder.mjs',
    '.rattle-tolk/snapshot-dev/' + first.runId + '/oracle'
]) {
    change(
        name,
        (b) => Buffer.concat([b, Buffer.of(1)]),
        () => replay(first, 5)
    )
}
change(
    first.bundle,
    (b) => b.toString().replace('"unproved"', '"proved"'),
    () => replay(first, 5)
)
change(
    first.bundle,
    (b) => {
        const evidence = JSON.parse(b)
        evidence.cases[3].steps.pop()
        return JSON.stringify(evidence)
    },
    () => {
        const bundleSha256 = createHash('sha256')
            .update(readFileSync(join(cwd, first.bundle)))
            .digest('hex')
        assert.equal(replay({ ...first, bundleSha256 }, 5).error.code, 'SNAPSHOT_EVIDENCE')
    }
)
console.log(
    JSON.stringify(
        {
            checkedProperties,
            matched: first.runId,
            restored: restored.runId,
            control: mutant.runId,
            steps: 24,
            transfers: 20,
            refunds: 4,
            modelProof: first.modelProof,
            controlError: mutant.error
        },
        null,
        2
    )
)
