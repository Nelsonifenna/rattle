import { Ajv2020 } from 'ajv/dist/2020.js'
import { parseUnique } from './json.ts'
import lockSchema from '../schemas/lock.schema.json' with { type: 'json' }
import { inspectGraph, actionGraph } from './graph.ts'
import { obligations } from './obligations.ts'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
    cpSync,
    existsSync,
    closeSync,
    lstatSync,
    mkdirSync,
    openSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { canonical, schemaDigest } from './abi.ts'
import { ToolError, type Manifest, type Schema } from './types.ts'

export const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
export const digest = (file: string) => sha(readFileSync(file))
export const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
export const save = (file: string, value: unknown) =>
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
export const base = resolve(import.meta.dirname, '..')

const validLock = new Ajv2020().compile<Record<string, any>>(lockSchema)

export function readLock(path: string) {
    try {
        const value = parseUnique(readFileSync(path, 'utf8'))
        if (validLock(value)) return value
    } catch {
        // An ambiguous lock must never be refreshed in place
    }
    throw new ToolError(3, 'LOCK_DRIFT', 'Invalid or ambiguous toolchain lock')
}

export function files(dir: string, ignore: string[] = []): string[] {
    function visit(p: string): string[] {
        return readdirSync(join(dir, p), { withFileTypes: true }).flatMap((f) => {
            if (
                !p &&
                (ignore.includes(f.name) || (ignore.includes('bazel-*') && f.name.startsWith('bazel-')))
            )
                return []
            const name = join(p, f.name)
            if (f.isDirectory()) return visit(name)
            if (!f.isFile()) throw new ToolError(5, 'UNSAFE_PATH', name)
            return [name]
        })
    }
    return visit('').sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
}

function trust(reason: string): never {
    throw new ToolError(3, 'PROOF_INPUT', reason)
}

export function treeDigest(root: string, names: string[]) {
    const hash = createHash('sha256')
    for (const name of names)
        for (const b of [Buffer.from(name), readFileSync(join(root, name))]) {
            const length = Buffer.alloc(8)
            length.writeBigUInt64BE(BigInt(b.length))
            hash.update(length).update(b)
        }
    return hash.digest('hex')
}

export function compiler(project: string) {
    const installed = existsSync(join(base, 'REVISION'))
    const source = installed ? join(base, '..', 'source') : join(project, 'verification', '.rattle')
    const root = realpathSync(process.env.RATTLE_SOURCE || source)
    const binary = join(root, 'rattle/build/rattle')
    const revision = readFileSync(join(root, 'rattle/build/REVISION'), 'utf8').trim()
    const pinned = installed
        ? readFileSync(join(base, 'REVISION'), 'utf8').trim()
        : '669308c93895f194ade562d7de490e4549706eea'
    if (revision !== pinned || !/^[0-9a-f]{40}$/.test(revision))
        throw new ToolError(5, 'REVISION_MISMATCH', 'Expected ' + pinned)
    const hash = digest(binary)
    if (!installed && hash !== 'f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0')
        throw new ToolError(5, 'COMPILER_HASH', 'Unexpected compiler')
    if (existsSync(join(root, '.git'))) {
        const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })
        if (head.stdout.trim() !== revision)
            throw new ToolError(5, 'REVISION_MISMATCH', 'Compiler checkout differs from the archive')
    }
    return { root, revision, hash }
}

export function lockChanges(previous: Record<string, unknown>, next: Record<string, unknown>) {
    const changes: { path: string[]; before: unknown; after: unknown }[] = []
    function compare(path: string[], before: unknown, after: unknown) {
        if (canonical(before) === canonical(after)) return
        if (
            before &&
            after &&
            typeof before === 'object' &&
            typeof after === 'object' &&
            !Array.isArray(before) &&
            !Array.isArray(after)
        ) {
            const a = before as Record<string, unknown>
            const b = after as Record<string, unknown>
            for (const key of Object.keys({ ...a, ...b }).sort())
                compare(
                    [...path, key],
                    Object.hasOwn(a, key) ? a[key] : null,
                    Object.hasOwn(b, key) ? b[key] : null
                )
        } else changes.push({ path, before, after })
    }
    compare([], previous, next)
    return changes
}

