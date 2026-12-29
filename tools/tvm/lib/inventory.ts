import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { canonical, digest, hash, model, read, requireEvidence } from './data.ts'
import { sites } from './counter.ts'
import { mixedFile, replayMixed } from './mixed.ts'
import { instructionRoots, runRoots } from './obligations.ts'
import { decoderRoots, instance, operation } from './p02.ts'
import { profile } from './profile.ts'
import { checkEvidence, checkSources, lock } from './sources.ts'
import { checkVectors, captureFile, type Corpus } from './vectors.ts'

type Layout = { prefix: number; checkLen: number; skipLen: number; args: unknown[]; version?: number }
type Instruction = {
    name: string
    category: string
    layout: Layout
    signature?: { stack_string: string }
    description: { gas?: { value: number }[]; exit_codes?: { errno: string }[] }
    effects?: unknown
    control_flow?: unknown
    implementation?: { file_path: string; function_name: string; commit_hash: string }
}
type Catalogue = { version: string; instructions: Instruction[] }
type Origin = {
    file: string
    sha256: string
    symbol: string
    variant: string
    target: string | null
    proofRoots: string[]
    stepRoot?: string
    ton: { path: string; symbol: string }
}
type Decoder = {
    obligation: 'P02'
    target: string
    constructor: string
    encodings: string[]
    roots: string[]
    examples: string
}
type Step = {
    target: string
    rule: string
    relation: string
    constructor: string
    roots: string[]
}
type Coverage = {
    decoder?: Decoder
    step?: Step
    id: string
    family: string
    cp: 0
    prefix: number
    checkLen: number
    skipLen: number
    since: number | null
    operands: unknown[]
    stack: string | null
    effects: unknown
    flow: unknown
    gas: unknown
    index: number
    suite: string
    handler: string | null
    variant: string | null
    catalogueHandler: { path: string; symbol: string } | null
    antt: string | null
    positive: string[]
    controls: string[]
    references: string[]
    proofRoots: string[]
    assumptions: string[]
    limitation: string
}
export const coverageFile = join(model, 'coverage.json')
export const origins = read<Record<string, Origin>>(join(model, 'origins.json'))

