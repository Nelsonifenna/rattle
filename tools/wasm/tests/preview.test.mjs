import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync as read } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { change, checkReport, fixture, home, verifyTerm } from './host-evidence.mjs'
import { split } from '../proofs/image.mjs'

const { toWasi } = await import(pathToFileURL(join(home, 'wasi.mjs')))
const source = read(new URL('./short-write.wat', import.meta.url), 'utf8')
const list = (items) => (items.length ? '[ ' + items.join(', ') + ' ]' : '[]')
const moduleBytes = (wat = source) => toWasi(execFileSync('wat2wasm', ['-', '--output=-'], { input: wat }))
const word = (n, width = 4) => {
    const bytes = Buffer.alloc(width)
    bytes.writeUIntLE(n, 0, Math.min(4, width))
    return bytes
}

// A deterministic host makes all bytes visible, including the clock,
// random sample and file metadata. The real runtimes run in wasi.test.mjs.
function observe(bytes, access = 'denied', replies = []) {
    const events = []
    const module = new WebAssembly.Module(bytes)
    const imports = {}
    const exit = Symbol()
    const memory = () => Buffer.from(guest.memory.buffer)
    const capture = (ptr, n) => {
        const payload = Buffer.from(memory().subarray(ptr, ptr + n))
        assert.equal(payload.length, n)
        events.push('read ' + ptr + ' ' + list(payload))
        return payload
    }
    function put(ptr, data) {
        assert.equal(data.copy(memory(), ptr), data.length)
        events.push('write ' + ptr + ' ' + list(data))
    }
    const plan = []
    let result
    let pages
    const granted = access !== 'denied'
    const note = Buffer.from('hello')
    function invoke(name, a) {
        const [fd, ptr, n, out] = a
        switch (name) {
            case 'proc_exit':
                result = 'exited ' + fd
                throw exit
            case 'fd_write': {
                assert.deepEqual([ptr, n, out], [0, 1, 8])
                const vec = capture(ptr, 8)
                const data = capture(vec.readUInt32LE(0), vec.readUInt32LE(4))
                const answer = replies[plan.length] ?? data.length
                if (plan.length < replies.length) {
                    assert.ok(answer <= data.length + 1)
                    plan.push(
                        answer < 0 ? 'errno ' + -answer : answer > data.length ? 'overrun' : 'wrote ' + answer
                    )
                }
                if (answer < 0) return -answer
                if (answer <= data.length) events.push('print ' + fd + ' ' + list(data.subarray(0, answer)))
                put(out, word(answer))
                break
            }
            case 'args_sizes_get':
                put(fd, word(2))
                put(ptr, word(Buffer.byteLength('program\0demo\0')))
                break
            case 'environ_sizes_get':
                put(fd, word(granted ? 1 : 0))
                put(ptr, word(granted ? Buffer.byteLength('DEMO=yes\0') : 0))
                break
            case 'clock_time_get':
            case 'clock_res_get':
                put(a.at(-1), word(1, 8))
                break
            case 'random_get':
                put(fd, word(42, ptr))
                break
            case 'fd_prestat_get':
                if (!granted) return 8
                put(ptr, Buffer.concat([word(0), word(6)]))
                break
            case 'path_open':
                assert.equal(capture(n, out).toString(), 'note.txt')
                assert.deepEqual(a.slice(4, 8), [0, 2097190n, 0n, 0])
                if (!granted) return 8
                if (access === 'missing') return 44
                put(a.at(-1), word(4))
                break
            case 'fd_fdstat_get':
                put(ptr, Buffer.concat([word(4, 8), word(2097190, 8), word(0, 8)]))
                break
            case 'fd_filestat_get': {
                const stat = Buffer.alloc(64)
                stat[16] = 4
                stat[24] = 1
                stat.writeBigUInt64LE(BigInt(note.length), 32)
                put(ptr, stat)
                break
            }
            case 'fd_seek':
                put(out, word(0, 8))
                break
            case 'fd_read': {
                const vec = capture(ptr, 8)
                assert.equal(vec.readUInt32LE(4), 8)
                put(vec.readUInt32LE(), note)
                put(out, word(note.length))
                break
            }
            case 'fd_tell':
                put(ptr, word(note.length, 8))
                break
            case 'fd_close':
                assert.equal(fd, 4)
                break
            default:
                assert.fail(name)
        }
        return 0
    }
    for (const [i, entry] of WebAssembly.Module.imports(module).entries()) {
        assert.equal(entry.module, 'wasi_snapshot_preview1')
        imports[entry.name] = (...args) => {
            const size = memory().length / 65536
            if (size !== pages) {
                // JavaScript sees both endpoints. AnTT must derive the
                // intervening allocation from the guest instructions.
                assert.deepEqual([pages, size], [131, 224])
                events.push('resize 131 161', 'resize 161 224')
                pages = size
            }
            events.push('enter ' + i + ' ' + list(args))
            const code = invoke(entry.name, args)
            events.push('leave ' + i + ' ' + list([code]))
            return code
        }
    }
    const guest = new WebAssembly.Instance(module, { wasi_snapshot_preview1: imports }).exports
    pages = memory().length / 65536
    try {
        guest._start()
        assert.fail('Expected proc_exit or a trap')
    } catch (error) {
        if (error instanceof WebAssembly.RuntimeError) result = 'fault'
        else if (error !== exit) throw error
    }
    assert.equal(plan.length, replies.length)
    const initial = '(initial ' + access + ' ' + list(plan) + ')'
    const chunks = []
    for (let i = 0; i < events.length; i += 32) chunks.push(list(events.slice(i, i + 32)))
    const expected = 'record { events = ' + (chunks.join(' ++\n    ') || '[]') + '; result = ' + result + ' }'
    return { events, result, initial, expected }
}