export function inputs(project: string, m: Manifest, schema: Schema, update = false, snapshot?: string) {
    let v = join(project, 'verification')
    const registry = join(v, 'obligations.json')
    if (
        !existsSync(registry) ||
        !existsSync(join(v, 'model/src/lib.rt')) ||
        !existsSync(join(v, 'src/main.rt'))
    )
        throw new ToolError(
            3,
            'MODEL_MISSING',
            'Implement verification/model/src/lib.rt and verification/src/main.rt'
        )
    if (lstatSync(v).isSymbolicLink()) trust('Unexpected verification symlink')
    const names = files(v, ['.rattle', 'bazel-*', 'MODULE.bazel.lock', 'toolchain.lock.json'])
    if (snapshot) {
        const lock = 'toolchain.lock.json'
        const path = join(v, lock)
        if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) trust('Unexpected lock symlink')
        for (const name of existsSync(path) ? [...names, lock] : names)
            cpSync(join(v, name), join(snapshot, name))
        v = snapshot
    }
    const definitions: Record<string, string> = {}
    for (const n of names) {
        const text = readFileSync(join(v, n), 'utf8')
        if (
            !/^(?:src\/main\.rt|BUILD\.bazel|MODULE\.bazel|\.bazelversion|(?:scope|obligations)\.json|generated\/(?:BUILD\.bazel|(?:schema|layout|vectors)\.json|src\/lib\.rt)|[a-z][a-z0-9_]*\/(?:BUILD\.bazel|(?:src|specs|proofs)\/(?:lib\.rt|Lib\.antt)))$/.test(
                n
            )
        )
            trust('Unexpected model file ' + n)
        if (
            n !== 'obligations.json' &&
            /\.dev\b|--unproved|\b(?:axiom|admit|sorry|extern|unsafe|include|unreachable)\b|proved\s*=|ensures\s*\{\s*true\s*\}/.test(
                text
            )
        )
            trust('Unsupported proof input ' + n)
        if (n.endsWith('/src/lib.rt') && !n.startsWith('generated/')) {
            if (/\b(?:mod|requires|unconfined|dialect|cfg|assume)\b/.test(text))
                trust('Expected a total scalar model')
            definitions[n] = sha(
                [...text.matchAll(/#\[total\]\s*pub fn [^{}]+ensures\s*\{[^{}]+\}/g)]
                    .map((x) => x[0])
                    .join('\n')
            )
        } else definitions[n] = sha(text)
    }
    const reg = obligations(
        v,
        schema.contracts.map((c) => c.name)
    )
    const scope: Record<string, string[]> = {}
    const modules = new Set<string>()
    for (const c of schema.contracts) {
        const rows = reg.properties.filter((r) => r.contract === c.name)
        if (!rows.length) trust('No obligations for ' + c.name)
        for (const row of rows) {
            const lib = row.module
            if (!/^[a-z][a-z0-9_]*$/.test(lib) || !/^[a-zA-Z0-9_]+$/.test(row.definition))
                trust('Invalid obligation')
            const paths = [lib + '/src/lib.rt', lib + '/specs/Lib.antt', lib + '/proofs/Lib.antt']
            if (
                !paths.every((p) => names.includes(p) && row.sources.includes(p)) ||
                !row.sources.every((p: string) => names.includes(p))
            )
                trust('Missing sources for ' + row.id)
            const impl = readFileSync(join(v, paths[0]), 'utf8')
            const spec = readFileSync(join(v, paths[1]), 'utf8')
            const def = row.definition
            if (
                !impl.includes('#[total]\npub fn ' + def + '(') ||
                !impl.includes('ensures { result ≡ specs.' + def + ' ') ||
                !spec.includes('pub ' + def + ' :')
            )
                trust('Missing total transition ' + def)
            for (const theorem of row.theorems ?? []) {
                if (!spec.split('\n').some((line) => line.startsWith('pub ' + theorem + ' :')))
                    trust('Missing checked theorem ' + theorem)
            }
            modules.add(lib)
        }
        for (const [role, r] of Object.entries(m.roles))
            if (r.contract === c.name) scope[role] = rows.map((x) => x.id).sort()
    }
    const libs = [...modules].sort()
    const expected =
        'load("@rattle//bazel:rules.bzl", "rattle_binary")\n\nrattle_binary(\n    name = "oracle",\n    deps = ["@rattle//library/std", "//generated", ' +
        libs.map((n) => '"//' + n + '"').join(', ') +
        '],\n)\n'
    if (
        readFileSync(join(v, 'BUILD.bazel'), 'utf8') !== expected ||
        digest(join(v, 'MODULE.bazel')) !== digest(join(base, 'fixtures/MODULE.bazel'))
    )
        trust('Unexpected Bazel graph')
    for (const lib of libs) {
        const rule = readFileSync(
            join(base, 'examples/single/verification/model/BUILD.bazel'),
            'utf8'
        ).replace('"model"', '"' + lib + '"')
        if (
            readFileSync(join(v, lib, 'BUILD.bazel'), 'utf8') !== rule ||
            !readFileSync(join(v, 'src/main.rt'), 'utf8').includes(lib + '::')
        )
            trust('Unexpected library ' + lib)
    }
    const tool = compiler(project)
    if (readFileSync(join(v, '.bazelversion'), 'utf8').trim() !== '9.3.1') trust('Unexpected Bazel version')
    if (names.some((n) => n.includes('/') && !['src', 'generated', ...libs].includes(n.split('/')[0])))
        trust('Hidden module')
    const lock = {
        schema: 1,
        profile: m.profile,
        revision: tool.revision,
        compiler: tool.hash,
        bazel: '9.3.1',
        acton: '1.2.1',
        tolk: '1.5.0',
        node: 24,
        dependencies: digest(join(base, 'package-lock.json')),
        interface: schemaDigest(schema).toString('hex'),
        definitions,
        scope
    }
    const path = join(v, 'toolchain.lock.json')
    let lockDiff
    if (update) {
        if (process.env.CI) trust('The CI lock is read only')
        if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) trust('Unexpected lock symlink')
        lockDiff = lockChanges(existsSync(path) ? readLock(path) : {}, lock)
        save(path, lock)
    } else if (!existsSync(path) || canonical(readLock(path)) !== canonical(lock))
        throw new ToolError(3, 'LOCK_DRIFT', 'Review verification/toolchain.lock.json and run lock --update')
    const key = modelKey(v, names, lock)
    return { v, names, libs, tool, key, scope, lock, lockDiff }
}

