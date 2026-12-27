import { identity, requireEvidence } from './data.ts'
import { checkProject, CheckFailure, sources, stage } from './consumer.ts'
import { envelopeRoots } from './p01.ts'
import { adapter, decoderRoots, instance, operation, schema } from './p02.ts'
import { decode, type Request, type StackItem } from './profile.ts'
import { run } from './run.ts'

const list = (items: string[]) => (items.length ? '[ ' + items.join(', ') + ' ]' : '[]')
const op = (text: string) => (text.includes(' ') ? '(P.' + text + ')' : 'P.' + text)
function stack(items: StackItem[]) {
    return list(
        items.toReversed().map((x) => {
            if ('null' in x) return 'P.absent'
            if ('nan' in x) return 'P.invalid-number'
            return x.int.startsWith('-') ? 'P.number 0 ' + x.int.slice(1) : 'P.number ' + x.int + ' 0'
        })
    )
}

// The executable model records the state just before each instruction and
// implicit return, then a halt or the charge that exhausted the budget.
// Check that projection directly, including the original raw operation.
function ground(raw: Buffer, rows: ReturnType<typeof instance>['witness']['instructions'], index: number) {
    const { input, trace, outcome } = run(raw)
    requireEvidence(outcome.kind === 'halt', 'No ground claim for an analysis cutoff')
    const initial = input.stack.toReversed().map((x) => {
        if ('null' in x) return 'V.null'
        const n = BigInt(x.int)
        return 'V.integer (I.' + (n < 0n ? 'neg_succ ' + (-n - 1n) : 'of_nat ' + n) + ')'
    })
    const terms: string[] = []
    for (const event of trace.events) {
        if (event.kind !== 'instruction' && event.kind !== 'implicit-ret') continue
        const pc = event.before.pc
        const paid = BigInt(input.gasLimit) - BigInt(event.gasBefore)
        let token = 'P.implicit-return'
        if (event.kind === 'instruction') {
            const row = rows[terms.length]
            const inst = event.instruction
            requireEvidence(
                row &&
                    inst &&
                    inst.bits === row.bits &&
                    inst.operand === row.operand &&
                    inst.id === row.id &&
                    pc === row.offset,
                'Trace and listing differ at bit ' + pc
            )
            token = op(operation(row))
        }
        terms.push('P.step ' + pc + ' ' + paid + ' ' + token + ' ' + stack(event.before.stack))
    }
    terms.push(
        outcome.exitCode === -14
            ? 'P.exhausted ' + outcome.gasConsumed
            : 'P.halt ' +
                  outcome.gasConsumed +
                  ' ' +
                  outcome.exitCode +
                  ' B.' +
                  outcome.committed +
                  ' ' +
                  stack(outcome.stack)
    )
    return `from std.List use [], ◌∷◌
from std.Path use refl, ◌≡◌
use native.Int as I
use std.Bool as B
use tvm.Program as P
use tvm.Values as V
use tvm.Division as D
use tvm.Rounding as R
use TvmConsumer.Literal${index} as L

abbrev pub Trace : Type 0
Trace = P.program ${input.fuel} ${input.gasLimit} L.input ${list(initial)} ≡ ${list(terms)}

pub checked : Trace
unfolding P.payload P.length P.octets P.same P.run P.advance P.next P.view P.scan P.decode P.pair P.size P.drop
    P.apply-result P.apply-op P.binary P.scaled V.accept V.MAX V.MIN V.invalid V.add-stack V.exception
    R.divide R.positive D.div-down D.div-up I.computes
checked = refl
`
}

// A different fuel or gas bound can produce exactly the same marks. Read
// the actual left-hand side back before trusting the concrete equation.
export function checkTraceInput(source: string, input: Request, index: number) {
    const lines = source.split('\n')
    const definitions = lines.filter((line) => line.startsWith('Trace = '))
    const lhs = definitions[0]?.split(' ≡ ')[0]
    const match = /^Trace = P\.program (\d+) (\d+) L\.input (\[\]|\[ (.+) \])$/.exec(lhs)
    requireEvidence(
        definitions.length === 1 &&
            lines.includes('use TvmConsumer.Literal' + index + ' as L') &&
            match &&
            match[1] === String(input.fuel) &&
            match[2] === input.gasLimit,
        'Wrong trace input or budget for ' + input.case
    )
    const values = match[3] === '[]' ? [] : match[4].split(', ')
    requireEvidence(values.length === input.stack.length, 'Wrong initial stack depth')
    for (const [i, token] of values.entries()) {
        const item = input.stack.at(-i - 1)!
        if ('null' in item) {
            requireEvidence(token === 'V.null', 'Wrong initial null')
            continue
        }
        const signed = /^V\.integer \(I\.(of_nat|neg_succ) (0|[1-9]\d*)\)$/.exec(token)
        requireEvidence(signed, 'Invalid signed initial value')
        const x = BigInt(signed[2])
        requireEvidence(String(signed[1] === 'of_nat' ? x : -1n - x) === item.int, 'Wrong initial integer')
    }
}

