import { hash, requireEvidence } from './data.ts'
import { request } from './profile.ts'
import { consumer, checkConsumer as admit, checkRoots as requireRoots } from './consumer.ts'
export { CheckFailure } from './consumer.ts'

const consumerModules = ['P01', 'Literal']
export const envelopeRoots = [
    'TvmConsumer.P01.encoding',
    'TvmConsumer.P01.accepted',
    'TvmConsumer.P01.exact-length',
    'TvmConsumer.P01.round-trip',
    'TvmConsumer.P01.binding',
    'TvmConsumer.P01.instantiate',
    'TvmConsumer.Literal.checked'
]

// Neither the case ID nor any text from a witness becomes AnTT syntax.
export function literal(input: Buffer, code: Buffer, n: number) {
    const list = (bytes: Buffer) => [...bytes, '[]'].join(' ∷ ')
    requireEvidence(Number.isInteger(n) && n >= 0 && n <= 127, 'Invalid literal length')
    return `from Prim.Native.Nat use ℕ
from std.List use List, [], ◌∷◌
from std.Bool use true
from std.Path use refl, ◌≡◌
from native.List use length
from tvm.Program use valid, payload, octets, same, length as count
from TvmConsumer.P01 use Claim, instantiate

abbrev pub input : List ℕ
input = ${list(input)}

abbrev pub code : List ℕ
code = ${list(code)}

admitted-input : valid input ≡ true
unfolding payload count octets same
admitted-input = refl

exact-code : payload input ≡ code
unfolding payload
exact-code = refl

exact-size : length code ≡ ${n}
exact-size = refl

pub checked : Claim input code ${n}
checked = instantiate input code ${n} admitted-input exact-code exact-size
`
}

export function envelope(raw: Buffer) {
    const { input, decoded } = request(raw)
    const bytes = Buffer.from(input.codeBocHex, 'hex')
    const body = bytes.subarray(13)
    const instance = literal(bytes, body, body.length)
    checkLiterals(instance, input.codeBocHex)
    const witness = {
        profile: input.profile,
        requestSha256: hash(raw),
        codeBocHex: input.codeBocHex,
        rootIndex: bytes[10],
        payloadHex: body.toString('hex'),
        byteLength: body.length,
        roots: envelopeRoots,
        literalSha256: hash(instance)
    }
    return { generated: { Literal: instance }, witness, decoded }
}

// Read the actual decimal literals back in hex. A consistently wrong encoder
// could otherwise change both lists and still prove a true equation.
export function checkLiterals(source: string, boc: string) {
    function hex(name: string) {
        const lines = source.split('\n').filter((line) => line.startsWith(name + ' = '))
        requireEvidence(lines.length === 1, 'Expected one ' + name + ' literal')
        const pieces = lines[0].slice(name.length + 3).split(' ∷ ')
        requireEvidence(pieces.pop() === '[]', 'Unterminated ' + name + ' literal')
        return pieces
            .map((s) => {
                const n = Number(s)
                requireEvidence(Number.isInteger(n) && n >= 0 && n < 256 && String(n) === s, 'Invalid octet')
                return n.toString(16).padStart(2, '0')
            })
            .join('')
    }
    const body = hex('code')
    requireEvidence(hex('input') === boc && body === boc.slice(26), 'Literal bytes differ from the request')
    requireEvidence(
        source.split('\n').includes('pub checked : Claim input code ' + body.length / 2),
        'Wrong literal byte count'
    )
}

export const p01 = consumer({
    obligation: 'P01',
    scope: 'cp0-arith-v1 single-root byte envelope only',
    adapter: ['tools/tvm/p01.ts'],
    schema: 'tvm-model/schemas/p01-witness.schema.json',
    modules: consumerModules,
    build: envelope
})
export const { withConsumer, check: checkP01, replay: replayP01 } = p01
export const checkConsumer = (dir: string, checker: string) => admit(dir, checker, consumerModules)
export const checkRoots = (output: string) => requireRoots(output, envelopeRoots)