export function modelKey(root: string, names: string[], lock: Record<string, unknown>) {
    return sha(canonical(lock) + treeDigest(root, names))
}

type Inputs = ReturnType<typeof inputs>

export function retainInputs(input: Inputs, dir: string) {
    for (const name of [...input.names, 'toolchain.lock.json'])
        cpSync(join(input.v, name), join(dir, 'verification', name))
}

const flags = [
    '--batch',
    '--ignore_all_rc_files',
    'build',
    '--define',
    'checked=off',
    '--jobs=1',
    '//:oracle'
]
// Keep the same open file description in Node and the build process until both exit
export function lockWorkspace(work: string) {
    const path = join(work, '.lock')
    const fd = openSync(path, 'a', 0o600)
    const result = spawnSync('flock', ['-n', '-E', '75', '3'], {
        stdio: ['ignore', 'ignore', 'ignore', fd]
    })
    if (result.status === 0) return fd
    closeSync(fd)
    if (result.status === 75)
        throw new ToolError(5, 'BAZEL_BUSY', 'Another verification holds ' + path, { path })
    throw new ToolError(5, 'LOCK_FAILED', 'Cannot lock ' + path + ' with flock', { path })
}

// Read the definition, source and first open goal from one compiler diagnostic
export function proofRejection(input: Pick<Inputs, 'v' | 'libs'>, output: string) {
    if (/out of memory|signal [0-9]|resource exhausted|timed out|no space left/i.test(output)) return
    const [header, ...errors] = output.split(/^error: /m)
    if (!errors.length) return
    if (header.includes('error executing RattleTheorem command')) {
        if (errors.length !== 1) return
        const location = errors[0].match(
            /^`([A-Za-z0-9_]+)` has goals that its tactic doesn't prove\n\s*--> ([a-z][a-z0-9_]*)\/src\/lib\.rt:(\d+):\d+\n/
        )
        const goal = errors[0].match(/^    goal ([^,\n]+), line \d+ :/m)?.[1]
        if (!location || !goal) return
        const [, definition, module, line] = location
        if (!input.libs.includes(module)) return
        const source = readFileSync(join(input.v, module, 'src/lib.rt'), 'utf8')
        if (!source.split('\n')[Number(line) - 1]?.startsWith('pub fn ' + definition + '(')) return
        const registry = json(join(input.v, 'obligations.json'))
        if (
            registry.properties.some(
                (row: { module: string; definition: string }) =>
                    row.module === module && row.definition === definition
            )
        )
            return { module, definition, goal, kind: 'transition' }
        return
    }
    if (!header.includes('error executing RattleContracts command')) return
    // Both components of a pair can fail in the same registered theorem
    const first = rejectedTheorem(input, errors[0])
    if (!first) return
    for (const error of errors.slice(1)) {
        const other = rejectedTheorem(input, error)
        if (other?.module !== first.module || other.definition !== first.definition) return
    }
    return first
}

