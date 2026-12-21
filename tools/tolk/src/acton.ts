import { junitCases } from './trace.ts'
import {
    appendFileSync,
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parse as parseToml, stringify } from 'smol-toml'
import { ToolError, type Manifest } from './types.ts'

function error(code: string, message: string, details: Record<string, unknown> = {}): never {
    throw new ToolError(code === 'ACTON_ARTIFACT' ? 5 : 2, code, message, details)
}
function run(args: string[], cwd: string, log?: string, required?: Manifest['cases']): void {
    const r = spawnSync(args[0]!, args.slice(1), {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 120000
    })
    if (log) {
        appendFileSync(log, '$ ' + args.join(' ') + '\n' + (r.stdout ?? '') + (r.stderr ?? '') + '\n')
    }
    if (!r.error && r.status === 0) return
    const details = { status: r.status, signal: r.signal, operation: args[1] }
    if (!r.error && !r.signal && r.status === 1) {
        if (
            args[1] === 'build' ||
            (args[1] === 'test' &&
                !existsSync(join(cwd, 'build/junit')) &&
                /error: .*\n\s*--> .*\.tolk:/.test(r.stdout + r.stderr))
        )
            throw new ToolError(1, 'ACTON_SOURCE', r.stderr || 'Contract build failed', details)
        if (args[1] === 'test') {
            try {
                junitCases(join(cwd, 'build/junit'), required)
            } catch (e) {
                if (e instanceof ToolError)
                    throw new ToolError(e.exit, e.code, e.message, { ...e.details, ...details })
                throw e
            }
        }
    }
    const timeout = (r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
    throw new ToolError(
        5,
        timeout ? 'RESOURCE_LIMIT' : 'ACTON_FAILED',
        'Acton ' + args[1] + ' failed',
        details
    )
}
export function inside(root: string, p: string): boolean {
    const r = relative(root, p)
    return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r))
}
const ignored = new Set([
    '.git',
    '.rattle-tolk',
    'verification',
    'node_modules',
    'build',
    'wrappers',
    'gen',
    '.acton'
])

function projectEntry(project: string, path: string): boolean {
    if (ignored.has(relative(project, path).split(sep)[0]!)) return false
    if (lstatSync(path).isSymbolicLink()) error('ACTON_PATH', 'Unexpected source symlink', { path })
    return true
}

function* imports(text: string) {
    // Skip comments and strings, including comments between import and the path
    let pending = false
    for (const [token] of text.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|\bimport\b|\S/g)) {
        if (token.startsWith('//') || token.startsWith('/*')) continue
        if (pending && token.startsWith('"')) yield token.slice(1, -1)
        pending = token === 'import'
    }
}

function validateImports(project: string, mappings: Record<string, unknown>, dir = project): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const source = join(dir, entry.name)
        if (!projectEntry(project, source)) continue
        if (entry.isDirectory()) {
            validateImports(project, mappings, source)
            continue
        }
        if (!entry.isFile() || !source.endsWith('.tolk')) continue
        for (const specifier of imports(readFileSync(source, 'utf8'))) {
            const details = { source: relative(project, source), specifier }
            if (isAbsolute(specifier) || specifier.includes(':') || specifier.includes('\\'))
                error('ACTON_IMPORT', 'Unsupported import', details)
            let target: string
            if (specifier.startsWith('@')) {
                const prefix = specifier.split('/')[0]!.slice(1)
                if (!prefix || !Object.hasOwn(mappings, prefix))
                    error('ACTON_IMPORT', 'Unmapped import', details)
                target = resolve(project, String(mappings[prefix]), specifier.slice(prefix.length + 2))
            } else {
                target = resolve(dirname(source), specifier)
            }
            if (!inside(project, target)) error('ACTON_PATH', 'Import escapes project', details)
        }
    }
}

