import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { readFift } from '../../tvm-model/reference/fift/read.ts'
import { canonical, model, read, requireEvidence, root } from './lib/data.ts'
import { lock, referenceTools } from './lib/sources.ts'

const operations = { down: 'a904', nearest: 'a905', up: 'a906' } as const
const inputs = [
    [0, 2],
    [6, 3],
    [-6, 3],
    [5, 4],
    [6, 4],
    [7, 4],
    [-5, 4],
    [-6, 4],
    [-7, 4],
    [-5, 2],
    [5, -2],
    [-5, -2]
]
const requests = inputs.flatMap(([a, b]) =>
    Object.entries(operations).map(([mode, bytes]) => ({
        mode,
        a,
        b,
        code: 'b5ee9c72010101010004000004' + bytes
    }))
)
const gas = '1000000'
// rounding.v1 came from the original build. The mixed corpus has its own pin.
const { globalVersion, mode, referenceBuildSha256 } = lock.fift
const header = { schema: 'tvm.rounding.v1', fift: { globalVersion, mode, referenceBuildSha256 }, gas }
export type Capture = typeof header & { rows: Array<(typeof requests)[number] & { stdout: string }> }

function capture(sources: string): Capture {
    const tools = referenceTools(resolve(sources))
    return {
        ...header,
        rows: requests.map((input) => ({
            ...input,
            stdout: execFileSync(
                tools.fift,
                [
                    '-I' + tools.lib,
                    '-s',
                    'oracle/fif/ton_oracle_runvm.fif',
                    input.code,
                    'GAS',
                    gas,
                    String(input.a),
                    String(input.b)
                ],
                { cwd: tools.checkout, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }
            )
        }))
    }
}

function integer(x: bigint) {
    return '(' + (x < 0n ? 'neg_succ ' + (-x - 1n) : 'of_nat ' + x) + ')'
}

// Only print a validated integer into the theorem. The opcode and arguments come from the fixed requests
export function examples(c: Capture) {
    const { rows, ...actual } = c
    requireEvidence(
        canonical(actual) === canonical(header) && rows.length === requests.length,
        'Rounding capture'
    )
    const body = requests.map((input, i) => {
        const { stdout, ...request } = rows[i]
        requireEvidence(canonical(request) === canonical(input), 'Rounding input ' + i)
        const result = readFift(stdout)
        const top = result.stack[0]
        requireEvidence(
            result.exitCode === 0 && result.gasConsumed === '31' && result.stack.length === 1 && 'int' in top,
            'Rounding result ' + i
        )
        const { mode, a, b } = input
        const name = 'vector-' + i
        return (
            '    pub ' +
            name +
            ' : divide ' +
            mode +
            ' ' +
            integer(BigInt(a)) +
            ' ' +
            integer(BigInt(b)) +
            ' [] ≡ ok (integer ' +
            integer(BigInt(top.int)) +
            ' ∷ [])\n    ' +
            name +
            ' = refl'
        )
    })
    return (
        `from native.Int use neg_succ, of_nat, computes
from std.List use [], ◌∷◌
from std.Path use ◌≡◌, refl
from tvm.Values use MAX, MIN, integer, ok, invalid
from tvm.Division use div-down, div-up, div-nearest
from tvm.Rounding use divide, positive, down, up, nearest

mod _ where
    unfolding div-down div-up div-nearest computes MIN MAX divide positive invalid

` +
        body.join('\n\n') +
        '\n'
    )
}

function check(checker: string, vectors: string) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm-rounding-'))
    const src = join(dir, 'src')
    try {
        const project = read<{ mounts: Record<string, string> }>(join(model, 'antt/antt-project.json'))
        for (const [name, path] of Object.entries(project.mounts))
            project.mounts[name] = resolve(model, 'antt', path)
        writeFileSync(join(dir, 'antt-project.json'), JSON.stringify(project))
        cpSync(join(model, 'antt/src'), src, { recursive: true })
        const lib = join(src, 'Lib.antt')
        writeFileSync(lib, readFileSync(lib, 'utf8') + 'pub mod Reference\n')
        writeFileSync(join(src, 'Reference.antt'), vectors)
        const run = (target: string) =>
            spawnSync(checker, ['check', '--no-cache', '-j', '4', target], {
                cwd: dir,
                encoding: 'utf8',
                timeout: 240000,
                maxBuffer: 4 << 20
            })
        const result = run('src')
        if (result.error || result.status !== 0)
            throw result.error ?? new Error(result.stdout + result.stderr)
        console.log((result.stdout + result.stderr).trim())
        // Change just the nearest rule in a private copy and require the negative half case to fail
        const file = join(src, 'Rounding.antt')
        const before = readFileSync(file, 'utf8')
        const after = before.replace(
            'positive nearest = div-nearest',
            'positive nearest = λ a b h. neg (div-nearest (neg a) b h)'
        )
        requireEvidence(before !== after, 'Nearest rule has moved')
        writeFileSync(file, after)
        const control = run('src/Boundaries.antt')
        requireEvidence(
            control.status === 1 && /TypeMismatch: in `negative-tie`/.test(control.stdout + control.stderr),
            'Negative tie control'
        )
        console.log('The changed tie rule failed at negative-tie')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

if (import.meta.main) {
    const { values } = parseArgs({
        options: { sources: { type: 'string' }, antt: { type: 'string' }, capture: { type: 'boolean' } }
    })
    const saved = join(root, 'tvm-model/fixtures/rounding-v1.json')
    if (values.capture) {
        if (!values.sources || values.antt) throw new Error('Use --capture --sources DIR')
        const data = capture(values.sources)
        examples(data)
        console.log(JSON.stringify(data, null, 2))
    } else {
        const data = read<Capture>(saved)
        const suite = examples(data)
        if (values.sources)
            requireEvidence(canonical(capture(values.sources)) === canonical(data), 'Fift capture differs')
        if (values.antt) check(resolve(values.antt), suite)
        console.log(data.rows.length + ' recorded DIV, DIVR and DIVC results')
    }
}
