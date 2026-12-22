import assert from 'node:assert/strict'

// Split long lists to keep the surface syntax within the parser's nesting limit
function list(bytes) {
    const parts = []
    for (let i = 0; i < bytes.length; i += 40) parts.push('[ ' + bytes.subarray(i, i + 40).join(', ') + ' ]')
    return '(' + parts.join(' ++ ') + ')'
}

export function depositTerm(bytes) {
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
    return `from wasm.Deposit use Checked, theorem, refines
from std.List use [], ◌∷◌, ◌++◌
from std.Path use refl
from native.Decide use dec_lt, dec_le

pub result : Checked
    ${list(bytes)}
    [ ${runtime.join(',\n      ')} ]
    ${list(bytes.subarray(1221))}
unfolding dec_lt dec_le
result = (refl, refl, refl, theorem, refines)
`
}