function catalogue(path: string) {
    const data: Catalogue = JSON.parse(readFileSync(path, 'utf8'))
    requireEvidence(
        data.version === lock.catalogueVersion && data.instructions.length === 919,
        'Catalogue version or row count'
    )
    requireEvidence(new Set(data.instructions.map((i) => i.name)).size === 919, 'Duplicate instruction ID')
    return data.instructions
}
function testPaths(dir: string) {
    const suites = new Map<string, string>()
    for (const rel of readdirSync(join(dir, 'Tests/Instr'), { recursive: true, encoding: 'utf8' })) {
        if (!rel.endsWith('.lean')) continue
        const path = 'Tests/Instr/' + rel
        const text = readFileSync(join(dir, path), 'utf8')
        // Some suites bind a named InstrId, others give the ID directly in the suite
        const ids = new Set(
            Array.from(
                text.matchAll(/(?:\:\s*InstrId|\bid)\s*:=\s*\{\s*name\s*:=\s*"([^"]+)"\s*\}/g),
                (m) => m[1]
            )
        )
        const id = [...ids][0]
        requireEvidence(ids.size === 1 && !suites.has(id), 'Ambiguous test ID in ' + path)
        suites.set(id, path)
    }
    requireEvidence(suites.size === 919, 'Test suite count')
    return suites
}
export function leanRows(text: string) {
    const rows = new Map<
        string,
        { line: number; family: string; prefix: number; checkLen: number; skipLen: number }
    >()
    for (const [i, line] of text.split('\n').entries()) {
        const match = line.match(
            /^  \{ id := \{ name := "([^"]+)" \}, family := "([^"]+)", prefixBits := (\d+), checkLenBits := (\d+), skipLenBits := (\d+) \},$/
        )
        if (!match) continue
        const [, name, family, prefix, checkLen, skipLen] = match
        requireEvidence(!rows.has(name), 'Duplicate Lean ID ' + name)
        rows.set(name, {
            line: i + 1,
            family,
            prefix: Number(prefix),
            checkLen: Number(checkLen),
            skipLen: Number(skipLen)
        })
    }
    requireEvidence(rows.size === 919, 'Lean index count')
    return rows
}

// A decoded suffix may never execute. Keep all encodings for P02 and
// count only reached instructions in the mixed run and control columns.
export function instructionEvidence() {
    const covered = checkVectors(read<Corpus>(captureFile))
    const { inputs, results } = replayMixed(
        readFileSync(mixedFile),
        lock.evidence['fixtures/cp0-arith-v1/mixed-captures.json'],
        lock.fift.mixedBuildSha256
    )
    const encodings = new Map<string, Set<string>>()
    const constructors = new Map<string, string>()
    for (const [i, input] of inputs.entries()) {
        const { instructions } = instance(Buffer.from(JSON.stringify(input))).witness
        for (const row of instructions) {
            const set = encodings.get(row.id) ?? new Set<string>()
            set.add(row.bits)
            encodings.set(row.id, set)
            constructors.set(row.id, operation(row).split(' ')[0])
        }
        const { trace, outcome } = results[i]
        const reached = new Set(trace.events.flatMap((e) => (e.instruction ? [e.instruction.id] : [])))
        for (const id of reached) {
            const record = covered.get(id)
            requireEvidence(record, 'Unexpected mixed instruction ' + id)
            const cases = outcome.exitCode === 0 ? record.positive : record.controls
            cases.push(input.case)
        }
    }
    const result = new Map<string, { positive: string[]; controls: string[]; decoder: Decoder; step: Step }>()
    for (const [id, cases] of covered) {
        const bits = encodings.get(id)
        requireEvidence(
            bits?.size === (id === 'PUSHINT_4' ? 16 : id === 'PUSHINT_8' ? 256 : 1),
            'Missing encoding for ' + id
        )
        const constructor = 'tvm.Program.' + constructors.get(id)
        result.set(id, {
            ...cases,
            decoder: {
                obligation: 'P02',
                target: 'tvm.Program.decode',
                constructor,
                encodings: [...bits].sort(),
                roots: decoderRoots,
                examples: 'TvmConsumer.Batch.checked'
            },
            step: {
                target: 'tvm.Program.advance',
                rule: 'TvmConsumer.P04.Rule',
                relation: 'TvmConsumer.P05.Transition',
                constructor,
                roots: instructionRoots
            }
        })
    }
    return result
}

// The ledger lists the required roots. Only an independently checked
// receipt can qualify these rows for a particular revision.
const requiredRoots = [
    ...runRoots.filter((name) => !name.startsWith('TvmConsumer.Published.')),
    'TvmConsumer.Batch.checked'
]
const assumptions = ['cp0-arith-v1', 'oracle60-v1', 'native.nat']

export function buildCoverage(dir: string): Coverage[] {
    checkSources(dir)
    const lean = join(dir, 'tvm-lean')
    const index = leanRows(readFileSync(join(lean, 'TvmLean/Spec/Index.lean'), 'utf8'))
    const tests = testPaths(lean)
    const path = join(lean, 'third_party/tvm-specification/tvm-specification.json')
    const bytes = readFileSync(path)
    const blob = createHash('sha1')
        .update('blob ' + bytes.length + '\0')
        .update(bytes)
        .digest('hex')
    const upstream = read<{ commit: string }>(join(lean, 'third_party/tvm-specification/UPSTREAM.json'))
    requireEvidence(
        blob === lock.vendored.gitBlob && upstream.commit === lock.vendored.revision,
        'Donor snapshot identity'
    )
    const original = catalogue(path)
    const reviewed = new Map(
        catalogue(join(dir, 'catalogue/gen/tvm-specification.json')).map((row) => [row.name, row])
    )
    const changes: string[] = []
    const evidence = instructionEvidence()
    const result = original.map((base): Coverage => {
        const id = base.name
        const row = reviewed.get(id),
            source = index.get(id),
            suite = tests.get(id)
        requireEvidence(row && source && suite, 'Unmatched source ' + id)
        const { prefix, checkLen, skipLen, args, version } = row.layout
        requireEvidence(
            row.category === base.category &&
                base.category === source.family &&
                canonical(row.layout) === canonical(base.layout) &&
                prefix === source.prefix &&
                checkLen === source.checkLen &&
                skipLen === source.skipLen,
            'Layout disagreement for ' + id
        )
        if (canonical(row) !== canonical(base)) changes.push(id)
        if (id === 'BALANCE')
            requireEvidence(
                base.signature?.stack_string === '∅ -> balance:Int' &&
                    row.signature?.stack_string === '∅ -> balance:Tuple',
                id
            )
        if (id === 'STSTDADDR' || id === 'STOPTSTDADDR')
            requireEvidence(
                base.description.exit_codes?.[0].errno === '9' &&
                    row.description.exit_codes?.[0].errno === '8',
                id
            )
        const origin = origins[id]
        const cpp = row.implementation
        if (cpp)
            requireEvidence(
                cpp.commit_hash === lock.catalogueImplementationRevision,
                'Catalogue implementation revision'
            )
        const catalogueHandler = cpp ? { path: cpp.file_path, symbol: cpp.function_name } : null
        if (origin) {
            const file = join(lean, origin.file)
            requireEvidence(
                digest(file) === origin.sha256 &&
                    readFileSync(file, 'utf8').includes('def ' + origin.symbol + ' '),
                'Lean handler ' + id
            )
            requireEvidence(
                cpp &&
                    canonical(catalogueHandler) === canonical(origin.ton) &&
                    readFileSync(join(dir, 'ton', cpp.file_path), 'utf8').includes(cpp.function_name + '('),
                'TON handler ' + id
            )
        }
        const vectors = evidence.get(id)
        return {
            id,
            family: row.category,
            cp: 0,
            prefix,
            checkLen,
            skipLen,
            since: version ?? null,
            operands: args,
            stack: row.signature?.stack_string ?? null,
            effects: row.effects ?? null,
            flow: row.control_flow ?? null,
            gas: row.description.gas?.map((g) => g.value) ?? null,
            index: source.line,
            suite,
            catalogueHandler,
            handler: origin?.symbol ?? null,
            variant: origin?.variant ?? null,
            antt: origin?.target ?? null,
            ...(vectors ? { decoder: vectors.decoder, step: vectors.step } : {}),
            positive: vectors?.positive ?? [],
            controls: vectors?.controls ?? [],
            references: vectors ? ['lean', 'fift'] : [],
            proofRoots: origin?.proofRoots ?? [],
            assumptions: vectors ? assumptions : [],
            limitation: vectors
                ? 'cp0-arith-v1-only'
                : sites.some((s) => s.id === id)
                  ? 'disassembly-only'
                  : 'outside-profile'
        }
    })
    requireEvidence(
        changes.sort().join(',') === 'BALANCE,STOPTSTDADDR,STSTDADDR',
        'Unreviewed catalogue differences'
    )
    return result
}

export function fingerprint(rows: Coverage[]) {
    return hash(rows.map((r) => [r.id, r.family, r.prefix, r.checkLen, r.skipLen].join('\t') + '\n').join(''))
}

export function summary(rows: Coverage[]) {
    const members = rows.filter((row) => Object.hasOwn(profile.instructions, row.id))
    const counts = (set: Coverage[]) => ({
        ids: set.length,
        decoded: set.filter((row) => row.decoder).length,
        stepRules: set.filter((row) => row.step).length,
        encodings: set.reduce((n, row) => n + (row.decoder?.encodings.length ?? 0), 0),
        modelled: set.filter((row) => row.antt !== null).length,
        compared: set.filter((row) => row.references.includes('lean') && row.references.includes('fift'))
            .length,
        checked: set.filter((row) => row.proofRoots.length > 0).length,
        positive: set.filter((row) => row.positive.length > 0).length,
        controls: set.filter((row) => row.controls.length > 0).length,
        untested: set.filter((row) => row.positive.length + row.controls.length === 0).length
    })
    return {
        all: counts(rows),
        profile: counts(members),
        withoutPositive: members.filter((r) => !r.positive.length).map((r) => r.id)
    }
}
export function checkRow(r: Coverage, covered: ReturnType<typeof instructionEvidence>) {
    const evidence = covered.get(r.id)
    const variant = profile.instructions[r.id]
    requireEvidence(
        r.cp === 0 &&
            Boolean(evidence) === Boolean(variant) &&
            (!variant || variant === origins[r.id]?.variant) &&
            r.handler === (origins[r.id]?.symbol ?? null) &&
            r.variant === (origins[r.id]?.variant ?? null) &&
            r.limitation ===
                (evidence
                    ? 'cp0-arith-v1-only'
                    : sites.some((s) => s.id === r.id)
                      ? 'disassembly-only'
                      : 'outside-profile') &&
            canonical(r.positive) === canonical(evidence?.positive ?? []) &&
            canonical(r.controls) === canonical(evidence?.controls ?? []) &&
            canonical(r.references) === canonical(evidence ? ['lean', 'fift'] : []) &&
            canonical(r.decoder) === canonical(evidence?.decoder) &&
            canonical(r.step) === canonical(evidence?.step) &&
            origins[r.id]?.stepRoot === (evidence ? 'TvmConsumer.P05.checked' : undefined) &&
            canonical(origins[r.id]?.proofRoots ?? []) === canonical(r.proofRoots) &&
            canonical(r.assumptions) === canonical(evidence ? assumptions : []) &&
            r.antt === (evidence ? 'tvm.Program.apply-op' : null) &&
            r.antt === (origins[r.id]?.target ?? null) &&
            canonical(r.proofRoots) === canonical(evidence ? requiredRoots : []),
        'Unsupported evidence for ' + r.id
    )
}

export function checkInventory(sources?: string) {
    checkEvidence()
    const rows = read<Coverage[]>(coverageFile)
    const counts: Record<string, number> = {}
    requireEvidence(
        rows.length === 919 && new Set(rows.map((r) => r.id)).size === 919,
        'CP0 instruction count'
    )
    requireEvidence(fingerprint(rows) === lock.inventorySha256, 'CP0 fingerprint')
    const covered = instructionEvidence()
    requireEvidence(
        canonical(Object.keys(origins).sort()) ===
            canonical([...Object.keys(profile.instructions), ...sites.map((s) => s.id)].sort()),
        'Origin IDs'
    )
    for (const r of rows) {
        counts[r.family] = (counts[r.family] ?? 0) + 1
        checkRow(r, covered)
    }
    requireEvidence(canonical(counts) === canonical(lock.families), 'CP0 family counts')
    if (sources)
        requireEvidence(canonical(buildCoverage(sources)) === canonical(rows), 'Regenerated ledger differs')
    return {
        schema: 'tvm.inventory.v1',
        fingerprint: lock.inventorySha256,
        families: counts,
        ...summary(rows),
        sources: sources ? 'rebuilt' : 'offline',
        proof: 'not-run',
        acceptance: 'pending'
    }
}
