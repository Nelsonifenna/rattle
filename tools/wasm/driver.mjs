import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
    existsSync,
    readFileSync as read,
    writeFileSync as write,
    mkdtempSync,
    rmSync,
    chmodSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { inspect } from './inspect.mjs'
import { buildCommand, wasiBindings } from './wasi.mjs'
import { execute, maxWorkers } from './host.mjs'

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const home = import.meta.dirname
const stage = resolve(process.env.RATTLE_WASM_STAGE || join(home, 'stage'))
const path = (name) => join(stage, name)
export const mirLibraries = Object.freeze(['core', 'os', 'access', 'global', 'alloc', 'heap', 'std'])
export const mirFiles = () => mirLibraries.map((name) => path(name + '.rtm'))
const flags = ['--library-crates', 'core,os,access,heap,global,alloc,std']
const limits = { stackBytes: 8388608, memoryBytes: 268435456, outputBytes: 1048576, timeoutMs: 10000 }
const host = read(join(home, 'host.mjs'))
const page = read(join(home, 'index.html'))
const expected = [
    'compiler',
    'generator',
    'host.mjs',
    'REVISION',
    ...mirLibraries.flatMap((n) => ['rtm', 'interface', 'codegen-interface', 'object'].map((ext) => n + '.' + ext))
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
        host: sha(host),
        browser: sha(page),
        wasiAdapter: sha(read(join(home, 'wasi.mjs')))
    }
}
function invoke(cwd, tool, args) {
    const r = spawnSync(tool, args, { cwd, env: {}, timeout: 60000, maxBuffer: 16 << 20 })
    if (r.error) throw r.error
    if (r.status !== 0) throw Error([tool, r.signal || r.status, r.stderr.toString().slice(0, 500)].join(' '))
    return r
}
function translation(name, file, show, exports) {
    const options = [...flags, '--crate-name', name]
    const deps = mirLibraries.flatMap((n) => [
        '--interface',
        path(n + '.interface'),
        '--codegen-interface',
        path(n + '.codegen-interface')
    ])
    const step = (kind, out, extra = []) => [kind, ...options, ...deps, ...extra, '--output', out, file]
    const compiler = step('mir', name + '.rtm')
    const mir = [...mirFiles(), name + '.rtm']
    const generator = [
        ...exports.flatMap(({ name }) => ['--export', name]),
        ...(show ? ['--show', name + '::' + (show === true ? 'main' : show)] : []),
        '--crate-name',
        name,
        '--stack-size',
        String(limits.stackBytes),
        '--output',
        'program.wasm',
        ...mir
    ]
    // Use the same argument vectors for the tools and the report. Only
    // replace the installation directory, which differs on each machine.
    const relative = (arg) => arg.startsWith(stage + '/') ? 'stage/' + arg.slice(stage.length + 1) : arg
    const commands = { compiler: compiler.map(relative), generator: generator.map(relative) }
    return { compiler, generator, commands, mir, options, step }
}
export function compile(source, name, dir, file = 'main.rt', show = false, exports = []) {
    const { compiler, generator, commands, mir, options, step } = translation(name, file, show, exports)
    write(join(dir, file), source)
    invoke(dir, path('compiler'), compiler)
    const result = invoke(dir, path('generator'), generator)
    const match = /^statements compiled to traps: (\d+)$/m.exec(result.stderr.toString())
    assert(match, 'Missing generator report')
    return {
        commands,
        bytes: read(join(dir, 'program.wasm')),
        traps: Number(match[1]),
        ...(show ? { listing: result.stderr.toString().split('\nwasm bytes:')[0] } : {}),
        mir: sha(read(join(dir, name + '.rtm'))),
        interpret() {
            const r = invoke(dir, path('compiler'), ['interpret', ...options, '--output', 'outcome', ...mir])
            return { stdout: r.stdout, outcome: read(join(dir, 'outcome'), 'utf8').split('\n')[0] }
        },
        native() {
            invoke(dir, path('compiler'), step('object', 'app.object', ['--baseline']))
            invoke(dir, path('compiler'), [
                'link',
                '--unproved',
                ...options,
                '--output',
                'native',
                ...mirLibraries.map((n) => path(n + '.object')),
                'app.object'
            ])
            const elf = join(dir, 'native')
            chmodSync(elf, 0o700)
            return invoke(dir, elf, []).stdout
        }
    }
}

