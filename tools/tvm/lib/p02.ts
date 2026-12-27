import { hash, requireEvidence } from './data.ts'
import { consumer } from './consumer.ts'
import { envelope, envelopeRoots } from './p01.ts'
import type { Instruction } from './profile.ts'

export const decoderRoots = [
    'reads',
    'consumes',
    'classify',
    'unique',
    'tiny-value',
    'signed-value',
    'exact',
    'serialized',
    'measure',
    'unique-stream',
    'unsupported',
    'reject-suffix',
    'preflight',
    'instantiate'
].map((name) => 'TvmConsumer.P02.' + name)
const roots = [...envelopeRoots, ...decoderRoots, 'TvmConsumer.Listing.checked']
export const adapter = ['tools/tvm/p02.ts', 'tools/tvm/lib/p02.ts']
export const schema = 'tvm-model/schemas/p02-witness.schema.json'

// Separate from the profile that drives decode(). A changed profile must
// also agree with the byte table in the independent AnTT consumer.
const fixed: Record<string, [string, string]> = {
    PUSHNAN: ['push-nan', '83ff'],
    ADD: ['sum', 'a0'],
    QADD: ['quiet', 'b7a0'],
    SUB: ['difference', 'a1'],
    NEGATE: ['opposite', 'a3'],
    MUL: ['product', 'a8'],
    MULDIV: ['floor-product', 'a984'],
    MULDIVC: ['ceil-product', 'a986'],
    DUP: ['duplicate', '20'],
    SWAP: ['exchange', '01']
}
type Row = Omit<Instruction, 'operand'> & { bits: string; operand: number | null }

export function operation({ id, bits }: Row) {
    if (id === 'PUSHINT_4') return 'tiny ' + parseInt(bits, 16)
    if (id === 'PUSHINT_8') return 'signed ' + parseInt(bits.slice(2), 16)
    requireEvidence(Object.hasOwn(fixed, id), 'Unknown instruction')
    return fixed[id][0]
}

function field({ offset, width, bits, operand }: Row, op: string) {
    const bytes = [...Buffer.from(bits, 'hex')].join(', ')
    const arg =
        operand === null
            ? 'none'
            : operand < 0
              ? '(some (neg_succ ' + (-operand - 1) + '))'
              : '(some (of_nat ' + operand + '))'
    return (
        'row ' +
        offset +
        ' ' +
        width +
        ' ' +
        (op.includes(' ') ? '(' + op + ')' : op) +
        ' [ ' +
        bytes +
        ' ] ' +
        arg
    )
}

function listing(rows: Row[], n: number) {
    const ops = rows.map(operation)
    const fields = rows.map((r, i) => field(r, ops[i]))
    const list = (items: string[]) => [...items, '[]'].join(' ∷ ')
    const names = new Set(ops.map((op) => op.split(' ')[0]))
    const ints = new Set<string>()
    for (const { operand } of rows) if (operand !== null) ints.add(operand < 0 ? 'neg_succ' : 'of_nat')
    const hasNone = rows.some((r) => r.operand === null)
    const claim = 'L.input L.code ' + n + ' ' + rows.length + ' expected listing'
    return `${ints.size ? 'from native.Int use ' + [...ints, 'computes'].join(', ') + '\n' : ''}from native.List use length as count
from std.List use List, []${rows.length ? ', ◌∷◌' : ''}
from std.Option use some${hasNone ? ', none' : ''}
from std.Path use refl, ◌≡◌
from tvm.Program use ${['Op', 'stream', 'scan', 'length', 'size', 'drop', 'decode', 'pair', ...names].join(', ')}
from TvmConsumer.P02 use Claim, instantiate, rows, Row${rows.length ? ', row' : ''}
use TvmConsumer.Literal as L

abbrev pub expected : List Op
expected = ${list(ops)}

abbrev pub listing : List Row
listing = ${list(fields)}

decoded : stream L.code ≡ some expected
unfolding scan decode pair size length drop
decoded = refl

amount : count expected ≡ ${rows.length}
amount = refl

fields : rows 0 expected ≡ listing
${ints.size ? 'unfolding computes\n' : ''}fields = refl

pub checked : Claim ${claim}
checked = instantiate ${claim} L.checked decoded amount fields
`
}