export function checkManifestToml(project: string, manifest?: Manifest): string[] {
    const file = join(project, 'Acton.toml')
    if (!existsSync(file)) error('ACTON_MANIFEST', 'Acton.toml is missing', { file })
    let t: Record<string, unknown>
    try {
        t = parseToml(readFileSync(file, 'utf8')) as Record<string, unknown>
    } catch (e) {
        error('ACTON_TOML', `Invalid Acton.toml: ${String(e)}`)
    }
    if (Object.keys(t).some((k) => !['contracts', 'package', 'toolchain', 'import-mappings'].includes(k)))
        error('ACTON_HOOK', 'Acton.toml scripts are not run or accepted')
    const contracts = (t.contracts ?? {}) as Record<string, unknown>,
        graph = new Map<string, string[]>()
    for (const [name, value] of Object.entries(contracts)) {
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name)) error('ACTON_SOURCE', 'Invalid contract name')
        const c = value as Record<string, unknown>
        if (
            typeof c.src !== 'string' ||
            isAbsolute(c.src) ||
            c.src.includes(':') ||
            c.src.split(/[\\/]/).includes('..') ||
            !c.src.endsWith('.tolk') ||
            Object.keys(c).some((k) => !['src', 'depends'].includes(k))
        )
            error('ACTON_SOURCE', `Contract ${name} needs src`)
        const src = resolve(project, c.src)
        if (!inside(project, src))
            error('ACTON_PATH', `Contract ${name} source escapes project`, { src: c.src })
        if (!existsSync(src)) error('ACTON_SOURCE', `Missing source for ${name}`, { src: c.src })
        const deps = c.depends ?? []
        if (!Array.isArray(deps) || deps.some((x) => typeof x !== 'string' || !contracts[String(x)]))
            error('ACTON_DEPENDS', `Contract ${name} has invalid depends`)
        graph.set(name, deps as string[])
    }
    const visiting: string[] = [],
        done = new Set<string>()
    const visit = (n: string): void => {
        const i = visiting.indexOf(n)
        if (i >= 0) {
            const cycle = [...visiting.slice(i), n]
            error('ACTON_DEPENDENCY_CYCLE', `Acton build dependency cycle: ${cycle.join(' -> ')}`, { cycle })
        }
        if (done.has(n)) return
        visiting.push(n)
        for (const d of graph.get(n) ?? []) visit(d)
        visiting.pop()
        done.add(n)
    }
    for (const n of graph.keys()) visit(n)
    let selected = [...graph.keys()]
    if (manifest) {
        const closure = new Set<string>()
        function requireContract(name: string) {
            if (closure.has(name)) return
            const dependencies = graph.get(name)
            if (!dependencies) error('ACTON_SOURCE', 'Missing contract ' + name)
            closure.add(name)
            dependencies.forEach(requireContract)
        }
        for (const r of Object.values(manifest.roles)) if (r.contract) requireContract(r.contract)
        selected = [...closure]
    }
    const mappings = (t['import-mappings'] ?? {}) as Record<string, unknown>
    for (const [key, val] of Object.entries(mappings)) {
        if (
            typeof val !== 'string' ||
            isAbsolute(val) ||
            val.includes(':') ||
            val.split(/[\\/]/).includes('..')
        )
            error('ACTON_PATH', `Import mapping ${key} must be a path`)
        const p = resolve(project, val)
        if (!inside(project, p)) error('ACTON_PATH', `Import mapping ${key} escapes project`, { path: val })
    }
    validateImports(project, mappings)
    return selected
}
export function prepareActon(project: string, work: string, manifest?: Manifest): string {
    copyActon(project, work)
    return buildActon(work, manifest)
}

export function copyActon(project: string, work: string) {
    const source = realpathSync(project),
        destination = resolve(work)
    if (source === destination || inside(source, destination) || inside(destination, source))
        error('ACTON_WORK', 'Work directory must be separate from project')
    mkdirSync(dirname(destination), { recursive: true })
    if (existsSync(destination)) error('ACTON_WORK', 'Expected a fresh directory')
    cpSync(source, destination, {
        recursive: true,
        dereference: false,
        filter: (p) => projectEntry(source, p)
    })
}

export function buildActon(destination: string, manifest?: Manifest, log?: string) {
    const selected = checkManifestToml(destination, manifest)
    const toml = parseToml(readFileSync(join(destination, 'Acton.toml'), 'utf8')) as Record<string, unknown>
    const contracts = toml.contracts as Record<string, unknown>
    for (const name of Object.keys(contracts)) if (!selected.includes(name)) delete contracts[name]
    writeFileSync(join(destination, 'Acton.toml'), stringify(toml))
    if (!existsSync(join(destination, '.acton'))) {
        const temp = mkdtempSync(join(tmpdir(), 'rattle-tolk-acton-'))
        try {
            run(['acton', 'new', 'skeleton', '--template', 'empty', '--name', 'skeleton'], temp, log)
            cpSync(join(temp, 'skeleton', '.acton'), join(destination, '.acton'), { recursive: true })
        } finally {
            rmSync(temp, { recursive: true, force: true })
        }
    }
    mkdirSync(join(destination, 'wrappers'), { recursive: true })
    run(
        [
            'acton',
            'build',
            '--clear-cache',
            '--out-dir',
            'build',
            '--output-abi',
            'build/abi',
            '--output-boc',
            'build/boc'
        ],
        destination,
        log
    )

    for (const name of selected)
        for (const p of [
            join(destination, 'build', `${name}.json`),
            join(destination, 'build', 'boc', `${name}.boc`),
            join(destination, 'build', 'abi', `${name}.json`)
        ])
            if (!existsSync(p)) {
                const path = relative(destination, p)
                error('ACTON_ARTIFACT', 'Acton did not produce ' + path, { path })
            }
    return join(destination, 'build')
}
export function testActon(buildDir: string, log?: string, required?: Manifest['cases']): void {
    const project = resolve(buildDir, '..')
    run(['acton', 'wrapper', '--all'], project, log)
    run(
        [
            'acton',
            'test',
            '--fuzz-seed',
            '42',
            '--coverage',
            '--coverage-include-tests',
            '--coverage-format',
            'lcov',
            '--coverage-file',
            'build/tests.info',
            '--reporter',
            'junit',
            '--junit-path',
            'build/junit',
            '--save-test-trace',
            'build/traces',
            '--no-studio-reporting'
        ],
        project,
        log,
        required
    )
}