function check(profile, bytes, reports, produced) {
    checkReport({
        bytes,
        produced,
        reports,
        wasiProfile: profile,
        model: '(model ' + profile + ')',
        imports:
            'from RattleWasmOutput.WasiReturn use Checked, check\nfrom RattleWasmOutput.WasiImage use ' +
            profile +
            '\nfrom RattleWasmOutput.Preview use model, initial, ready, missing, denied, wrote, errno, overrun'
    })
}

function cover(bytes) {
    const proof = `from RattleWasmOutput.CounterImage use Image
from std.List use [], ◌∷◌, ◌++◌
abbrev pub file : Image
file = ${split(bytes).image}
`
    verifyTerm(proof, read(new URL('./wasi-streams.antt', import.meta.url), 'utf8'))
}

test('Cover every legal pair of write counts and errors in the adapted stream module', () => {
    const bytes = moduleBytes()
    cover(bytes)
    const reports = [[2, 2], [2, -65535], [-1], [0], [1], [3], [4]].map((replies) =>
        observe(bytes, 'denied', replies)
    )
    assert.equal(reports[0].result, 'exited 23')
    assert.deepEqual(
        reports[0].events.filter((e) => e.startsWith('print')),
        ['print 2 [ 69, 82 ]', 'print 1 [ 111, 117 ]']
    )
    assert.ok(reports.slice(1).every((r) => r.result === 'fault'))
    check('streams', bytes, reports)
})

test('Check the installed Preview 1 guest with a file, an empty directory and no preopen', (t) => {
    const bytes = fixture(t, 'wasi', 'wasi')
    const reports = ['ready', 'missing', 'denied'].map((access) => observe(bytes, access))
    assert.deepEqual(
        reports.map((r) => r.result),
        ['exited 0', 'exited 1', 'exited 0']
    )
    assert.ok(reports[0].events.some((e) => e.endsWith('[ 104, 101, 108, 108, 111 ]')))
    for (const report of reports.slice(1)) assert.ok(!report.events.some((e) => e.startsWith('enter 4 ')))
    check('files', bytes, reports)
})