function foreign(profile, out) {
    if (profile === 'library') {
        const declarations = read(resolve(out, '../ffi.json'))
        const { imports, exports } = JSON.parse(declarations)
        if (
            !Array.isArray(imports) ||
            !Array.isArray(exports) ||
            !exports.length ||
            new Set(exports.map((e) => e.name)).size !== exports.length ||
            exports.some(
                ({ name }) =>
                    typeof name !== 'string' ||
                    !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name) ||
                    ['memory', 'callbacks', 'main', '_start'].includes(name) ||
                    name.startsWith('rattle_')
            )
        )
            throw Error('Invalid library declarations')
        return { bindings: imports, exports, meta: { declarations: sha(declarations), exports } }
    }
    if (profile !== 'ffi') return { meta: {} }
    const declarations = read(resolve(out, '../ffi.json'))
    const bindings = JSON.parse(declarations)
    if (!Array.isArray(bindings) || !bindings.length) throw Error('Missing FFI declarations')
    const code = read(resolve(out, '../ffi.mjs'))
    return {
        bindings,
        code: code.toString('base64'),
        meta: { ffi: sha(code), declarations: sha(declarations) }
    }
}

// Follow compiler/syntax/src/{scan,raw}.rt for the tokens used by the profile.
// The compiler still receives the original bytes, including literal contents.
function* sourceTokens(text) {
    // A quote followed by a word can start a lifetime. Match a character
    // first only for an escape or a single scalar followed by a closing quote.
    const token = /[ \t\n\r\f]+|\/\/[^\n]*|\/\*|[bc]?r(#*)"|[bc]?"|b?'(?=\\|.')|'\w+|r#\w+|\w+|./suy
    while (token.lastIndex < text.length) {
        const [part, hashes] = token.exec(text)
        if (/^[ \t\n\r\f]/.test(part) || part.startsWith('//')) continue
        if (part === '/*') {
            let depth = 1
            while (depth) {
                if (token.lastIndex >= text.length) throw Error('Unterminated block comment')
                if (text.startsWith('/*', token.lastIndex)) {
                    depth++
                    token.lastIndex += 2
                } else if (text.startsWith('*/', token.lastIndex)) {
                    depth--
                    token.lastIndex += 2
                } else token.lastIndex++
            }
            continue
        }
        if (hashes !== undefined) {
            const end = text.indexOf('"' + hashes, token.lastIndex)
            if (end < 0) throw Error('Unterminated raw string')
            token.lastIndex = end + 1 + hashes.length
        } else if (part.endsWith('"') || part.endsWith("'")) {
            const quote = part.at(-1)
            while (text[token.lastIndex] !== quote) {
                if (token.lastIndex >= text.length) throw Error('Unterminated quoted literal')
                token.lastIndex += text[token.lastIndex] === '\\' ? 2 : 1
            }
            token.lastIndex++
        } else {
            yield part
            continue
        }
        // A literal separates surrounding tokens even when its contents are ignored.
        yield 'literal'
    }
}

function checkSource(source, profile, hasWasiImports) {
    const foreign = profile === 'library' || profile === 'ffi' || hasWasiImports
    const unsupported = new Set([
        'include',
        'include_str',
        'include_bytes',
        'asm',
        'global_asm',
        'env',
        'option_env'
    ])
    let previous, older
    for (const word of sourceTokens(source.toString('utf8'))) {
        if (
            unsupported.has(word) ||
            (word === 'thread' && profile !== 'threads') ||
            (!foreign && (word === 'unsafe' || word === 'extern')) ||
            (older === 'mod' && /^(?:r#)?\w+$/.test(previous) && word === ';') ||
            (older === '#' && previous === '[' && word === 'path')
        )
            throw Error('Unsupported source in the standalone profile')
        older = previous
        previous = word
    }
}

// This adapter uses two page allocations. Other versions need their own ABI check.
const commandAdapter = 'e4ce74157b24d8cfee1c110bf43fa4b036c61483796f7fe6311d42bd818128a6'

export function build(source, out, profile = 'node', adapterPath = null) {
    if (!['node', 'threads', 'wasi', 'ffi', 'library'].includes(profile)) throw Error('Unknown profile')
    if (adapterPath && profile !== 'wasi') throw Error('A command adapter requires --wasi')
    const adapter = adapterPath ? read(adapterPath) : null
    if (adapter && sha(adapter) !== commandAdapter)
        throw Error('Expected the Wasmtime 52.0.1 command adapter for WASI 0.2.12')
    const id = identity()
    const manifest = resolve(out, '../wasi.json')
    const declarations = profile === 'wasi' && existsSync(manifest) ? read(manifest) : null
    const calls = declarations ? JSON.parse(declarations) : []
    const bindings = wasiBindings(calls)
    checkSource(source, profile, bindings.length > 0)
    const dir = mkdtempSync(join(tmpdir(), 'rattle-build-'))
    try {
        const ffi = foreign(profile, out)
        const { bytes, traps, mir, commands } = compile(source, 'app', dir, 'main.rt', false, ffi.exports)
        if (traps) throw Error('Generator fallback traps: ' + traps)
        const inspection = inspect(
            bytes,
            profile === 'threads',
            profile === 'wasi' ? bindings : ffi.bindings,
            ffi.exports
        )
        const { wasi, component } = profile === 'wasi' ? buildCommand(bytes, calls, adapter) : {}
        const report = {
            profile,
            ...(profile === 'threads' ? { maxWorkers } : {}),
            ...ffi.meta,
            ...(wasi
                ? {
                      wasi: sha(wasi),
                      wasiImports: WebAssembly.Module.imports(new WebAssembly.Module(wasi)).map(
                          (entry) => entry.name
                      )
                  }
                : {}),
            ...(component
                ? {
                      component: sha(component.bytes),
                      componentWit: sha(component.wit),
                      componentAdapter: commandAdapter,
                      wasmTools: component.version
                  }
                : {}),
            ...(declarations ? { wasiManifest: sha(declarations) } : {}),
            ...id,
            commands,
            source: sha(source),
            mir,
            module: sha(bytes),
            traps,
            inspection
        }
        write(join(out, 'program.rtm'), read(join(dir, 'app.rtm')))
        write(join(out, 'program.wasm'), bytes)
        write(join(out, 'host.mjs'), host)
        if (component) {
            write(join(out, 'program.component.wasm'), component.bytes)
            write(join(out, 'program.component.wit'), component.wit)
        }
        if (wasi) write(join(out, 'program.wasi.wasm'), wasi)
        else if (!['library', 'ffi'].includes(profile)) write(join(out, 'index.html'), page)
        write(join(out, 'build.json'), JSON.stringify(report, null, 2) + '\n')
        return report
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}
export async function run(source, out, profile = 'node', observe = false) {
    if (!['node', 'threads', 'ffi'].includes(profile))
        throw Error('Run program.wasi.wasm with a WASI runtime')
    const ffi = foreign(profile, out)
    if (profile !== 'ffi') assert.deepEqual(read(join(out, 'index.html')), page, 'Changed browser runner')
    const id = identity()
    const bytes = read(join(out, 'program.wasm'))
    const report = JSON.parse(read(join(out, 'build.json')))
    assert.equal(report.mir, sha(read(join(out, 'program.rtm'))), 'Changed MIR')
    assert.deepEqual(read(join(out, 'host.mjs')), host, 'Changed bundle host')
    assert.deepEqual(
        report,
        {
            ...id,
            commands: translation('app', 'main.rt', false, []).commands,
            source: sha(source),
            profile,
            ...(profile === 'threads' ? { maxWorkers } : {}),
            ...ffi.meta,
            mir: report.mir,
            module: sha(bytes),
            traps: 0,
            inspection: inspect(bytes, profile === 'threads', ffi.bindings)
        },
        'Bundle mismatch'
    )
    const { stdout, reason, code, growth } = await execute(bytes, { ...limits, observe }, profile === 'threads', ffi.code)
    write(join(out, 'stdout'), stdout)
    write(
        join(out, 'run.json'),
        JSON.stringify({ ...report, stdout: sha(stdout), reason, code }, null, 2) + '\n'
    )
    return { stdout, reason, code, ...(growth ? { growth } : {}) }
}
