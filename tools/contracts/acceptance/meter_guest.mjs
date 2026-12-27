// Re-execute the pinned guest in V8. Admission, message delivery and FUEL belong to AVM.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.argv[2]
assert.ok(root, 'Pass the directory from avm-metered.sh')
const file = (...path) => readFileSync(join(root, ...path))
const json = (...path) => JSON.parse(file(...path))
const bytes = file('contract.wasm')
const sha256 = createHash('sha256').update(bytes).digest('hex')
assert.equal(sha256, 'b39abc35c694466c3816f6138acb154da4790c0916a5a5c3868ef6ebe028110f')
const price = json('price.json').findings
assert.equal(price.wasmSha256, sha256)
assert.equal(price.codeHash, json('settlement.json').codeHash)
const guest = new WebAssembly.Module(bytes)
assert.deepEqual(WebAssembly.Module.imports(guest), [])

function execute(input) {
    // Fresh memory and globals for each invocation, including rejected inputs.
    const host = new WebAssembly.Instance(guest).exports
    const address = host.avm_guest_alloc(input.length) >>> 0
    assert.ok(address)
    new Uint8Array(host.memory.buffer, address, input.length).set(input)
    const result = BigInt.asUintN(64, host.process_message(address, input.length))
    const ptr = Number(result >> 32n)
    const size = Number(result & 0xffffffffn)
    assert.equal(ptr === 0, size === 0)
    const output = Buffer.from(new Uint8Array(host.memory.buffer, ptr, size))
    if (ptr) host.avm_guest_free(ptr, size)
    host.avm_guest_free(address, input.length)
    return output
}

function permutations(xs) {
    return xs.length === 0 ? [[]] : xs.flatMap(x =>
        permutations(xs.filter(y => y !== x)).map(rest => [x, ...rest]))
}
const orders = permutations([0, 1, 2, 3])
const parties = ['buyer', 'worker']

function replay(sdk) {
    const base = json(sdk, 'base.json')
    const steps = [...base.setup, ...base.prepare]
    const names = ['wide', 'unused', 'retry', ...orders.flatMap(order =>
        parties.map(who => 'order-' + order.join('') + '-' + who))]
    for (const name of names) steps.push(...json(sdk, name + '.json').steps)
    assert.equal(steps.length, 337)
    const runs = steps.flatMap(step => step.runs)
    assert.equal(runs.length, 1201)
    const result = { recorded: runs.length }
    for (const row of runs) {
        assert.equal(row.vm_status, '0')
        check(row)
    }
    for (const [kind, count] of [['controls', 42], ['overlap', 18]]) {
        const cases = file(sdk, kind + '.jsonl').toString().trimEnd().split('\n').map(s => JSON.parse(s))
        assert.equal(cases.length, count)
        cases.forEach(check)
        result[kind] = count
    }
    return result
}

function check(row) {
    assert.equal(row.code_hash, price.codeHash)
    assert.equal(row.entrypoint, 'process_message')
    assert.equal(row.result, 'ok')
    assert.equal(row.trap_class, 'none')
    const input = Buffer.from(row.input, 'hex')
    assert.equal(input.toString('hex'), row.input)
    const raw = execute(input)
    // The SDK maps an empty result from a malformed header to VM status 43.
    assert.ok(raw.length <= Number(row.output_cap))
    assert.equal(Number(row.vm_status), raw.length ? 0 : 43)
    assert.equal(raw.toString('hex'), row.output)
}

// Independent ledger inputs. Only the guest reads these, never the stand.
const zeros = n => Buffer.alloc(n)
const cat = (...fields) => Buffer.concat(fields)
function le(value, width = 4) {
    const b = zeros(width)
    let v = BigInt(value)
    for (let i = 0; i < width; i++) {
        b[i] = Number(v & 255n)
        v >>= 8n
    }
    assert.equal(v, 0n)
    return b
}
const ok = (state, send = zeros(12)) =>
    cat(Buffer.from('ACMO'), le(0), le(1, 1), le(0), le(244), state, le(0), send)
const denied = cat(Buffer.from('ACMO'), le(1901), zeros(17))
const request = (who, value, side) =>
    cat(le(1), le(0), who, le(8, 16), le(1, 2), le(7), le(value, 16), le(203, 8),
        le(9), le(side, 1), le(value, 8), le(1), le(0), le(1002 + side, 8), le(0))

