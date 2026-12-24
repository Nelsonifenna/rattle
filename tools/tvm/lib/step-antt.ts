import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { appendFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { model, read, requireEvidence } from './data.ts'
import { code, type Input, type Frame, type Run, type Save } from './step-model.ts'

const operations: Record<string, string> = {
    'push-nan': 'PUSHNAN',
    sum: 'ADD',
    quiet: 'QADD',
    difference: 'SUB',
    opposite: 'NEGATE',
    product: 'MUL',
    'floor-product': 'MULDIV',
    'ceil-product': 'MULDIVC',
    duplicate: 'DUP',
    exchange: 'SWAP',
    'implicit-return': 'implicit RET',
    'push-data': 'PUSH c4',
    execute: 'EXECUTE',
    'push-control': 'PUSH c0',
    'save-data': 'SETCONTCTR c4',
    select: 'CONDSEL',
    'pop-control': 'POP c0',
    'new-builder': 'NEWC',
    'finish-cell': 'ENDC',
    'pop-data': 'POP c4'
}
const twoBytes = new Set([
    'signed',
    'push-nan',
    'quiet',
    'floor-product',
    'ceil-product',
    'push-data',
    'push-control',
    'save-data',
    'select',
    'pop-control',
    'pop-data'
])
function operation(s: string) {
    const [name, n] = s.split(' ')
    const x = Number(n)
    if (name === 'push-code') return { op: 'PUSHCONT ' + n, width: 16 + 8 * x }
    if (name === 'signed' || name === 'tiny') {
        const v = name === 'tiny' ? ((x + 5) % 16) - 5 : x < 128 ? x : x - 256
        return { op: 'PUSHINT ' + v, width: name === 'tiny' ? 8 : 16 }
    }
    const op = operations[name]
    requireEvidence(op && n === undefined, 'Unknown operation ' + name)
    return { op, width: name === 'implicit-return' ? 0 : twoBytes.has(name) ? 16 : 8 }
}

function num(input: string) {
    requireEvidence(
        /^(0|[1-9][0-9]*)$/.test(input) && Number.isSafeInteger(Number(input)),
        'Expected a natural number'
    )
    return Number(input)
}
const tags = ['0', '-1', 'original', 'empty', 'builder', 'cont']
function register(token: string): Save {
    requireEvidence(['0', '2', '3'].includes(token), 'Unknown register tag')
    return token === '0' ? 'none' : token === '2' ? 'original' : 'empty'
}
// The kernel prints the top item first
function stack(tokens: string[], control: boolean) {
    const items: string[] = []
    while (tokens.length) {
        const item = tokens.shift()!
        if (item === '[]') return items.reverse()
        if (control) {
            const tag = tags[num(item)]
            requireEvidence(tag, 'Unknown continuation stack value')
            items.push(tag)
        } else if (item === 'absent') items.push('null')
        else if (item === 'invalid-number') items.push('nan')
        else {
            requireEvidence(item === 'number', 'Invalid arithmetic stack value')
            const pos = tokens.shift()!,
                neg = tokens.shift()!
            requireEvidence(
                /^\d+$/.test(pos) && /^\d+$/.test(neg) && (pos === '0' || neg === '0'),
                'Invalid signed value'
            )
            items.push(String(BigInt(pos) - BigInt(neg)))
        }
        requireEvidence(tokens.shift() === '∷', 'Invalid stack separator')
    }
    throw new Error('Unterminated stack')
}

export function parseTrace(input: Input, form: string): Run {
    const tokens = form
        .replace(/\b[PC]\./g, '')
        .replace(/[()]/g, ' ')
        .trim()
        .split(/\s+/)
    const control = input.profile === 'cp0-call-fixture-v1'
    const read = () => num(tokens.shift()!)
    const steps: Frame[] = []
    const body = code(input).body
    for (let i = 0; i < input.fuel; i++) {
        const prefix = tokens[0]
        if (prefix === 'halt' || prefix === 'exhausted') break
        requireEvidence(
            tokens.shift() === (control ? 'at-step' : 'step'),
            'Incomplete AnTT trace ' + input.id + ' ' + form.slice(0, 200)
        )
        const pc = read(),
            end = control ? read() : body.length * 8,
            gas = read()
        const c4 = control ? register(tokens.shift()!) : 'empty',
            saved = control ? register(tokens.shift()!) : 'none'
        requireEvidence(c4 !== 'none', 'Missing c4')
        if (control) requireEvidence(read() === (body[pc / 8] ?? 256), 'Different program byte')
        let op = tokens.shift()!
        if (['tiny', 'signed', 'push-code'].includes(op)) op += ' ' + read()
        steps.push({ pc, end, gas, c4, saved, ...operation(op), stack: stack(tokens, control) })
        requireEvidence(tokens.shift() === '∷', 'Invalid trace separator')
    }
    const end = tokens.shift()
    requireEvidence(end === 'halt' || end === 'exhausted', 'Missing final observation ' + input.id)
    const gas = read(),
        exit = end === 'exhausted' ? -14 : control ? 0 : read()
    const committed = end === 'exhausted' ? 'false' : tokens.shift()
    requireEvidence(committed === 'true' || committed === 'false', 'Missing commit status')
    const c4 = control ? register(tokens.shift()!) : 'empty'
    requireEvidence(c4 !== 'none', 'Missing final c4')
    const result = end === 'exhausted' ? [String(gas)] : stack(tokens, control)
    requireEvidence(tokens.join(' ') === '∷ []', 'Trailing AnTT evidence')
    return { steps, final: { gas, exit, c4, committed: committed === 'true', stack: result } }
}

const literal = (xs: (string | number)[]) => '(' + [...xs, '[]'].join(' ∷ ') + ')'
function term(input: Input) {
    const bytes = Buffer.from(input.codeBocHex, 'hex')
    code(input)
    requireEvidence(
        Number.isSafeInteger(input.fuel) &&
            input.fuel > 0 &&
            Number.isSafeInteger(input.gas) &&
            input.gas >= 0,
        'Invalid limits'
    )
    if (input.profile === 'cp0-call-fixture-v1') {
        requireEvidence(
            input.stack.length === 1 &&
                ['-1', '0'].includes(input.stack[0]) &&
                input.c4 === 'original' &&
                input.gas === 10000,
            'Unsupported control input'
        )
        const body = bytes.subarray(13)
        return (
            'List C.Mark\n' +
            'NAME = C.trace ' +
            input.fuel +
            ' ' +
            literal([...body]) +
            ' (C.running 0 ' +
            body.length +
            ' 0 (C.flag ' +
            (input.stack[0] === '-1' ? 'true' : 'false') +
            ' ∷ []) C.quit C.original)'
        )
    }
    const stack = input.stack
        .map((x) => {
            if (x === 'null') return 'null'
            const n = BigInt(x)
            return 'integer (' + (n < 0n ? 'neg_succ ' + (-n - 1n) : 'of_nat ' + n) + ')'
        })
        .reverse()
    return (
        'List P.Mark\nNAME = P.program ' +
        input.fuel +
        ' ' +
        input.gas +
        ' ' +
        literal([...bytes]) +
        ' ' +
        literal(stack)
    )
}

export function evaluate(checker: string, inputs: Input[], source = join(model, 'antt')) {
    const dir = mkdtempSync(join(tmpdir(), 'tvm-steps-')),
        src = join(dir, 'src')
    try {
        const project = read<{ mounts: Record<string, string> }>(join(source, 'antt-project.json'))
        for (const [key, path] of Object.entries(project.mounts)) project.mounts[key] = resolve(source, path)
        writeFileSync(join(dir, 'antt-project.json'), JSON.stringify(project))
        cpSync(join(source, 'src'), src, { recursive: true })
        appendFileSync(join(src, 'Lib.antt'), '\npub mod Cases\n')
        const module = join(src, 'Cases.antt')
        const bodies = inputs.map(
            (input, i) => 'pub trial-' + i + ' : ' + term(input).replace('NAME', 'trial-' + i)
        )
        const generated =
            `use tvm.Program as P
use tvm.Continuation as C
from native.Int use of_nat, neg_succ
from std.List use List, [], ◌∷◌
from std.Bool use true, false
from tvm.Values use integer, null

` +
            bodies.join('\n\n') +
            '\n'
        writeFileSync(module, generated)
        const call = (args: string[]) =>
            execFileSync(resolve(checker), args, {
                cwd: dir,
                timeout: 240000,
                maxBuffer: 4 << 20,
                env: { ...process.env, ANTT_CACHE_DIR: join(dir, 'cache') },
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe']
            }).trim()
        call(['check', '--no-cache', '--no-advice', module])
        return inputs.map((input, i) => {
            const normal = call(['nf', module, 'trial-' + i])
            return { id: input.id, normal, result: parseTrace(input, normal) }
        })
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}
