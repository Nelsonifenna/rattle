import { Ajv2020 } from 'ajv/dist/2020.js'
import { spawnSync } from 'node:child_process'
import {
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    realpathSync,
    rmSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { canonical, digest, hash, parse, read, requireEvidence, root } from './data.ts'

type Files = Map<string, Buffer>

const mounts = { std: '../../antt/lib', native: '../../antt/lib/native' }
const nat = { 'native-extensions': ['nat'] }
const projects = {
    'antt/lib': { name: 'std' },
    'antt/lib/native': { name: 'native', mounts: { std: '..' }, ...nat },
    'tvm-model/antt': { name: 'tvm', mounts, ...nat },
    'tvm-model/consumer': { name: 'TvmConsumer', mounts: { ...mounts, tvm: '../antt' }, ...nat }
}

// Copy only the declared AnTT sources. Standard library files include reviewed
// links into antt/third_party, whose target bytes belong to the mount digest.
function library(dir: keyof typeof projects): Files {
    const source = join(root, dir, 'src')
    const project = dir + '/antt-project.json'
    requireEvidence(
        lstatSync(join(root, dir)).isDirectory() &&
            lstatSync(source).isDirectory() &&
            lstatSync(join(root, project)).isFile(),
        'Invalid library root ' + dir
    )
    const files: Files = new Map([[project, readFileSync(join(root, project))]])
    requireEvidence(
        canonical(parse(files.get(project)!)) === canonical(projects[dir]),
        'Unexpected AnTT project configuration in ' + project
    )
    for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
        if (entry.isDirectory()) continue
        const path = join(entry.parentPath, entry.name)
        if (entry.isSymbolicLink()) {
            const resolved = relative(join(root, 'antt/third_party'), realpathSync(path))
            const [donor, ...suffix] = resolved.split('/')
            requireEvidence(
                dir.startsWith('antt/lib') &&
                    ['batteries', 'cubical', 'lean4', 'mathlib', 'redtt'].includes(donor) &&
                    suffix.join('/') === relative(join(root, 'antt'), path),
                'Unexpected source link'
            )
        } else requireEvidence(entry.isFile(), 'Unexpected AnTT source')
        requireEvidence(!files.has(relative(root, path)), 'Duplicate AnTT source')
        files.set(relative(root, path), readFileSync(path))
    }
    return files
}

export function tree(files: Files) {
    return hash(
        [...files.keys()]
            .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
            .map((path) => {
                requireEvidence(
                    !/[\t\r\n\\]/.test(path) && !path.split('/').some((p) => !p || p === '.' || p === '..'),
                    'Invalid source path'
                )
                const bytes = files.get(path)!
                return path + '\t' + bytes.length + '\t' + hash(bytes) + '\n'
            })
            .join('')
    )
}

export function sources(adapterPaths: string[]) {
    const producer = library('tvm-model/antt')
    const consumer = library('tvm-model/consumer')
    const libraries = new Map([...library('antt/lib'), ...library('antt/lib/native')])
    const adapter: Files = new Map(
        [
            'tools/tvm/lib/consumer.ts',
            'tools/tvm/lib/proof-cli.ts',
            'tools/tvm/lib/p01.ts',
            'tools/tvm/lib/profile.ts',
            'tools/tvm/lib/data.ts',
            'tools/tvm/package-lock.json',
            'tools/tolk/src/json.ts',
            'tvm-model/sources.lock.json',
            'tvm-model/profiles/cp0-arith-v1.json',
            'tvm-model/schemas/request.schema.json',
            ...adapterPaths
        ].map((p) => [p, readFileSync(join(root, p))])
    )
    const lock = parse(adapter.get('tvm-model/sources.lock.json')!) as { evidence: Record<string, string> }
    for (const [path, content] of adapter)
        if (path.startsWith('tvm-model/schemas/') || path.startsWith('tvm-model/profiles/'))
            requireEvidence(
                lock.evidence[path.slice('tvm-model/'.length)] === hash(content),
                'Changed proof input ' + path
            )
    return {
        files: new Map([...producer, ...consumer, ...libraries]),
        hashes: {
            modelSha256: tree(producer),
            consumerSha256: tree(consumer),
            mountsSha256: tree(libraries),
            adapterSha256: tree(adapter)
        }
    }
}