function rejectedTheorem(input: Pick<Inputs, 'v' | 'libs'>, output: string) {
    const location = output.match(/^([^\n]*)\n\s*--> ([a-z][a-z0-9_]*)\/specs\/Lib\.antt:(\d+):\d+/)
    if (!location || !input.libs.includes(location[2])) return
    const [, message, lib, line] = location
    if (!/two types differ|grind_qf`: the goal does not follow/.test(message)) return
    const text = readFileSync(join(input.v, lib, 'specs/Lib.antt'), 'utf8')
    const source = text.split('\n')
    if (!Number(line) || Number(line) > source.length) return
    const lines = source.slice(0, Number(line))
    const declaration = lines.findLast((s) => /^(?:abbrev )?pub /.test(s))
    if (!declaration) return
    const name = declaration.match(/^pub ([\w-]+) :/)?.[1]
    if (!name || !lines.slice(lines.lastIndexOf(declaration)).some((s) => s.startsWith(name + ' '))) return
    const registry = json(join(input.v, 'obligations.json'))
    if (
        registry.properties.some(
            (row: { module: string; theorems?: string[] }) =>
                row.module === lib && row.theorems?.includes(name)
        )
    )
        return { module: lib, definition: name, goal: name, kind: 'theorem' }
}

export function prove(project: string, input: Inputs, log: string) {
    const { v, names, tool, libs, key } = input
    // Bazel rejects workspace paths with spaces, share the checked standard library across local projects
    const work = join(homedir(), '.cache', 'rattle-tolk', tool.revision)
    mkdirSync(work, { recursive: true, mode: 0o700 })
    const lockFd = lockWorkspace(work)
    try {
        for (const name of ['src', 'generated', 'model', 'relay', ...libs, '.rattle', 'MODULE.bazel.lock']) {
            rmSync(join(work, name), { recursive: true, force: true })
        }
        for (const name of names) cpSync(join(v, name), join(work, name))
        symlinkSync(tool.root, join(work, '.rattle'))
        cpSync(join(tool.root, 'rattle/MODULE.bazel.lock'), join(work, 'MODULE.bazel.lock'))
        const version = spawnSync('bazel', ['--version'], { cwd: work, encoding: 'utf8' })
        if (version.status !== 0 || version.stdout.trim() !== 'bazel ' + input.lock.bazel)
            throw new ToolError(5, 'BAZEL_VERSION', 'Expected Bazel ' + input.lock.bazel, {
                status: version.status,
                signal: version.signal
            })
        const timeout = Number(process.env.RATTLE_TOLK_PROOF_TIMEOUT_MS ?? 3600000)
        if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 3600000)
            throw new ToolError(2, 'LIMIT', 'Invalid proof timeout')
        const r = spawnSync(
            'timeout',
            [
                '--kill-after=3s',
                String(timeout / 1000) + 's',
                '/usr/bin/time',
                '-f',
                'wall=%e rssKiB=%M',
                'bazel',
                ...flags
            ],
            {
                cwd: work,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe', lockFd],
                maxBuffer: 32 << 20,
                env: { ...process.env, ANTT_CACHE_DIR: join(work, 'bazel-antt-cache') }
            }
        )
        const output = (r.stdout ?? '') + (r.stderr ?? '')
        writeFileSync(log, output)
        if (r.error || r.status !== 0) {
            if (r.status === 124)
                throw new ToolError(5, 'RESOURCE_LIMIT', 'Bazel timed out', {
                    status: r.status,
                    signal: r.signal
                })
            const signalNumber = output.match(/Command terminated by signal (\d+)/)
            const signal = signalNumber ? Number(signalNumber[1]) : r.signal
            if (r.status === 1 && !r.error && !signal) {
                const rejection = proofRejection(input, output)
                if (rejection)
                    throw new ToolError(3, 'PROOF_REJECTED', rejection.goal, {
                        ...rejection,
                        status: r.status
                    })
            }
            throw new ToolError(5, 'BAZEL_FAILED', 'See the Bazel log', {
                status: r.status,
                signal
            })
        }
        const graph = inspectGraph(actionGraph(work, lockFd), libs)
        const bin = join(work, 'bazel-bin')
        if (digest(join(bin, 'oracle')) !== digest(join(bin, 'oracle.verdict')))
            throw new ToolError(5, 'MODEL_HASH', 'Published model differs from its checked verdict')
        for (const name of [
            'oracle.verdict',
            'oracle.theorem',
            ...libs.flatMap((n) => [n + '/' + n + '.typing', n + '/' + n + '.theorem'])
        ])
            if (!statSync(join(bin, name)).size) trust('Missing proof output ' + name)
        const axioms = join(bin, 'oracle.verdict.axioms')
        if (existsSync(axioms) && readFileSync(axioms, 'utf8').trim()) trust('Unexpected axioms')
        if (treeDigest(v, names) !== treeDigest(work, names)) trust('Model changed during build')
        const dir = join(project, '.rattle-tolk', 'models', key)
        if (
            lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink() ||
            lstatSync(join(dir, 'proof.json'), { throwIfNoEntry: false })?.isSymbolicLink()
        )
            trust('Unexpected proof symlink')
        mkdirSync(dir, { recursive: true })
        const file = join(dir, 'oracle')
        if (existsSync(file)) rmSync(file)
        cpSync(realpathSync(join(bin, 'oracle')), file)
        const proof = {
            key,
            revision: tool.revision,
            hash: digest(file),
            graph,
            flags,
            resources: output.match(/wall=.*rssKiB=\d+/)?.[0]
        }
        // Keep the build result bound to the reviewed lock even during offline replay
        const receipt = join(dir, 'checked.sha256')
        if (lstatSync(receipt, { throwIfNoEntry: false })?.isSymbolicLink())
            trust('Unexpected receipt symlink')
        save(join(dir, 'proof.json'), proof)
        writeFileSync(receipt, sha(canonical([input.lock, proof])))
    } finally {
        closeSync(lockFd)
    }
}

export function localModel(project: string, key: string, lock: Record<string, any>) {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new ToolError(5, 'MODEL_KEY', 'Invalid model key')
    const dir = join(project, '.rattle-tolk', 'models', key),
        file = join(dir, 'oracle')
    if (!existsSync(file)) throw new ToolError(5, 'MODEL_NOT_BUILT', 'Run rattle-tolk prove')
    const receipt = join(dir, 'checked.sha256'),
        metadata = join(dir, 'proof.json')
    function invalid(): never {
        throw new ToolError(5, 'MODEL_RECEIPT', 'Cached proof does not match the checked build')
    }
    if (
        lstatSync(dir).isSymbolicLink() ||
        ![metadata, receipt].every((path) => lstatSync(path, { throwIfNoEntry: false })?.isFile())
    )
        invalid()
    let proof: any
    try {
        proof = parseUnique(readFileSync(metadata, 'utf8'))
    } catch {
        invalid()
    }
    if (!proof || !lstatSync(file).isFile() || proof.key !== key || proof.hash !== digest(file))
        throw new ToolError(5, 'MODEL_HASH', 'Model executable changed')
    const modules = [
        'generated',
        ...Object.keys(lock.definitions)
            .filter((name) => name.endsWith('/specs/Lib.antt'))
            .map((name) => name.split('/')[0])
            .sort()
    ]
    const actions = [
        '//:oracle Theorem',
        '//:oracle Verdict',
        ...modules.flatMap((m) =>
            ['Contracts', 'Theorem', 'Typing'].map((step) => '//' + m + ':' + m + ' ' + step)
        )
    ].sort()
    if (canonical(proof.flags) !== canonical(flags)) trust('Unexpected proof flags')
    if (
        proof.revision !== lock.revision ||
        canonical(proof.graph?.modules) !== canonical(modules) ||
        !/^[0-9a-f]{64}$/.test(proof.graph?.actions) ||
        canonical(Object.keys(proof.graph?.threads ?? {}).sort()) !== canonical(actions) ||
        actions.some(
            (name) => !Number.isSafeInteger(proof.graph.threads[name]) || proof.graph.threads[name] < 1
        ) ||
        readFileSync(receipt, 'utf8') !== sha(canonical([lock, proof]))
    )
        invalid()
    return { file, proof }
}
