import assert from 'node:assert/strict'

// Split long lists to keep the surface syntax within the parser's nesting limit
export function list(bytes) {
    if (!bytes.length) return '[]'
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

// Give AnTT the complete file. It locates the tables and checks the IDs.
export function records(mir) {
    assert.ok(mir.length > 0 && mir.length <= 2048, 'Unsupported MIR file size')
    return list(mir)
}

export function depositTerm(bytes, mir, source) {
    // The certificate fixes the last section and checks every preceding body.
    const nameBytes = 234
    assert.equal(bytes.length, 1484, 'Unsupported credit module layout')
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
from RattleWasmOutput.Sections use Credit as DecodedCredit, Instructions
from RattleWasmOutput.CreditSimulation use CreditSimulated, simulate-credit, InFiles, linked-credit
from RattleWasmOutput.History use Repeated, repeated
from RattleWasmOutput.Packed use CreditRecords
from RattleWasmOutput.MirStartup use startup
from RattleWasmOutput.CreditLaunch use launch
from RattleWasmOutput.GuestStartup use start as instantiate
from std.Bool use true
from std.Option use some, none
from RattleWasmOutput.MirDecoder use CreditUnit, credit-unit
from RattleWasmOutput.Source use CreditLowering, lower-credit, Credit as SourceCredit, Deposit, CreditEvidence, credit-terms, queries, operations, checked-credit, corresponds, progress
from RattleWasmOutput.Deposit use Trace, Agrees, agrees, Settlement, settle, foreign-id
from RattleTrees.Proofs.Tree use pure-bind, node-bind, trigger-bind
from Prim.Native.Nat use ℕ
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl
from native.Decide use dec_lt, dec_le

abbrev source-bytes : List ℕ
source-bytes = ${list(source)}

abbrev mir-bytes : List ℕ
mir-bytes = ${records(mir)}

pub parsed : SourceCredit source-bytes
parsed = refl

pub packed : CreditRecords mir-bytes
packed = (refl, refl, refl)

pub decoded-unit : CreditUnit mir-bytes
decoded-unit = credit-unit mir-bytes refl refl

pub lowering : CreditLowering source-bytes mir-bytes
lowering = lower-credit source-bytes mir-bytes parsed decoded-unit refl refl

abbrev module-bytes : List ℕ
module-bytes = ${list(bytes)}

pub instructions : Instructions module-bytes
instructions = refl

pub decoded : DecodedCredit module-bytes
decoded = (refl, refl)

abbrev runtime : List (List ℕ)
runtime = [ ${runtime.join(',\n      ')} ]

abbrev names : List ℕ
names = ${list(bytes.subarray(-nameBytes))}

pub result : Checked module-bytes runtime names × Agrees × Settlement × DecodedCredit module-bytes
unfolding dec_lt dec_le
result = ((refl, refl, refl, theorem, refines), agrees, settle, decoded)

pub simulated : CreditSimulated module-bytes
simulated = simulate-credit module-bytes instructions

pub application : InFiles mir-bytes module-bytes
application = linked-credit mir-bytes module-bytes instructions lowering.4 lowering.5 refl refl

pub translation : Deposit source-bytes mir-bytes module-bytes runtime names
translation = (parsed, packed, result.0, decoded, result.1, result.2, corresponds source-bytes parsed, progress source-bytes module-bytes parsed instructions, simulated, application)

pub history-proof : Repeated module-bytes
history-proof = repeated module-bytes instructions

pub certificate : CreditEvidence credit-terms queries operations source-bytes mir-bytes module-bytes
certificate = checked-credit runtime names translation history-proof lowering
    (launch mir-bytes module-bytes
       (startup mir-bytes (some foreign-id) (refl, λ _. refl))
       (instantiate true none module-bytes ((refl, refl, refl), tt))
       (λ _. ((refl, refl, refl, refl, refl, refl, refl),
              (refl, refl, refl, refl, refl, refl, refl), refl, refl))
       refl application)
${traces()}
`
}