type Generated = Record<string, string>
type Witness = { roots: string[] }
type Spec<T extends Witness> = {
    obligation: 'P01' | 'P02' | 'P03-P05'
    scope: string
    adapter: string[]
    schema: string
    modules: string[]
    build: (raw: Buffer) => { generated: Generated; witness: T }
    inspect?: (types: Map<string, string>, record: T, output: string) => void
}

type Phase = 'consumer' | 'core'
type Audit = (phase: Phase) => void

export function stage<T>(files: Files, generated: Generated, work: (dir: string, audit: Audit) => T): T {
    const inputs = new Map(files)
    const src = 'tvm-model/consumer/src/'
    const index = src + 'Lib.antt'
    const declarations: string[] = []
    for (const [name, content] of Object.entries(generated)) {
        const path = src + name + '.antt'
        requireEvidence(/^[A-Z][A-Za-z0-9]*$/.test(name) && !inputs.has(path), 'Invalid generated module')
        inputs.set(path, Buffer.from(content))
        declarations.push('pub mod ' + name)
    }
    inputs.set(index, Buffer.concat([files.get(index)!, Buffer.from('\n' + declarations.join('\n') + '\n')]))
    const dir = mkdtempSync(join(tmpdir(), 'tvm-consumer-'))
    try {
        for (const [path, bytes] of inputs) {
            const dest = join(dir, path)
            mkdirSync(dirname(dest), { recursive: true })
            writeFileSync(dest, bytes, { flag: 'wx' })
        }
        // A verdict only applies to this exact set of terms. A tool can
        // rewrite both a literal and its matching claim.
        const audit: Audit = (phase) => {
            for (const [path, bytes] of inputs) {
                const file = join(dir, path)
                if (
                    !lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
                    !readFileSync(file).equals(bytes)
                )
                    throw new CheckFailure(phase, 5, 'Changed proof input ' + path)
            }
        }
        audit('consumer')
        return work(dir, audit)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

export class CheckFailure extends Error {
    phase: Phase
    status: 3 | 5
    constructor(phase: Phase, status: 3 | 5, message: string) {
        super(message)
        this.phase = phase
        this.status = status
    }
}

// antt-core uses exit 1 for both proof refusals and unusable input files.
// Only a diagnostic about a theorem or a kernel judgment can reject the proof.
function coreRejected(stderr: string) {
    const reason = stderr.split('\n').find((line) => line.startsWith('antt-core: '))
    if (!reason || reason.includes('the inputs are not whole') || reason.includes('the inputs hold no item'))
        return false
    return (
        reason.startsWith('antt-core: the inputs have no definition named ') ||
        reason.startsWith('antt-core: these have no proof,') ||
        /: the kernel refuses this \([A-Za-z]+\)$/.test(reason)
    )
}

export const checkerTimeoutMs = 240000
function invoke(dir: string, file: string, args: string[], phase: Phase) {
    const result = spawnSync(resolve(file), args, {
        cwd: join(dir, 'tvm-model/consumer'),
        encoding: 'utf8',
        timeout: checkerTimeoutMs,
        // --show repeats each root's dependency closure. The quantified
        // P01–P09 roots print about 35 MiB before the concrete claims.
        maxBuffer: phase === 'core' ? 96 << 20 : 4 << 20,
        env: { ...process.env, ANTT_CACHE_DIR: join(dir, 'cache') }
    })
    if (result.error) throw new CheckFailure(phase, 5, result.error.message)
    return result
}

// Each deliberately false statement lives in a separate module. A
// failure elsewhere, an unresolved premise or an interrupted checker
// cannot stand in for the expected kernel judgment at that statement.
export function refusals(dir: string, checker: string, names: string[]) {
    const result = invoke(dir, checker, ['check', '--no-cache', 'src'], 'consumer')
    const lines = (result.stdout + result.stderr).split('\n')
    requireEvidence(result.status === 1, 'False statements were not rejected')
    for (const name of names) {
        const diagnostic = lines.find(
            (line) => line.startsWith('src/' + name + '.antt:') && line.includes('TypeMismatch:')
        )
        requireEvidence(
            diagnostic,
            'Missing TypeMismatch in ' +
                name +
                ': ' +
                lines
                    .filter((l) => l.includes(name + '.antt'))
                    .join(' ')
                    .slice(0, 400)
        )
    }
}

export function missingMount(dir: string, checker: string) {
    const result = invoke(dir, checker, ['check', '--no-cache', 'src'], 'consumer')
    const log = result.stdout + result.stderr
    requireEvidence(
        result.status === 2 &&
            /cannot mount .*\/antt\/lib\/native at "native": cannot read its antt-project\.json: No such file or directory/.test(
                log
            ),
        'Expected a missing native mount: ' + log.slice(0, 500)
    )
}

function call(dir: string, file: string, args: string[], phase: Phase) {
    const result = invoke(dir, file, args, phase)
    if (result.status === 0) return result.stdout + result.stderr
    // Keep stderr before the potentially long list of successfully checked roots.
    const detail = result.stderr + result.stdout
    const rejected =
        phase === 'consumer'
            ? /[1-9]\d* rejected|TypeMismatch|AxiomNotAccepted|[1-9]\d* not,/.test(detail)
            : coreRejected(result.stderr)
    if (result.status === 1 && rejected) {
        // Several hundred successful module summaries can precede the
        // first useful location in a batch. Keep that diagnostic in view.
        if (phase === 'core' || detail.length <= 2000) throw new CheckFailure(phase, 3, detail.slice(0, 2000))
        // Keep project diagnostics such as AxiomNotAccepted as well as
        // source diagnostics and holes in a dependency.
        const admitted = /^src\/[^:]+\.antt: \d+ declaration\(s\) admitted, 0 rejected, 0 with holes$/
        const warning = /^src\/[^:]+\.antt:\d+:\d+: warning:/
        const summary = /^antt-project\.json: (?:library |\d+ librar(?:y|ies) checked together\b)/
        const relevant = detail
            .split('\n')
            .filter((line) => !admitted.test(line) && !warning.test(line) && !summary.test(line))
            .join('\n')
        throw new CheckFailure(phase, 3, (relevant.trim() ? relevant : detail).slice(0, 2000))
    }
    throw new CheckFailure(phase, 5, 'Could not check ' + phase + ': ' + detail.slice(0, 300))
}

export function checkConsumer(dir: string, checker: string, consumerModules: string[]) {
    const report = call(dir, checker, ['check', '--no-cache', 'src'], 'consumer')
    const lines = report.split('\n')
    for (const name of consumerModules) {
        const row = lines.find((line) => line.startsWith('src/' + name + '.antt: '))
        if (!row || !/: [1-9]\d* declaration\(s\) admitted, 0 rejected, 0 with holes\b/.test(row))
            throw new CheckFailure('consumer', 5, 'Missing admission for ' + name)
    }
}

export function checkRoots(output: string, roots: string[]) {
    const lines = output.split('\n')
    for (const kernel of ['new', 'proved']) {
        const i = lines.indexOf('kernel: ' + kernel)
        const summary = lines[i + 1]
        if (
            i < 0 ||
            !summary?.includes(
                'not checked: 0 files with statements alone, 0 second files with the same items;'
            )
        )
            throw new CheckFailure('core', 5, 'Incomplete object check by kernel ' + kernel)
    }
    if (!lines.includes('passed')) throw new CheckFailure('core', 5, 'Missing kernel verdict')
    const types = new Map<string, string>()
    for (const name of roots) {
        const header = '"' + name + (name === 'TvmConsumer.P06.independent' ? '" {ℓ} : ' : '" : ')
        const pos = lines.findIndex((line) => line.startsWith(header))
        if (pos < 0 || !lines[pos + 1]?.endsWith('axioms: none'))
            throw new CheckFailure('core', 3, 'Missing or conditional root ' + name)
        types.set(name, lines[pos].slice(header.length))
    }
    return types
}

export function checkProject(
    dir: string,
    audit: Audit,
    checker: string,
    core: string,
    consumerModules: string[],
    roots: string[],
    inspect?: (types: Map<string, string>, output: string) => void
) {
    const checkerSha256 = digest(checker),
        coreCheckerSha256 = digest(core)
    function audited<T>(phase: Phase, run: () => T): T {
        try {
            return run()
        } finally {
            // A rejection on substituted terms says nothing about the request.
            audit(phase)
        }
    }
    audited('consumer', () => checkConsumer(dir, checker, consumerModules))
    audited('consumer', () => call(dir, checker, ['check', 'src'], 'consumer'))
    // A successful check can still leave a partial cache if an object write failed.
    // Without its module, --show cannot distinguish a lost file from a missing theorem.
    for (const name of consumerModules) {
        const object = 'TvmConsumer.' + name + '.oantt'
        if (!lstatSync(join(dir, 'cache', object), { throwIfNoEntry: false })?.isFile())
            throw new CheckFailure('consumer', 5, 'Missing consumer object ' + object)
    }
    const output = audited('core', () =>
        call(
            dir,
            core,
            [
                '--kernel',
                'both',
                '--allow-native-ext',
                'nat',
                ...roots.flatMap((name) => ['--show', name]),
                join(dir, 'cache')
            ],
            'core'
        )
    )
    const types = checkRoots(output, roots)
    inspect?.(types, output)
    requireEvidence(
        digest(checker) === checkerSha256 && digest(core) === coreCheckerSha256,
        'Checker changed during verification'
    )
    return { checkerSha256, coreCheckerSha256 }
}

export function consumer<T extends Witness>({
    obligation,
    scope,
    adapter,
    schema,
    modules,
    build,
    inspect
}: Spec<T>) {
    const validate = new Ajv2020().compile(read<object>(join(root, schema)))
    function prepare(raw: Buffer) {
        const { generated, witness } = build(raw)
        const { files, hashes } = sources([...adapter, schema])
        const record = {
            schema: 'tvm.' + obligation.toLowerCase() + '-witness.v1',
            obligation,
            ...witness,
            ...hashes
        }
        requireEvidence(validate(record), 'Invalid ' + obligation + ' witness')
        return { files, generated, record }
    }

    function replay(raw: Buffer, saved: Buffer, pin: string) {
        requireEvidence(hash(saved) === pin, 'Wrong ' + obligation + ' witness digest')
        const record = parse(saved)
        requireEvidence(validate(record), 'Malformed ' + obligation + ' witness')
        const expected = prepare(raw).record
        for (const [field, value] of Object.entries(expected))
            requireEvidence(
                canonical(value) === canonical((record as Record<string, unknown>)[field]),
                obligation + ' witness differs at ' + field
            )
        return {
            status: 0,
            obligation,
            replayed: true,
            witnessSha256: pin,
            proof: 'not-run',
            coreRecheck: 'not-run'
        }
    }

    function withConsumer<R>(
        raw: Buffer,
        work: (dir: string, witness: ReturnType<typeof prepare>['record'], audit: Audit) => R
    ): R {
        const { files, generated, record } = prepare(raw)
        return stage(files, generated, (dir, audit) => work(dir, record, audit))
    }

    function check(raw: Buffer, checker: string, core: string, output: string) {
        const { record, digests } = withConsumer(raw, (dir, record, audit) => ({
            record,
            digests: checkProject(dir, audit, checker, core, modules, record.roots, (types, output) =>
                inspect?.(types, record, output)
            )
        }))
        const saved = Buffer.from(JSON.stringify(record, null, 2) + '\n')
        const witnessSha256 = hash(saved)
        replay(raw, saved, witnessSha256)
        writeFileSync(output, saved, { flag: 'wx' })
        return {
            status: 0,
            obligation,
            proof: 'checked',
            coreRecheck: 'checked',
            ...digests,
            roots: record.roots,
            witness: output,
            witnessSha256
        }
    }
    return { obligation, scope, withConsumer, replay, check }
}
