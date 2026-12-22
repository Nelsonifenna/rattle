import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync as read, writeFileSync as write, mkdtempSync, rmSync, chmodSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { inspect } from './inspect.mjs'
import { execute } from './host.mjs'

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const home = import.meta.dirname
const stage = resolve(process.env.RATTLE_WASM_STAGE || join(home, 'stage'))
const path = (name) => join(stage, name)
const libs = ['core', 'os', 'access', 'global', 'alloc', 'heap', 'std']
const flags = ['--library-crates', 'core,os,access,heap,global,alloc,std']
const limits = { stackBytes: 8388608, memoryBytes: 268435456, outputBytes: 1048576, timeoutMs: 10000 }
const host = read(join(home, 'host.mjs'))
const expected = [
    'compiler',
    'generator',
    'host.mjs',
    'REVISION',
    ...libs.flatMap((n) => ['rtm', 'interface', 'codegen-interface', 'object'].map((ext) => n + '.' + ext))
]
export function identity() {
    assert.match(process.version, /^v24\./)
    const inventory = read(path('SHA256SUMS'), 'utf8')
    assert.equal(
        inventory,
        expected.map((n) => sha(read(path(n))) + '  ' + n + '\n').join(''),
        'Changed stage files'
    )
    assert.deepEqual(read(path('host.mjs')), host, 'Changed host')
    const revision = read(path('REVISION'), 'utf8').trim()
    assert.match(revision, /^[0-9a-f]{40}$/)
    return {
        revision,
        compiler: sha(read(path('compiler'))),
        generatorBinary: sha(read(path('generator'))),
        generatorBase: 'eddf482896cb6552ec5566c951a60f856d181f8c',
        stage: sha(inventory),
        node: process.version,
        driver: sha(read(import.meta.filename)),
        inspector: sha(read(join(home, 'inspect.mjs'))),
        proof: 'unchecked',
        flags,
        limits,
        host: sha(host)
    }
}
function invoke(cwd, tool, args) {
    const r = spawnSync(tool, args, { cwd, env: {}, timeout: 60000, maxBuffer: 16 << 20 })
    if (r.error) throw r.error
    if (r.status !== 0) throw Error([tool, r.signal || r.status, r.stderr.toString().slice(0, 500)].join(' '))
    return r
}
export function compile(source, name, dir, file = 'main.rt') {
    const options = [...flags, '--crate-name', name]
    const deps = libs.flatMap((n) => [
        '--interface',
        path(n + '.interface'),
        '--codegen-interface',
        path(n + '.codegen-interface')
    ])
    write(join(dir, file), source)
    const step = (kind, out, extra = []) =>
        invoke(dir, path('compiler'), [kind, ...options, ...deps, ...extra, '--output', out, file])
    step('mir', name + '.rtm')
    const mir = [...libs.map((n) => path(n + '.rtm')), name + '.rtm']
    const result = invoke(dir, path('generator'), [
        '--crate-name',
        name,
        '--stack-size',
        String(limits.stackBytes),
        '--output',
        'program.wasm',
        ...mir
    ])
    const match = /^statements compiled to traps: (\d+)$/m.exec(result.stderr.toString())
    assert(match, 'Missing generator report')
    return {
        bytes: read(join(dir, 'program.wasm')),
        traps: Number(match[1]),
        mir: sha(read(join(dir, name + '.rtm'))),
        interpret() {
            const r = invoke(dir, path('compiler'), ['interpret', ...options, '--output', 'outcome', ...mir])
            return { stdout: r.stdout, outcome: read(join(dir, 'outcome'), 'utf8').split('\n')[0] }
        },
        native() {
            step('object', 'app.object', ['--baseline'])
            invoke(dir, path('compiler'), [
                'link',
                '--unproved',
                ...options,
                '--output',
                'native',
                ...libs.map((n) => path(n + '.object')),
                'app.object'
            ])
            const elf = join(dir, 'native')
            chmodSync(elf, 0o700)
            return invoke(dir, elf, []).stdout
        }
    }
}

export function build(source, out) {
    const id = identity()
    if (
        /\b(?:unsafe|extern|include(?:_str|_bytes)?|thread|asm|global_asm|env|option_env)\b|\bmod\s+\w+\s*;|#\s*\[\s*path\b/.test(
            source.toString()
        )
    )
        throw Error('Unsupported source in the standalone profile')
    const dir = mkdtempSync(join(tmpdir(), 'rattle-build-'))
    try {
        const { bytes, traps, mir } = compile(source, 'app', dir)
        if (traps) throw Error('Generator fallback traps: ' + traps)
        const report = {
            ...id,
            source: sha(source),
            mir,
            module: sha(bytes),
            traps,
            inspection: inspect(bytes)
        }
        write(join(out, 'program.rtm'), read(join(dir, 'app.rtm')))
        write(join(out, 'program.wasm'), bytes)
        write(join(out, 'host.mjs'), host)
        write(join(out, 'build.json'), JSON.stringify(report, null, 2) + '\n')
        return report
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}
export async function run(source, out) {
    const id = identity()
    const bytes = read(join(out, 'program.wasm'))
    const report = JSON.parse(read(join(out, 'build.json')))
    assert.equal(report.mir, sha(read(join(out, 'program.rtm'))), 'Changed MIR')
    assert.deepEqual(read(join(out, 'host.mjs')), host, 'Changed bundle host')
    assert.deepEqual(
        report,
        {
            ...id,
            source: sha(source),
            mir: report.mir,
            module: sha(bytes),
            traps: 0,
            inspection: inspect(bytes)
        },
        'Bundle mismatch'
    )
    const { stdout, reason, code } = await execute(bytes, limits)
    write(join(out, 'stdout'), stdout)
    write(
        join(out, 'run.json'),
        JSON.stringify({ ...report, stdout: sha(stdout), reason, code }, null, 2) + '\n'
    )
    return { stdout, reason, code }
}
