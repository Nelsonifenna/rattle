import { Ajv2020 } from 'ajv/dist/2020.js'
import { spawnSync } from 'node:child_process'
import {
    appendFileSync,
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
import { request } from './profile.ts'

const schema = 'tvm-model/schemas/p01-witness.schema.json'
const validate = new Ajv2020().compile(read<object>(join(root, schema)))
const consumerModules = ['P01', 'Literal']
const roots = [
    'TvmConsumer.P01.encoding',
    'TvmConsumer.P01.accepted',
    'TvmConsumer.P01.exact-length',
    'TvmConsumer.P01.round-trip',
    'TvmConsumer.P01.binding',
    'TvmConsumer.P01.instantiate',
    'TvmConsumer.Literal.checked'
]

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
    const files: Files = new Map([[project, readFileSync(join(root, project))]])
    requireEvidence(
        canonical(parse(files.get(project)!)) === canonical(projects[dir]),
        'Unexpected AnTT project configuration in ' + project
    )
    for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
        if (entry.isDirectory()) continue
        const path = join(entry.parentPath, entry.name)
        if (entry.isSymbolicLink())
            requireEvidence(
                dir.startsWith('antt/lib') && realpathSync(path).startsWith(join(root, 'antt/third_party/')),
                'Unexpected source link'
            )
        else requireEvidence(entry.isFile(), 'Unexpected AnTT source')
        if (entry.name.endsWith('.antt')) files.set(relative(root, path), readFileSync(path))
    }
    return files
}

function tree(files: Files) {
    return hash(
        [...files.keys()]
            .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
            .map((path) => {
                requireEvidence(!/[\t\r\n]/.test(path), 'Invalid source path')
                const bytes = files.get(path)!
                return path + '\t' + bytes.length + '\t' + hash(bytes) + '\n'
            })
            .join('')
    )
}