function template(step) {
    const b = Buffer.from(step.runs[1].input, 'hex')
    // Two balance entries, 244 state bytes and one 194-byte internal request.
    assert.equal(b.length, 756)
    assert.equal(b.readUInt16LE(260), 2)
    assert.equal(b.readUInt32LE(282), 7)
    assert.equal(b.readUInt32LE(302), 244)
    assert.equal(b.readUInt32LE(550), 194)
    assert.equal(b.readBigUInt64LE(562), 201n)
    return b
}

function apply(original, state, funds, action, expected) {
    const b = Buffer.from(original)
    le(funds, 16).copy(b, 286)
    state.copy(b, 306)
    action.copy(b, b.length - 18)
    assert.deepEqual(execute(b), expected)
}

const max = 0xffffffff
const seed = 429112
let cursor
function next() {
    cursor = (Math.imul(1664525, cursor) + 1013904223) >>> 0
    return cursor
}
const edges = [0, 1, 2, 13, 17, 375, 999, 1000, 1001, 65536, 2**31 - 1, 2**31, max - 1, max]
function sample(n) {
    if (n % 3 === 0) return edges[next() % edges.length]
    if (n % 3 === 1) return next() % 5000
    return next()
}
function job(index, slot) {
    if (index === 0) return { rate: max, cap: max, units: max, decline: false }
    if (index === 1) return { rate: max, cap: max, units: 0, decline: true }
    const rate = Math.max(1, sample(index + slot))
    const cap = Math.max(1, sample(next()))
    const units = sample(next())
    const decline = next() % 7 === 0
    return { rate, cap, units: decline ? 0 : units, decline }
}

function generated(sdk) {
    // Use identical jobs with each stand's account identities and message headers.
    cursor = seed
    const cases = parties.map(who => json(sdk, 'order-0123-' + who + '.json').steps)
    const invoice = template(cases[0][0])
    const claims = cases.map(steps => template(steps[4]))
    const claim = cat(le(5, 1), zeros(9))
    const stats = { ledgers: 8192, decisions: 0, withdrawals: 0, zeroDenied: 0, repeatDenied: 0, largest: 0 }
    for (let k = 0; k < stats.ledgers; k++) {
        const state = Buffer.from(invoice.subarray(306, 550))
        const jobs = Array.from({ length: 4 }, (_, i) => job(k, i))
        let funds = 0n
        let billed = 0n
        for (const [i, t] of jobs.entries()) {
            cat(le(1, 1), le(t.rate), le(t.cap), zeros(4)).copy(state, 192 + 13 * i)
            funds += BigInt(t.cap)
        }
        for (const i of orders[k % orders.length]) {
            const t = jobs[i]
            const raw = BigInt(t.units) * BigInt(t.rate) / 1000n
            const cost = raw > BigInt(t.cap) ? BigInt(t.cap) : raw
            const decision = t.decline ? 3 : 2
            const after = Buffer.from(state)
            after[192 + 13 * i] = decision
            le(cost).copy(after, 201 + 13 * i)
            const action = cat(le(decision, 1), le(i, 1), le(t.units), zeros(4))
            apply(invoice, state, funds, action, ok(after))
            after.copy(state)
            billed += cost
            stats.decisions++
        }
        const credits = [funds - billed, billed]
        for (const side of k % 2 === 0 ? [0, 1] : [1, 0]) {
            const value = credits[side]
            if (value === 0n) {
                apply(claims[side], state, funds, claim, denied)
                stats.zeroDenied++
                continue
            }
            const who = state.subarray(64 + 64 * side, 128 + 64 * side)
            const after = Buffer.from(state)
            after[35 + side] = 1
            le(1).copy(after, 40 + 4 * side)
            apply(claims[side], state, funds, claim, ok(after, request(who, value, side)))
            after.copy(state)
            funds -= value
            stats.withdrawals++
            stats.largest = Math.max(stats.largest, Number(value))
            apply(claims[side], state, funds, claim, denied)
            stats.repeatDenied++
        }
        assert.equal(funds, 0n)
    }
    assert.equal(stats.largest, 4 * max)
    assert.equal(stats.decisions, 4 * stats.ledgers)
    assert.equal(stats.withdrawals + stats.zeroDenied, 2 * stats.ledgers)
    assert.equal(stats.withdrawals, stats.repeatDenied)
    return stats
}

const report = { sha256, node: process.version, seed, scope: 'guest outputs before host delivery', hosts: {} }
for (const sdk of ['0.7.4', '0.7.7']) report.hosts[sdk] = { ...replay(sdk), constructed: generated(sdk) }
assert.deepEqual(report.hosts['0.7.4'], report.hosts['0.7.7'])
console.log(JSON.stringify(report, null, 2))