// One conjunction lets both kernels traverse common dependencies once.
// Each leaf names a particular BoC, byte count, op list, listing and run.
function product(terms: string[], separator: string): string {
    if (terms.length === 1) return terms[0]
    const cut = Math.floor(terms.length / 2)
    return (
        '(' + product(terms.slice(0, cut), separator) + separator + product(terms.slice(cut), separator) + ')'
    )
}

export function batch(programs: Request[]) {
    requireEvidence(programs.length > 0 && programs.length <= 280, 'Invalid batch size')
    const generated: Record<string, string> = {}
    const imports = ['from TvmConsumer.P02 use Claim'],
        claims: string[] = [],
        terms: string[] = []
    for (const [i, input] of programs.entries()) {
        const raw = Buffer.from(JSON.stringify(input))
        const {
            generated: { Literal, Listing },
            witness
        } = instance(raw)
        generated['Literal' + i] = Literal
        generated['Listing' + i] = Listing.replace(
            'use TvmConsumer.Literal as L',
            'use TvmConsumer.Literal' + i + ' as L'
        )
        generated['Trial' + i] = ground(raw, witness.instructions, i)
        checkTraceInput(generated['Trial' + i], input, i)
        imports.push(
            `use TvmConsumer.Literal${i} as L${i}`,
            `use TvmConsumer.Listing${i} as R${i}`,
            `use TvmConsumer.Trial${i} as T${i}`
        )
        claims.push(
            `(Claim L${i}.input L${i}.code ${witness.byteLength} ${witness.instructionCount} R${i}.expected R${i}.listing × T${i}.Trace)`
        )
        terms.push(`(R${i}.checked, T${i}.checked)`)
    }
    generated.Batch =
        imports.join('\n') +
        '\n\npub checked : ' +
        product(claims, ' × ') +
        '\nchecked = ' +
        product(terms, ', ') +
        '\n'
    return generated
}

// Read the actual product printed by --show. Repeating one well-typed
// pair in place of another could otherwise pass both kernels.
export function checkBatchType(type: string, inputs: Request[]) {
    const atoms = type.replace(/[()]/g, '').split(' × ')
    if (atoms.length !== inputs.length * 2)
        throw new CheckFailure('core', 3, 'Missing or extra program in batch')
    for (const [i, input] of inputs.entries()) {
        const size = input.codeBocHex.length / 2 - 13
        const count = decode(input.codeBocHex).length
        const expected = [
            '"TvmConsumer.P02.Claim"',
            '"TvmConsumer.Literal' + i + '.input"',
            '"TvmConsumer.Literal' + i + '.code"',
            '\\nat ' + size,
            '\\nat ' + count,
            '"TvmConsumer.Listing' + i + '.expected"',
            '"TvmConsumer.Listing' + i + '.listing"'
        ].join(' ')
        if (atoms[2 * i] !== expected || atoms[2 * i + 1] !== '"TvmConsumer.Trial' + i + '.Trace"')
            throw new CheckFailure('core', 3, 'Wrong batch claim for ' + input.case)
    }
}

const batchRoot = 'TvmConsumer.Batch.checked'
export const batchRoots = [
    ...envelopeRoots.filter((name) => name !== 'TvmConsumer.Literal.checked'),
    ...decoderRoots,
    batchRoot
]
export function batchReport(programs: Request[], tools?: { checker: string; core: string }) {
    const generated = batch(programs)
    const { files, hashes } = sources([
        ...adapter,
        schema,
        'tools/tvm/mixed.ts',
        'tools/tvm/lib/mixed.ts',
        'tvm-model/schemas/mixed.schema.json',
        'tvm-model/schemas/mixed-captures.schema.json',
        'tvm-model/schemas/capture.schema.json',
        'tvm-model/schemas/observation.schema.json',
        'tools/tvm/lib/batch.ts',
        'tools/tvm/lib/generator.ts',
        'tools/tvm/lib/run.ts',
        'tools/tvm/lib/step-ir.ts',
        'tools/tvm/lib/step-model.ts',
        'tools/tvm/lib/vectors.ts',
        'tools/tvm/lib/sources.ts',
        'tools/tvm/lib/references.ts',
        'tvm-model/reference/fift/read.ts'
    ])
    const generatedSha256 = identity(generated)
    if (!tools) return { ...hashes, generatedSha256, proof: 'not-run', coreRecheck: 'not-run', roots: [] }
    const { checker, core } = tools
    const modules = ['P01', 'P02', 'DecodeBoundaries', ...Object.keys(generated)]
    const digests = stage(files, generated, (dir, audit) =>
        checkProject(dir, audit, checker, core, modules, batchRoots, (types) =>
            checkBatchType(types.get(batchRoot)!, programs)
        )
    )
    return {
        ...hashes,
        ...digests,
        generatedSha256,
        roots: batchRoots,
        proof: 'checked',
        coreRecheck: 'checked'
    }
}