function sources() {
    const producer = library('tvm-model/antt')
    const consumer = library('tvm-model/consumer')
    const libraries = new Map([...library('antt/lib'), ...library('antt/lib/native')])
    const adapter: Files = new Map(
        [
            'tools/tvm/p01.ts',
            'tools/tvm/lib/p01.ts',
            'tools/tvm/lib/profile.ts',
            'tools/tvm/lib/data.ts',
            'tools/tvm/package-lock.json',
            'tools/tolk/src/json.ts',
            'tvm-model/sources.lock.json',
            'tvm-model/profiles/cp0-arith-v1.json',
            'tvm-model/schemas/request.schema.json',
            schema
        ].map((p) => [p, readFileSync(join(root, p))])
    )
    const lock = parse(adapter.get('tvm-model/sources.lock.json')!) as { evidence: Record<string, string> }
    for (const [path, content] of adapter)
        if (path.startsWith('tvm-model/schemas/') || path.startsWith('tvm-model/profiles/'))
            requireEvidence(
                lock.evidence[path.slice('tvm-model/'.length)] === hash(content),
                'Changed P01 input ' + path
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

// Neither the case ID nor any text from a witness becomes AnTT syntax.
export function literal(input: Buffer, code: Buffer, n: number) {
    const list = (bytes: Buffer) => [...bytes, '[]'].join(' ∷ ')
    requireEvidence(Number.isInteger(n) && n >= 0 && n <= 127, 'Invalid literal length')
    return `from Prim.Native.Nat use ℕ
from std.List use List, [], ◌∷◌
from std.Bool use true
from std.Path use refl, ◌≡◌
from native.List use length
from tvm.Program use valid, payload, octets, same, length as count
from TvmConsumer.P01 use Claim, instantiate

abbrev pub input : List ℕ
input = ${list(input)}

abbrev pub code : List ℕ
code = ${list(code)}

admitted-input : valid input ≡ true
unfolding payload count octets same
admitted-input = refl

exact-code : payload input ≡ code
unfolding payload
exact-code = refl

exact-size : length code ≡ ${n}
exact-size = refl

pub checked : Claim input code ${n}
checked = instantiate input code ${n} admitted-input exact-code exact-size
`
}

function prepare(raw: Buffer) {
    const { input } = request(raw)
    const bytes = Buffer.from(input.codeBocHex, 'hex')
    const body = bytes.subarray(13)
    const instance = literal(bytes, body, body.length)
    checkLiterals(instance, input.codeBocHex)
    const { files, hashes } = sources()
    const witness = {
        schema: 'tvm.p01-witness.v1',
        obligation: 'P01',
        profile: input.profile,
        requestSha256: hash(raw),
        codeBocHex: input.codeBocHex,
        rootIndex: bytes[10],
        payloadHex: body.toString('hex'),
        byteLength: body.length,
        roots,
        literalSha256: hash(instance),
        ...hashes
    }
    requireEvidence(validate(witness), 'Invalid P01 witness')
    return { files, instance, witness }
}

// Read the actual decimal literals back in hex. A consistently wrong encoder
// could otherwise change both lists and still prove a true equation.
export function checkLiterals(source: string, boc: string) {
    function hex(name: string) {
        const lines = source.split('\n').filter((line) => line.startsWith(name + ' = '))
        requireEvidence(lines.length === 1, 'Expected one ' + name + ' literal')
        const pieces = lines[0].slice(name.length + 3).split(' ∷ ')
        requireEvidence(pieces.pop() === '[]', 'Unterminated ' + name + ' literal')
        return pieces
            .map((s) => {
                const n = Number(s)
                requireEvidence(Number.isInteger(n) && n >= 0 && n < 256 && String(n) === s, 'Invalid octet')
                return n.toString(16).padStart(2, '0')
            })
            .join('')
    }
    const body = hex('code')
    requireEvidence(hex('input') === boc && body === boc.slice(26), 'Literal bytes differ from the request')
    requireEvidence(
        source.split('\n').includes('pub checked : Claim input code ' + body.length / 2),
        'Wrong literal byte count'
    )
}

export function replayP01(raw: Buffer, saved: Buffer, pin: string) {
    requireEvidence(hash(saved) === pin, 'Wrong P01 witness digest')
    const record = parse(saved)
    requireEvidence(validate(record), 'Malformed P01 witness')
    const { witness } = prepare(raw)
    for (const [field, value] of Object.entries(witness))
        requireEvidence(
            canonical(value) === canonical((record as Record<string, unknown>)[field]),
            'P01 witness differs at ' + field
        )
    return {
        status: 0,
        obligation: 'P01',
        replayed: true,
        witnessSha256: pin,
        proof: 'not-run',
        coreRecheck: 'not-run'
    }
}

export function withConsumer<T>(
    raw: Buffer,
    work: (dir: string, witness: ReturnType<typeof prepare>['witness']) => T
): T {
    const { files, instance, witness } = prepare(raw)
    const dir = mkdtempSync(join(tmpdir(), 'tvm-p01-'))
    try {
        for (const [path, bytes] of files) {
            const dest = join(dir, path)
            mkdirSync(dirname(dest), { recursive: true })
            writeFileSync(dest, bytes, { flag: 'wx' })
        }
        const src = join(dir, 'tvm-model/consumer/src')
        appendFileSync(join(src, 'Lib.antt'), '\npub mod Literal\n')
        writeFileSync(join(src, 'Literal.antt'), instance, { flag: 'wx' })
        checkLiterals(readFileSync(join(src, 'Literal.antt'), 'utf8'), witness.codeBocHex)
        return work(dir, witness)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

export class CheckFailure extends Error {
    phase: 'consumer' | 'core'
    status: 3 | 5
    constructor(phase: 'consumer' | 'core', status: 3 | 5, message: string) {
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

function call(dir: string, file: string, args: string[], phase: 'consumer' | 'core') {
    const result = spawnSync(resolve(file), args, {
        cwd: join(dir, 'tvm-model/consumer'),
        encoding: 'utf8',
        timeout: 240000,
        maxBuffer: 4 << 20,
        env: { ...process.env, ANTT_CACHE_DIR: join(dir, 'cache') }
    })
    if (result.error) throw new CheckFailure(phase, 5, result.error.message)
    if (result.status === 0) return result.stdout + result.stderr
    // Keep stderr before the potentially long list of successfully checked roots.
    const detail = result.stderr + result.stdout
    const rejected =
        phase === 'consumer'
            ? /[1-9]\d* rejected|TypeMismatch|AxiomNotAccepted|[1-9]\d* not,/.test(detail)
            : coreRejected(result.stderr)
    if (result.status === 1 && rejected) throw new CheckFailure(phase, 3, detail.slice(0, 2000))
    throw new CheckFailure(phase, 5, 'Could not check P01 ' + phase + ': ' + detail.slice(0, 300))
}

export function checkConsumer(dir: string, checker: string) {
    const report = call(dir, checker, ['check', '--no-cache', 'src'], 'consumer')
    for (const name of consumerModules) {
        const row = report.split('\n').find((line) => line.startsWith('src/' + name + '.antt: '))
        if (!row || !/: [1-9]\d* declaration\(s\) admitted, 0 rejected, 0 with holes\b/.test(row))
            throw new CheckFailure('consumer', 5, 'Missing admission for ' + name)
    }
}

export function checkRoots(output: string) {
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
    for (const name of roots) {
        const pos = lines.findIndex((line) => line.startsWith('"' + name + '" : '))
        if (pos < 0 || !lines[pos + 1]?.endsWith('axioms: none'))
            throw new CheckFailure('core', 3, 'Missing or conditional root ' + name)
    }
}

export function checkP01(raw: Buffer, checker: string, core: string, output: string) {
    const { witness, checkerSha256, coreCheckerSha256 } = withConsumer(raw, (dir, record) => {
        const checkerSha256 = digest(checker),
            coreCheckerSha256 = digest(core)
        checkConsumer(dir, checker)
        call(dir, checker, ['check', 'src'], 'consumer')
        // A successful check can still leave a partial cache if an object write failed.
        // Without its module, --show cannot distinguish a lost file from a missing theorem.
        for (const name of consumerModules) {
            const object = 'TvmConsumer.' + name + '.oantt'
            if (!lstatSync(join(dir, 'cache', object), { throwIfNoEntry: false })?.isFile())
                throw new CheckFailure('consumer', 5, 'Missing consumer object ' + object)
        }
        checkRoots(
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
        return { witness: record, checkerSha256, coreCheckerSha256 }
    })
    requireEvidence(
        digest(checker) === checkerSha256 && digest(core) === coreCheckerSha256,
        'Checker changed during P01'
    )
    const saved = Buffer.from(JSON.stringify(witness, null, 2) + '\n')
    const witnessSha256 = hash(saved)
    replayP01(raw, saved, witnessSha256)
    writeFileSync(output, saved, { flag: 'wx' })
    return {
        status: 0,
        obligation: 'P01',
        proof: 'checked',
        coreRecheck: 'checked',
        checkerSha256,
        coreCheckerSha256,
        roots,
        witness: output,
        witnessSha256
    }
}
