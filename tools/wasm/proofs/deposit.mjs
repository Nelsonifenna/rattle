import assert from 'node:assert/strict'

// Split long lists to keep the surface syntax within the parser's nesting limit
export function list(bytes) {
    const parts = []
    for (let i = 0; i < bytes.length; i += 40) parts.push('[ ' + bytes.subarray(i, i + 40).join(', ') + ' ]')
    return '(' + parts.join(' ++ ') + ')'
}

const max = (1n << 64n) - 1n
const scenarios = [
    [7n, 0n, 60n, 100n, 60n],
    [7n, 60n, 50n, 100n, 60n],
    [7n, 60n, 40n, 100n, 100n],
    [8n, 0n, 1n, 0n, 0n],
    [7n, 101n, 0n, 100n, 101n],
    [max, max - 1n, 1n, max, max],
    [max, max, 1n, max, max]
]

// The engine exposes i64 as signed BigInt. The guest treats each bit pattern as u64.
export function checkCalls(bytes) {
    const unexpected = () => {
        throw Error('Unexpected runtime call from credit')
    }
    const module = new WebAssembly.Module(bytes)
    for (const [account, balance, amount, limit, expected] of scenarios) {
        const calls = []
        const { exports } = new WebAssembly.Instance(module, {
            rattle: { abort: unexpected, trap: unexpected, remainder: unexpected },
            ffi: {
                'app::limit': (a) => {
                    calls.push(BigInt.asUintN(64, a))
                    return limit
                }
            }
        })
        const result = exports.credit(account, balance, amount)
        assert.deepEqual(calls, [account], 'Unexpected account query')
        assert.equal(BigInt.asUintN(64, result), expected, 'Unexpected credit result')
    }
    return scenarios.length
}

function traces() {
    return scenarios
        .map(
            ([a, b, x, l, n], i) => `
pub case${i} : Trace ${a} ${b} ${x} ${l} ${n}
    × Run (λ _. ${l}) body [] (args (λ _. ${l}) ${a} ${b} ${x}) [] [ ${a} ] ${n}
unfolding policy dec_lt dec_le
case${i} = ((simp (pure-bind, trigger-bind, node-bind), simp pure-bind),
    theorem (λ _. ${l}) ${a} ${b} ${x} omega)
`
        )
        .join('')
}

// The pinned compiler writes a version line, a version vector, the type
// depth limit and eight metadata bytes before the function table. AnTT checks the
// count and every byte of the first reachable records, including their sizes.
export function records(mir, count) {
    assert.match(mir.subarray(0, 28).toString('latin1'), /^rattle [0-9a-f]{16} mir\n$/)
    assert.equal(mir.readBigUInt64LE(28), 10n, 'Unexpected MIR version vector length')
    assert.equal(mir.readUInt32LE(46), 128, 'Unexpected MIR configuration')
    const start = 58
    let pos = start + 1
    for (let i = 0; i < count; ++i) {
        pos += 9 + mir.readUInt8(pos + 8)
        pos += 4 + mir.readUInt32LE(pos)
        assert.ok(pos <= mir.length && pos - start <= 512, 'Invalid MIR record size')
    }
    return list(mir.subarray(start, pos))
}

export function depositTerm(bytes, mir) {
    assert.equal(bytes.length, 1455, 'Unsupported credit module layout')
    new WebAssembly.Module(bytes)
    const runtime = []
    let cursor = 268
    for (let n = 0; n < 12; n++) {
        const size = bytes[cursor++]
        if (size >= 128) assert.equal(bytes[cursor++], 1)
        runtime.push(list(bytes.subarray(cursor, cursor + size)))
        cursor += size
    }
    assert.equal(cursor, 1102, 'Unexpected credit function offset')
    return `from wasm.Deposit use Checked, theorem, refines, Run, body, args
from wasm.Credit use policy
from RattleWasmOutput.Packed use CreditRecords
from RattleWasmOutput.Deposit use Trace, Agrees, agrees, Settlement, settle
from RattleTrees.Proofs.Tree use pure-bind, node-bind, trigger-bind
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl
from native.Decide use dec_lt, dec_le

pub packed : CreditRecords ${records(mir, 2)}
packed = refl

pub result : (Checked
    ${list(bytes)}
    [ ${runtime.join(',\n      ')} ]
    ${list(bytes.subarray(1221))}) × Agrees × Settlement
unfolding dec_lt dec_le
result = ((refl, refl, refl, theorem, refines), agrees, settle)
${traces()}
`
}
