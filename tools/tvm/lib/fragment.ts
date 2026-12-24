import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { branchReference, codeBocHex } from './branch-reference.ts'
import { canonical, digest, model, read, requireEvidence } from './data.ts'
import { code } from './step-model.ts'
import { checkEvidence } from './sources.ts'

type Rule = { id: string; bytes: string; operand?: number }
const instructions: Rule[] = [
    { id: 'LDU', bytes: 'd307', operand: 8 },
    { id: 'SWAP', bytes: '01' },
    { id: 'EQINT', bytes: 'c02a', operand: 42 },
    { id: 'PUSHCONT_SHORT', bytes: '91', operand: 1 },
    { id: 'PUSHINT_4', bytes: '71', operand: 1 },
    { id: 'IFJMP', bytes: 'e0' },
    { id: 'PUSHINT_4', bytes: '70', operand: 0 }
]

export function locate(hex: string) {
    const { body, hash } = code({ codeBocHex: hex })
    type Entry = { id: string; cp: number; prefix: number; checkLen: number; skipLen: number }
    const index = read<Entry[]>(join(model, 'coverage.json'))
    let at = 0
    const prefix = []
    for (const rule of instructions) {
        const row = index.find((x) => x.id === rule.id)
        const width = rule.bytes.length * 4
        requireEvidence(
            row &&
                row.cp === 0 &&
                row.skipLen === width &&
                row.prefix === parseInt(rule.bytes, 16) >> (width - row.checkLen),
            'Instruction catalogue ' + rule.id
        )
        if (body.subarray(at, at + width / 8).toString('hex') !== rule.bytes) break
        prefix.push({
            codeCellHash: hash,
            bitOffset: at * 8,
            instructionLength: width,
            instructionId: rule.id,
            operand: rule.operand
        })
        at += width / 8
    }
    const complete = prefix.length === instructions.length && at === body.length
    return {
        codeCellHash: hash,
        prefix,
        stop: complete
            ? null
            : { bitOffset: at * 8, nextByte: body[at] ?? null, reason: 'outside the fixed fragment' }
    }
}

// A matching integer alone cannot identify its role in a message
export type Origin = { source: 'input-slice'; bitOffset: number; bitWidth: number; slot: number }
export function identify(value: number, origin: Origin | undefined, declared?: Origin) {
    const linked =
        origin !== undefined &&
        canonical(origin) === canonical({ source: 'input-slice', bitOffset: 0, bitWidth: 8, slot: 0 })
    return {
        value,
        origin: linked ? origin : null,
        role:
            linked && declared && canonical(declared) === canonical(origin)
                ? 'declared-operation-tag'
                : 'comparison-constant'
    }
}

