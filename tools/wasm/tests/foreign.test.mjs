import { test } from 'node:test'
import assert from 'node:assert/strict'
import { change, checkReport, fixture } from './host-evidence.mjs'
import nested from './ffi-nested/ffi.mjs'
import pair from './ffi/ffi.mjs'
import pointer from './ffi-pointer/ffi.mjs'

const list = (words) => (words.length ? '[ ' + words.join(', ') + ' ]' : '[]')

// Record the arguments that reach the JavaScript binding and the bytes it
// reads. The table lookup comes from the live instance, including on reentry.
function observe(bytes, profile) {
    const events = []
    const module = new WebAssembly.Module(bytes)
    const imports = WebAssembly.Module.imports(module)
    const memory = () => Buffer.from(guest.memory.buffer)
    const fits = (ptr) => ptr >= 0n && ptr + 8n <= BigInt(memory().length)
    const peek = (ptr) => memory().subarray(Number(ptr), Number(ptr) + 8)
    const record = (ptr) => events.push('read ' + ptr + ' ' + list(peek(ptr)))
    const callbacks = {
        get length() {
            return guest.callbacks.length
        },
        get(slot) {
            const fn = guest.callbacks.get(slot)
            if (!fn) return fn
            const id = Number(fn.name)
            assert.ok(Number.isInteger(id))
            return (...args) => {
                events.push('callback ' + slot + ' ' + id + ' ' + list(args))
                const result = fn(...args)
                events.push('resume ' + id + ' ' + result)
                return result
            }
        }
    }
    const host = {
        callbacks,
        get memory() {
            return guest.memory
        }
    }
    const bindings = { nested, pair, pointer }[profile](host)
    const handlers = {}
    for (const [i, { module, name }] of imports.entries()) {
        handlers[module] ??= {}
        handlers[module][name] = (...args) => {
            events.push('enter ' + i + ' ' + list(args))
            const [a, b, n] = args
            if (name === 'write') {
                const payload = memory().subarray(Number(b), Number(b + n))
                events.push('print ' + a + ' ' + list(payload), 'leave ' + i + ' ' + list([n]))
                return n
            }
            const apply = name === 'app::apply'
            const watched = apply && profile === 'nested' && fits(a) && fits(b)
            if ((apply || name === 'app::increment' || name === 'app::probe') && fits(a)) record(a)
            if (
                watched &&
                peek(a).readBigUInt64LE() > 0n &&
                peek(a).readBigUInt64LE() < BigInt(callbacks.length)
            )
                record(b)
            const reply = bindings[name](...args)
            if (name === 'app::increment') events.push('write ' + a + ' ' + list(peek(a)))
            if (watched) record(b)
            events.push('leave ' + i + ' ' + list(Array.isArray(reply) ? reply : [reply]))
            return reply
        }
    }

    const guest = new WebAssembly.Instance(module, handlers).exports
    let result
    try {
        result = 'returned ' + guest._start()
    } catch (error) {
        if (error.message === 'Invalid data pointer') result = 'bad-pointer'
        else if (error.message === 'Invalid callback index') result = 'bad-slot'
        else throw error
    }
    return { events, result, term: `record { events = [ ${events.join(', ')} ]; result = ${result} }` }
}

function verify(profile, bytes, expected, produced) {
    checkReport({
        bytes,
        expected,
        produced,
        model: '(model ' + profile + ')',
        imports: 'from RattleWasmOutput.Foreign use model, ' + profile
    })
}

for (const [name, profile, exit] of [
    ['ffi-nested', 'nested', 42],
    ['ffi', 'pair', 0],
    ['ffi-pointer', 'pointer', 0]
]) {
    test('Replay the ' + name + ' guest with the calls and memory seen by the host', (t) => {
        const bytes = fixture(t, name, 'ffi')
        const report = observe(bytes, profile)
        assert.equal(report.result, 'returned ' + exit)
        if (profile === 'nested') {
            assert.deepEqual(
                report.events.filter((e) => e.startsWith('resume')),
                ['resume 20 42', 'resume 17 42']
            )
            assert.ok(report.events.includes('write 8454136 [ 42, 0, 0, 0, 0, 0, 0, 0 ]'))
        }
        verify(profile, bytes, report.term)
    })
}

test('Reject a different callback order with the same final value', (t) => {
    const bytes = fixture(t, 'ffi-nested', 'ffi')
    const other = change(bytes, '41010b0211140a', '41010b0214110a')
    const expected = observe(bytes, 'nested')
    const actual = observe(other, 'nested')
    assert.equal(actual.result, expected.result)
    assert.notDeepEqual(actual.events, expected.events)
    verify('nested', other, actual.term)
    assert.throws(() => verify('nested', other, expected.term), /TypeMismatch.*execution/)
})

test('Stop at an invalid callback address or null slot without resuming the parent', (t) => {
    const bytes = fixture(t, 'ffi-nested', 'ffi')
    for (const [image, failure] of [
        [change(bytes, '42888084042107', '42feff87042107'), 'bad-pointer'],
        [change(bytes, '0b09010000000000000002', '0b09000000000000000002'), 'bad-slot']
    ]) {
        const actual = observe(image, 'nested')
        assert.equal(actual.result, failure)
        assert.ok(!actual.events.some((event) => event.startsWith('leave')))
        verify('nested', image, actual.term)
    }
})

test('Reject stale bytes, a changed import type, a lost write and a different reply', (t) => {
    const bytes = fixture(t, 'ffi-nested', 'ffi')
    const { term } = observe(bytes, 'nested')
    const signature = change(bytes, '60027c7c017c', '60027d7c017c')
    const names = change(
        bytes,
        Buffer.from('rt.map_pages').toString('hex'),
        Buffer.from('rt.map_Pages').toString('hex')
    )
    assert.throws(() => verify('nested', names, term, bytes), /TypeMismatch.*checked/)
    for (const [image, expected] of [
        [signature, term],
        [bytes, term.replace(/write 8454136 \[.*?\], /, '')],
        [bytes, term.replace('leave 4 [ 42 ]', 'leave 4 [ 41 ]')]
    ]) {
        assert.ok(image !== bytes || term !== expected)
        assert.throws(() => verify('nested', image, expected), /TypeMismatch.*execution/)
    }
})
