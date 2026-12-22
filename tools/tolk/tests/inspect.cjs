// Fixed vectors for the pilot, independent of the future Rattle model
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { readFileSync, readdirSync } = require('node:fs')
const { join } = require('node:path')
const { Cell, loadTransaction, loadShardAccount } = require('@ton/core')
const lock = require('../fixtures/baseline.json')
const schema = require('../fixtures/counter.schema.json')

const [, , project, variant] = process.argv
const build = join(project, 'build')
const traces = join(build, 'baseline', 'traces')
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const digest = bytes => createHash('sha256').update(bytes).digest()
const schemaHash = digest(JSON.stringify(schema))
assert.equal(schemaHash.toString('hex'), lock.schemaSha256)

function code(name, expected) {
    const artifact = read(join(build, name + '.json'))
    const abi = read(join(build, 'abi', name + '.json'))
    assert.equal(abi.compiler_version, lock.tolk)
    assert.equal(abi.abi_schema_version, '1.0')
    assert.equal(artifact.hash.toUpperCase(), expected)
    const hash = Cell.fromBase64(artifact.code_boc64).hash()
    assert.equal(hash.toString('hex').toUpperCase(), expected)
    const roots = Cell.fromBoc(readFileSync(join(build, 'boc', name + '.boc')))
    assert.equal(roots.length, 1)
    assert.deepEqual(roots[0].hash(), hash)
    return hash
}

const counter = code('Counter', variant === 'mutant' ? lock.mutant : lock.counter)
if (variant !== 'single') code('Relay', lock.relay)

function uint(value, size) {
    assert(value >= 0 && BigInt(value) < (1n << BigInt(8 * size)))
    return Buffer.from(value.toString(16).padStart(2 * size, '0'), 'hex')
}

function bits(cell) {
    assert.equal(cell.refs.length, 0)
    const n = cell.bits.length
    const padded = cell.beginParse().loadUintBig(n) << BigInt((8 - n % 8) % 8)
    return Buffer.concat([uint(n, 2), uint(padded, Math.ceil(n / 8))])
}

function addr(address) {
    assert.equal(address.workChain, 0)
    return Buffer.concat([uint(0, 1), address.hash])
}

function frame(...fields) {
    const payload = Buffer.concat([schemaHash, ...fields])
    const bytes = Buffer.concat([Buffer.from('RTK1'), uint(payload.length, 4), payload])
    return digest(bytes).toString('hex')
}

function storage(account) {
    const state = loadShardAccount(account.beginParse()).account.storage.state
    assert.equal(state.type, 'active')
    assert.deepEqual(state.state.code.hash(), counter)
    return state.state.data
}

function checkSingle(raw, pre, post, index) {
    const { info, body } = raw.inMessage
    const before = storage(pre)
    const after = storage(post)
    const data = after.beginParse()
    assert(data.loadAddress().equals(info.src))
    const last = data.loadUintBig(64)
    const n = data.loadUint(32)
    data.endParse()
    assert.equal(n, 7)
    assert.equal(last, variant === 'mutant' ? 2n : 1n)
    console.log(variant, 'Counter.last', String(last), 'Counter.n', n)
    if (variant !== 'single') return

    const request = frame(uint(1, 2), addr(info.dest), addr(info.src), uint(+info.bounced, 1),
        uint(info.value.coins, 16), bits(before), bits(body))
    const exit = raw.description.computePhase.exitCode
    const reply = frame(uint(+(exit !== 0), 1), uint(exit, 2), bits(after), uint(0, 1))
    assert.equal(raw.outMessagesCount, 0)
    assert.deepEqual([request, reply], lock.frames.slice(index * 2, index * 2 + 2))
}

const expected = new Map([['test single', [0, 0, 0, 402]]])
if (variant !== 'single') {
    expected.set('test relay ok', [0, 0, 0, 0, 0])
    expected.set('test relay bounce', [0, 0, 0, 0, 403, 0])
}
for (const name of readdirSync(traces).filter(name => name.endsWith('_trace.json'))) {
    const bundle = read(join(traces, name))
    const exits = expected.get(bundle.name)
    assert(exits, 'Duplicate or unexpected test ' + bundle.name)
    expected.delete(bundle.name)
    const records = bundle.traces.flatMap(t => t.transactions)
    assert.equal(records.length, exits.length)
    for (const [i, tx] of records.entries()) {
        const raw = loadTransaction(Cell.fromBase64(tx.raw_transaction).beginParse())
        const pre = Cell.fromBase64(tx.shard_account_before)
        const post = Cell.fromBase64(tx.shard_account)
        assert.deepEqual(raw.stateUpdate.oldHash, pre.refs[0].hash())
        assert.deepEqual(raw.stateUpdate.newHash, post.refs[0].hash())
        assert.equal(raw.description.computePhase.exitCode, exits[i])
        assert.equal(Boolean(tx.actions), exits[i] === 0)
        if (tx.actions) {
            const hash = Cell.fromBase64(tx.actions).hash().toString('hex')
            assert.equal(raw.description.actionPhase.actionListHash, BigInt('0x' + hash))
        }
        if (bundle.name === 'test single' && i >= 2) checkSingle(raw, pre, post, i - 2)
    }
}
assert.equal(expected.size, 0, 'Missing trace bundle')
