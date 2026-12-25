import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { canonical, digest, model, read, requireEvidence } from './data.ts'
import { header } from './step-reference.ts'
import { code, cellHashes } from './step-model.ts'
import { referenceTools } from './sources.ts'

const script = join(model, 'reference/fift/branch.fif')
const fixture = join(model, 'fixtures/branch-v1.json')
export const codeBocHex = 'b5ee9c7201010101000b000012d30701c02a9171e070'
const root = code({ codeBocHex })
const build = () => ({ ...header(), schema: 'tvm.branch-capture.v1', assembly: digest(script) })
export function captureBranch(sources: string) {
    const tools = referenceTools(resolve(sources))
    const dir = mkdtempSync(join(tmpdir(), 'tvm-branch-'))
    try {
        const binary = join(dir, 'observed-fift')
        execFileSync('python3', ['-B', join(model, 'reference/fift/observe.py'), resolve(sources), binary], {
            cwd: dir,
            timeout: 240000
        })
        const run = (file: string) => {
            const r = spawnSync(file, ['-I' + tools.lib, '-s', script], {
                cwd: dir,
                encoding: 'utf8',
                timeout: 30000
            })
            requireEvidence(!r.error && r.status === 0, r.stderr?.slice(-500) ?? 'Fift failed')
            return {
                output: r.stdout
                    .trim()
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean),
                lines: r.stderr
                    .split('\n')
                    .filter((l) => l && !l.startsWith('\x1b'))
                    .map((s) => s.trim())
            }
        }
        const original = run(tools.fift),
            observed = run(binary)
        const lines = observed.lines.filter((l) => !l.startsWith('STEP ') && !l.startsWith('DECODE '))
        requireEvidence(
            canonical({ output: observed.output, lines }) === canonical(original),
            'Fift observation changed the ordinary execution'
        )
        return { ...build(), ...observed }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

type Capture = ReturnType<typeof captureBranch>
export function checkBranch(capture: Capture) {
    const { output, lines, ...actual } = capture
    requireEvidence(
        canonical(actual) === canonical(build()) &&
            output.length === 3 &&
            output[0].toLowerCase() === codeBocHex,
        'Branch reference version or program'
    )
    const frames = lines.flatMap((s, i) =>
        s.startsWith('STEP ') ? [{ state: s, op: lines[i + 1], stack: lines[i + 2] }] : []
    )
    requireEvidence(frames.length === 14, 'Branch step count')
    return [42, 43].map((field, index) => {
        const tag = index === 0
        const pc = tag ? 48 : 64
        const end = pc + 8
        const data = '0003' + field.toString(16) + 'b0'
        const slice = (start: number) => 'CS{Cell{' + data + '} bits: ' + start + '..11; refs: 0..0}'
        const rest = slice(8)
        const test = tag ? '-1' : '0'
        const ops = [
            '16 LDU 8',
            '8 SWAP',
            '16 EQINT 42',
            '16 PUSHCONT x71',
            '8 IFJMP',
            '8 PUSHINT ' + Number(tag),
            '0 implicit RET'
        ]
        const stack = [
            slice(0),
            field + ' ' + rest,
            rest + ' ' + field,
            rest + ' ' + test,
            rest + ' ' + test + ' Cont{vmc_std}',
            rest,
            rest + ' ' + Number(tag)
        ]
        const offsets = [0, 16, 24, 40, 56, pc, end]
        const gas = [10000, 9974, 9956, 9930, 9912, 9894, 9876]
        const steps = frames.slice(index * 7, index * 7 + 7).map((row, i) => {
            const at = offsets[i],
                remaining = (i < 5 ? 72 : end) - at
            const expected = [
                'STEP',
                root.hash.toUpperCase(),
                at,
                remaining,
                gas[i],
                cellHashes.empty.toUpperCase(),
                '-'
            ].join(' ')
            requireEvidence(
                row.state === expected &&
                    row.op === 'DECODE ' + ops[i] &&
                    row.stack === '[ 77 ' + stack[i] + ' ]',
                'Branch at bit ' + at + ' for ' + field
            )
            return {
                codeCellHash: root.hash,
                bitOffset: at,
                instructionLength: Number(ops[i].split(' ')[0]),
                opcode: ops[i].split(' ').slice(1).join(' '),
                stack: row.stack,
                gasRemaining: String(gas[i])
            }
        })
        const cell = 'C{' + cellHashes.empty.toUpperCase() + '}'
        requireEvidence(
            output[index + 1] === '77 ' + stack[6] + ' 0 ' + cell + ' ' + cell + ' 129',
            'Branch output for ' + field
        )
        return {
            field,
            steps,
            remainingBits: 3,
            suffix: 5,
            exit: 0,
            gasUsed: 129,
            returnedAt: end,
            result: Number(tag)
        }
    })
}

export function branchReference(sources?: string) {
    const capture = read<Capture>(fixture)
    if (sources !== undefined)
        requireEvidence(canonical(captureBranch(sources)) === canonical(capture), 'Fresh branch log differs')
    return { sha256: digest(fixture), fresh: sources !== undefined, rows: checkBranch(capture) }
}
