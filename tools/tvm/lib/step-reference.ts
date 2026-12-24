import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { digest, model, requireEvidence, identity } from './data.ts'
import { referenceTools, lock } from './sources.ts'
import { inputs, code, cellId, type Input, type Frame, type Run } from './step-model.ts'

export type Recordings = {
    schema: 'tvm.steps.v1'
    fift: string
    observerSource: string
    globalVersion: number
    mode: number
    rows: Recording[]
}
export type Recording = { id: string; inputSha256: string; log: string; output: string }
const adapter = join(model, 'reference/fift/observe.py')
const mode = 0x56c
export const header = () => ({
    schema: 'tvm.steps.v1' as const,
    fift: lock.fift.referenceBuildSha256,
    observerSource: digest(adapter),
    globalVersion: 19,
    mode
})

export function acquire(sources: string, observer?: string): Recordings {
    const tools = referenceTools(resolve(sources))
    const dir = mkdtempSync(join(tmpdir(), 'tvm-steps-'))
    try {
        const binary = observer ? resolve(observer) : join(dir, 'observed-fift')
        if (!observer)
            execFileSync('python3', ['-B', adapter, resolve(sources), binary], { cwd: dir, timeout: 240000 })
        const script = join(dir, 'run.fif')
        function run(path: string) {
            const r = spawnSync(path, ['-I' + tools.lib, '-s', script], {
                cwd: dir,
                timeout: 30000,
                encoding: 'utf8'
            })
            requireEvidence(!r.error && r.status === 0, r.stderr?.slice(-500) ?? 'Fift failed')
            return {
                output: r.stdout.trim(),
                log: r.stderr
                    .split('\n')
                    .filter((line) => line && !line.startsWith('\x1b'))
                    .map((s) => s.trim())
                    .join('\n')
            }
        }
        const rows = inputs.map((input) => {
            code(input)
            const stack = input.stack
                .map((x) => {
                    requireEvidence(
                        x === 'null' || /^-?(0|[1-9][0-9]{0,77})$/.test(x),
                        'Expected integer or null'
                    )
                    return x
                })
                .join(' ')
            requireEvidence(Number.isSafeInteger(input.gas) && input.gas >= 0, 'Invalid gas limit')
            const data = input.c4 === 'original' ? '<b 1 8 u, b>' : '<b b>'
            writeFileSync(
                script,
                [
                    stack,
                    'B{' + input.codeBocHex + '} B>boc <s',
                    data,
                    input.gas,
                    19,
                    mode,
                    'runvmx .s cr\n'
                ].join(' ')
            )
            const baseline = run(tools.fift),
                capture = run(binary)
            const ordinary = capture.log
                .split('\n')
                .filter((line) => !line.startsWith('STEP ') && !line.startsWith('DECODE '))
                .join('\n')
            requireEvidence(
                ordinary === baseline.log && capture.output === baseline.output,
                'Observer changed Fift result ' + input.id
            )
            return { id: input.id, inputSha256: identity(input), ...capture }
        })
        return { ...header(), rows }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

function value(token: string) {
    if (token === '()') return 'null'
    if (token === 'NaN') return 'nan'
    if (token === 'BC{0000}') return 'builder'
    if (token === 'Cont{vmc_std}') return 'cont'
    const match = /^C\{([A-F0-9]{64})\}$/.exec(token)
    if (match) return cellId(match[1])
    requireEvidence(/^(0|-?[1-9][0-9]{0,77})$/.test(token), 'Unknown stack item ' + token)
    return token
}
export function reference(input: Input, capture: Recording): Run {
    requireEvidence(
        input.id === capture.id && capture.inputSha256 === identity(input),
        'Different reference inputs'
    )
    const root = code(input)
    const steps: Frame[] = []
    const lines = capture.log.split('\n')
    for (const [i, line] of lines.entries()) {
        if (!line.startsWith('STEP ')) continue
        const part = /^STEP ([A-F0-9]{64}) (\d+) (\d+) (\d+) ([A-F0-9]{64}) (-|[A-F0-9]{64})$/.exec(line)
        const decoded = /^DECODE (\d+) (.+)$/.exec(lines[i + 1])
        const stack = /^\[ (.*)\]$/.exec(lines[i + 2])
        requireEvidence(
            part && decoded && stack && part[1].toLowerCase() === root.hash,
            'Invalid VM log ' + input.id + ' ' + line
        )
        const pc = Number(part[2]),
            end = pc + Number(part[3])
        const width = Number(decoded[1])
        requireEvidence(
            end <= root.body.length * 8 && pc + width <= end && pc % 8 === 0,
            'Invalid code location'
        )
        const op = decoded[2].replace(/^PUSHCONT x([0-9A-F]+)$/, (_, s: string) => 'PUSHCONT ' + s.length / 2)
        steps.push({
            pc,
            end,
            gas: input.gas - Number(part[4]),
            c4: cellId(part[5]),
            saved: part[6] === '-' ? 'none' : cellId(part[6]),
            op,
            width,
            stack: stack[1].split(' ').filter(Boolean).map(value)
        })
    }
    const tokens = capture.output.trim().split(/\s+/)
    const [exit, data, actions, gas] = tokens.slice(-4)
    requireEvidence(
        steps.length > 0 && steps.length <= input.fuel && /^-?\d+$/.test(exit) && /^\d+$/.test(gas),
        'Incomplete reference'
    )
    const c4 = value(data)
    requireEvidence(c4 === 'empty' || c4 === 'original', 'Missing c4')
    const committed = actions !== 'C{null}'
    if (committed) requireEvidence(value(actions) === 'empty', 'Unexpected actions')
    return {
        steps,
        final: { gas: Number(gas), exit: Number(exit), stack: tokens.slice(0, -4).map(value), c4, committed }
    }
}