function project(
    checker: string,
    run: (dir: string, check: (path: string) => { status: number | null; output: string }) => void
) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm-fragment-'))
    try {
        const project = read<{ mounts: Record<string, string> }>(join(model, 'antt/antt-project.json'))
        for (const [key, path] of Object.entries(project.mounts))
            project.mounts[key] = resolve(model, 'antt', path)
        writeFileSync(join(dir, 'antt-project.json'), JSON.stringify(project))
        cpSync(join(model, 'antt/src'), join(dir, 'src'), { recursive: true })
        run(dir, (path) => {
            const p = spawnSync(resolve(checker), ['check', '--no-cache', path], {
                cwd: dir,
                timeout: 240000,
                maxBuffer: 4 << 20,
                encoding: 'utf8',
                env: { ...process.env, ANTT_CACHE_DIR: join(dir, 'cache') }
            })
            if (p.error) throw p.error
            return { status: p.status, output: p.stdout + p.stderr }
        })
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

function bind(hex: string, stop: number | null) {
    const literal = [...Buffer.from(hex, 'hex'), '[]'].join(' ∷ ')
    const expected = stop === null ? 'accepted (branch 8 top 42 one zero)' : 'gap ' + stop
    return (
        `from Prim.Native.Nat use ℕ, ◌≤◌
from std.List use List, [], ◌∷◌
from std.Bool use true, false
from native.Bool use eqb
from std.Path use ◌≡◌, refl
from tvm.Continuation use byte
from tvm.Program use valid, payload, length, octets, same
from tvm.Cells use view, ordinary, admissible, Slice, load, got
from tvm.Branch use translate, branch, top, one, zero, accepted, gap, execute, evaluate, every-input, slice, Stack,
    source-field, step, active, number, terminal, returned, hit, miss

abbrev pub input : List ℕ
input = ${literal}

mod _ where
    unfolding byte length octets same payload

    pub valid-input : valid input ≡ true
    valid-input = refl

    pub checked-prefix : translate (payload input) ≡ ${expected}
    checked-prefix = refl
` +
        (stop === null
            ? `
    pub checked-link : (s rest : Slice) (xs : Stack) (v : ℕ) → load 8 s ≡ got v rest →
        step (step (active 0 72 0 (slice s ∷ xs))) ≡ active 24 72 44 (number v ∷ slice rest ∷ xs)
    checked-link = source-field

    pub checked-hit : (s rest : Slice) (xs : Stack) (v : ℕ) → load 8 s ≡ got v rest → eqb v 42 ≡ true →
        execute (slice s ∷ xs) ≡ terminal (returned 56 129 (number 1 ∷ slice rest ∷ xs))
    checked-hit = hit

    pub checked-miss : (s rest : Slice) (xs : Stack) (v : ℕ) → load 8 s ≡ got v rest → eqb v 42 ≡ false →
        execute (slice s ∷ xs) ≡ terminal (returned 72 129 (number 0 ∷ slice rest ∷ xs))
    checked-miss = miss

    pub checked-transition : (p i n bits : ℕ) (refs : List ℕ) (xs : Stack) →
        admissible n bits refs → 8 ≤ n →
        execute (slice (view p i (ordinary n bits refs)) ∷ xs) ≡
            evaluate (translate (payload input)) (view p i (ordinary n bits refs)) xs
    checked-transition = every-input
`
            : '')
    )
}

export function controls(checker: string) {
    const rejected: string[] = []
    project(checker, (dir, check) => {
        const file = join(dir, 'src/Branch.antt')
        const before = readFileSync(file, 'utf8')
        for (const [name, from, to] of [
            ['operand', 'top (byte 4 code)', 'next (byte 4 code)'],
            ['target', '(byte 4 code) one zero', '(byte 4 code) zero zero']
        ]) {
            requireEvidence(before.includes(from), 'Missing ' + name + ' rule')
            writeFileSync(file, before.replace(from, to))
            const r = check('src/Branch.antt')
            requireEvidence(
                r.status === 1 && r.output.includes('TypeMismatch: in `lift`'),
                'Expected rejection of ' + name + ' at lift, got ' + r.output.slice(0, 320)
            )
            rejected.push(name)
        }
    })
    return rejected
}

export function fragment(checker: string, hex = codeBocHex, sources?: string) {
    checkEvidence()
    const { codeCellHash, prefix, stop } = locate(hex)
    const evidence = bind(hex, stop?.bitOffset ?? null)
    project(checker, (dir, check) => {
        appendFileSync(join(dir, 'src/Lib.antt'), 'pub mod FragmentEvidence\n')
        writeFileSync(join(dir, 'src/FragmentEvidence.antt'), evidence)
        const r = check('src')
        requireEvidence(
            r.status === 0 &&
                !/[1-9]\d* (rejected|with holes)/.test(r.output) &&
                r.output.includes('src/FragmentEvidence.antt:'),
            r.output.slice(-1500)
        )
    })
    const common = {
        schema: 'tvm.fragment.v1',
        profile: 'cp0-branch-v1',
        codeBocHex: hex,
        codeCellHash,
        checker: digest(resolve(checker)),
        encoding: 'checked',
        prefix,
        stop,
        assumptions: [
            'AnTT native naturals',
            'External cell graph, bit order and top-up',
            'CP0 handler meanings and gas schedule at version 19',
            'At least 129 gas and sufficient stack capacity',
            'No declaration of the message field role'
        ]
    }
    if (stop)
        return {
            ...common,
            status: 5,
            sourceField: 'unchecked',
            stepProof: 'unchecked',
            reference: 'not-run'
        }
    const origin: Origin = { source: 'input-slice', bitOffset: 0, bitWidth: 8, slot: 0 }
    return {
        ...common,
        status: 0,
        sourceField: { theorem: 'Branch.source-field', readAt: 0, compareAt: 24, ...identify(42, origin) },
        stepProof: {
            theorem: 'FragmentEvidence.checked-transition',
            source: 'Branch.execute',
            target: 'Branch.evaluate',
            paths: ['Branch.hit', 'Branch.miss']
        },
        reference: branchReference(sources)
    }
}
