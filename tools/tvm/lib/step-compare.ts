import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { canonical, digest, Failure, model, read, requireEvidence } from './data.ts'
import { checkEvidence } from './sources.ts'
import { acquire, header, reference, type Recordings } from './step-reference.ts'
import { cellHashes, code, difference, inputs, type Input, type Run } from './step-model.ts'
import { interpret } from './step-ir.ts'
import { evaluate } from './step-antt.ts'

const path = join(model, 'fixtures/steps-v1.json')

// Keep the adapter versions with the evidence so the checked traces can be reproduced
export function executors() {
    const src = join(model, 'antt/src')
    const files = readdirSync(src)
        .filter((file) => file.endsWith('.antt'))
        .sort()
    const inputs = [
        'profile.ts',
        'step-ir.ts',
        'step-antt.ts',
        'step-model.ts',
        'step-reference.ts',
        'step-compare.ts'
    ]
    return {
        antt: Object.fromEntries(files.map((file) => [file, digest(join(src, file))])),
        project: digest(join(model, 'antt/antt-project.json')),
        adapters: Object.fromEntries(inputs.map((file) => [file, digest(join(import.meta.dirname, file))]))
    }
}

export function recordings(sources?: string) {
    checkEvidence()
    const { rows, ...build } = read<Recordings>(path)
    requireEvidence(
        canonical(build) === canonical(header()) &&
            rows.length === inputs.length &&
            rows.every((r, i) => r.id === inputs[i].id),
        'Incorrect step inventory'
    )
    if (sources !== undefined)
        requireEvidence(
            canonical(acquire(sources)) === canonical({ ...build, rows }),
            'Fresh Fift logs differ'
        )
    return { build, rows }
}

export function compareStep(
    input: Input,
    baseline: Run,
    intermediate: ReturnType<typeof interpret>,
    formal: Run
) {
    const paths = [
        ['intermediate', intermediate],
        ['antt', formal]
    ] as const
    const changes = paths
        .flatMap(([executor, run]) => {
            const diff = difference(baseline, run)
            if (!diff) return []
            const index = diff.step > 0 && !['op', 'width'].includes(diff.field) ? diff.step - 1 : diff.step
            const action = baseline.steps[index]
            return [{ executor, ...diff, transition: { index, pc: action?.pc, op: action?.op } }]
        })
        .sort((a, b) => a.transition.index - b.transition.index || a.step - b.step)
    return {
        input,
        codeHash: code(input).hash,
        reference: baseline,
        intermediate,
        antt: formal,
        comparison: changes.length ? 'mismatch' : 'matched',
        firstDifference: changes[0] ?? null,
        changes,
        replay: 'node tools/tvm/cli.ts steps --case ' + input.id + ' --antt antt/target/debug/antt --json'
    }
}

export function compareSteps(checker: string, selected?: string, sources?: string) {
    const cases = inputs.filter((x) => selected === undefined || selected === x.id)
    if (!cases.length) throw new Failure(2, 'UNKNOWN_CASE', 'Select a case in fixtures/steps-v1.json')
    const { build, rows } = recordings(sources)
    const versions = executors()
    const checkerSha256 = digest(resolve(checker))
    const forms = evaluate(resolve(checker), cases)
    requireEvidence(
        canonical(executors()) === canonical(versions) && digest(resolve(checker)) === checkerSha256,
        'Executor changed while comparing steps'
    )
    const results = cases.map((input, i) => {
        const run = reference(input, rows[inputs.indexOf(input)])
        return { ...compareStep(input, run, interpret(input), forms[i].result), normalForm: forms[i].normal }
    })
    const ok = results.every((row) => row.comparison === 'matched')
    return {
        schema: 'tvm.compare-steps.v1',
        status: ok ? 0 : 4,
        comparison: ok ? 'matched' : 'mismatch',
        proof: 'not-proved',
        build,
        captureSha256: digest(path),
        checkerSha256,
        executors: versions,
        freshReference: sources !== undefined,
        cellHashes,
        results,
        limits: [
            'Only the listed programs and initial states',
            'Register view covers c4 and the saved c4 in c0',
            'Only the arithmetic profile checks exhaustion',
            'The call fixture assumes enough gas and stack capacity',
            'No fees, action phase, other register saves or unlisted instruction costs'
        ]
    }
}