test('Run the file guest one byte at a time and fail on the last write', (t) => {
    const bytes = fixture(t, 'wasi', 'wasi')
    const prefix = Array(46).fill(1)
    const success = observe(bytes, 'ready', [...prefix, 1])
    const stalled = observe(bytes, 'ready', [...prefix, 0, -44])
    const refused = observe(bytes, 'ready', [2, 1, -65535, 2])
    assert.equal(success.result, 'exited 0')
    assert.equal(success.events.filter((e) => e.startsWith('print 1 ')).length, 47)
    assert.equal(stalled.result, 'exited 1')
    assert.equal(stalled.events.filter((e) => e.startsWith('enter ') || e.startsWith('resize ')).length, 64)
    assert.equal(refused.result, 'exited 1')
    assert.ok(refused.events.includes('print 2 [ 112, 97 ]'))
    check('files', bytes, [success, stalled, refused])
})

test('Reject invalid ranges and descriptors before calling fd_write', () => {
    const first = 'i64.const 65536 i64.const 3 call $report'
    let proof = `from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.HostDialogue use Evidence, fault, verify
from RattleWasmOutput.Preview use model, initial, denied
from RattleWasmOutput.WasiImage use Adapted, streams
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl
`
    const end = 129 * 65536
    for (const [i, [fd, ptr, n]] of [
        [0, 65536, 3],
        [3, 65536, 3],
        [1, 65535, 3],
        [1, end - 1, 3],
        [2, end + 1, 0],
        [1, 4295032832, 3],
        [2, 65536, -1]
    ].entries()) {
        const send = 'i64.const ' + fd + ' i64.const ' + ptr + ' i64.const ' + n + ' call $write'
        const bytes = moduleBytes(source.replace(first, send))
        const report = observe(bytes)
        assert.deepEqual(report.events, [])
        assert.equal(report.result, 'fault')
        proof += `abbrev image-${i} : Image
image-${i} = ${split(bytes).image}
pub adapted-${i} : Adapted streams image-${i}
adapted-${i} = (refl, refl)
pub trap-${i} : Evidence (model streams) (initial denied []) image-${i} (record { events = []; result = fault })
trap-${i} = verify (model streams) (initial denied []) image-${i} (record { events = []; result = fault }) refl
`
    }
    verifyTerm(proof)
})

test('Reject changed wrappers, hidden reply changes and stale bytes even when exit agrees', () => {
    const bytes = moduleBytes()
    const original = observe(bytes, 'denied', [2, 2])
    const wide = moduleBytes(source.replace('i32.const 23', 'i32.const 279'))
    const mask = change(bytes, '41ff01711000', '41ff00711000')
    assert.deepEqual(observe(wide, 'denied', [2, 2]), original)
    assert.deepEqual(observe(mask, 'denied', [2, 2]), original)
    check('streams', wide, [original])
    assert.throws(() => check('streams', wide, [original], bytes), /TypeMismatch.*adapted/)
    assert.throws(() => check('streams', mask, [original]), /TypeMismatch.*wrappers/)

    const failed = observe(bytes, 'denied', [2, -8])
    const other = observe(bytes, 'denied', [2, -44])
    assert.equal(failed.result, other.result)
    assert.notEqual(failed.expected, other.expected)
    assert.throws(
        () => check('streams', bytes, [{ ...failed, expected: other.expected }]),
        /TypeMismatch.*execution/
    )
})

test('Reject the guest that treats one byte as a successful first write', () => {
    const bytes = moduleBytes(source.replace('call $report i64.const 2', 'call $report i64.const 1'))
    assert.equal(observe(bytes, 'denied', [1, 2]).result, 'exited 23')
    assert.throws(() => cover(bytes), /TypeMismatch.*cases/)
})