// Read both literal lists back. Recover instruction identity, signed value,
// width and bit position from the original octets, independently of decode().
export function checkListing(source: string, payloadHex: string, rows: Row[]) {
    const lines = source.split('\n')
    function list(name: string) {
        const entries = lines.filter((line) => line.startsWith(name + ' = '))
        requireEvidence(entries.length === 1, 'Expected one ' + name + ' literal')
        const items = entries[0].slice(name.length + 3).split(' ∷ ')
        requireEvidence(items.pop() === '[]' && items.length === rows.length, 'Wrong ' + name + ' length')
        return items
    }
    const expected = list('expected'),
        fields = list('listing')
    let pc = 0
    for (const [i, row] of rows.entries()) {
        const match =
            /^row (\d+) (\d+) (\(?(?:[a-z-]+)(?: \d+)?\)?) \[ (\d+(?:, \d+)?) \] (none|\(some \((?:of_nat|neg_succ) \d+\)\))$/.exec(
                fields[i]
            )
        requireEvidence(match, 'Malformed listing row ' + i)
        const [, offset, width, term, bytes, argument] = match
        const octets = bytes.split(', ').map(Number)
        const bits = Buffer.from(octets).toString('hex')
        requireEvidence(
            octets.every((x) => x <= 255) &&
                octets.join(', ') === bytes &&
                row.bits === bits &&
                bits === payloadHex.slice(pc / 4, pc / 4 + bits.length),
            'Wrong instruction bytes at bit ' + pc
        )
        requireEvidence(
            offset === String(pc) &&
                row.offset === pc &&
                width === String(bits.length * 4) &&
                row.width === bits.length * 4,
            'Wrong instruction span at bit ' + pc
        )
        let op: string,
            value: number | null = null
        const [x, y] = octets
        if (row.id === 'PUSHINT_4') {
            requireEvidence(octets.length === 1 && 112 <= x && x <= 127, 'Wrong tiny byte')
            op = 'tiny ' + x
            value = x <= 122 ? x - 112 : x - 128
        } else if (row.id === 'PUSHINT_8') {
            requireEvidence(x === 128 && octets.length === 2, 'Wrong int8 bytes')
            op = 'signed ' + y
            value = y >= 128 ? y - 256 : y
        } else {
            requireEvidence(
                Object.hasOwn(fixed, row.id) && fixed[row.id][1] === bits,
                'Wrong opcode at bit ' + pc
            )
            op = fixed[row.id][0]
        }
        requireEvidence(
            expected[i] === op && term === (value === null ? op : '(' + op + ')'),
            'Wrong constructor at bit ' + pc
        )
        const natural = argument.match(/^\(some \((of_nat|neg_succ) (0|[1-9]\d*)\)\)$/)
        const actual = natural
            ? natural[1] === 'of_nat'
                ? Number(natural[2])
                : -1 - Number(natural[2])
            : null
        requireEvidence(
            (argument === 'none' || natural) && actual === value && row.operand === value,
            'Wrong operand at bit ' + pc
        )
        pc += row.width
    }
    requireEvidence(pc === payloadHex.length * 4, 'Incomplete listing')
    const claim = 'pub checked : Claim L.input L.code ' + pc / 8 + ' ' + rows.length + ' expected listing'
    requireEvidence(lines.includes(claim), 'Wrong listing claim')
}

export function instance(raw: Buffer) {
    const { generated, witness, decoded } = envelope(raw)
    const instructions = decoded.map(({ id, offset, width, operand }) => ({
        id,
        offset,
        width,
        bits: witness.payloadHex.slice(offset / 4, (offset + width) / 4),
        operand: operand ?? null
    }))
    const source = listing(instructions, witness.byteLength)
    checkListing(source, witness.payloadHex, instructions)
    return {
        generated: { ...generated, Listing: source },
        witness: {
            ...witness,
            roots,
            instructions,
            instructionCount: instructions.length,
            totalBits: witness.byteLength * 8,
            listingSha256: hash(source)
        }
    }
}

export const modules = ['P01', 'Literal', 'P02', 'DecodeBoundaries', 'Listing']
export const p02 = consumer({
    obligation: 'P02',
    scope: 'cp0-arith-v1 single-root byte envelope and complete instruction stream',
    adapter,
    schema,
    modules,
    build: instance
})
