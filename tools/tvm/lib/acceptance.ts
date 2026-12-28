import { Ajv2020 } from 'ajv/dist/2020.js'
import { spawnSync } from 'node:child_process'
import {
    closeSync,
    constants,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    openSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmdirSync,
    rmSync,
    unlinkSync,
    writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { closure, reviewedRevision } from './closure.ts'
import { checkerTimeoutMs, CheckFailure } from './consumer.ts'
import { canonical, Failure, hash, identity, model, parse, read, requireEvidence, root } from './data.ts'
import { assumptions, type Checkers } from './proof.ts'
import { Divergence } from './mixed.ts'
import {
    type Artifacts,
    claims,
    inspectRuns,
    limitations,
    qualify,
    readArtifacts,
    requiredIds,
    suite
} from './qualification.ts'
import { referenceTimeoutMs } from './sources.ts'

const profile = 'cp0-arith-v1'
const names = ['controls.json', 'proof.json', 'receipt.json', 'references.json']
const encode = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n')
export const commands = (fift: string) => [
    'node tools/tvm/cli.ts accept --profile cp0-arith-v1 --sources "$TVM_SOURCES" --fift-sha256 ' +
        fift +
        ' --json',
    'lake env lean --run tvm-model/reference/lean/Runner.lean BOC GAS FUEL [STACK...]',
    'fift -ILIB -s oracle/fif/ton_oracle_runvm.fif HEX GAS LIMIT [STACK...]',
    'antt check --no-cache src',
    'antt check src',
    'antt-core --kernel both --allow-native-ext nat [--show ROOT]... CACHE',
    'node tools/tvm/cli.ts verify-receipt --receipt FILE --receipt-sha256 EXTERNAL_PIN --json'
]
type Measurement = { wallMs: number; peakKiB: number }
type Options = { tools: Checkers; sources: string; fift?: string }
type Closure = ReturnType<typeof closure>

function documents(artifacts: Artifacts) {
    return {
        proof: encode(artifacts.proof),
        references: encode(artifacts.references),
        controls: encode(artifacts.controls)
    }
}

function manifest(revision: string, inputs: Closure, artifacts: Artifacts, measurement: Measurement) {
    const { proof, references, controls } = documents(artifacts)
    const fiftSha256 = artifacts.references.binaries.fift
    return {
        schema: 'tvm.acceptance.v1',
        revision,
        profile,
        fiftSha256,
        ...inputs.fields,
        ...inputs.indices(proof, references, controls),
        requiredIds,
        claims,
        counts: {
            catalogue: 919,
            qualified: requiredIds.length,
            encodings: 282,
            vectors: 24,
            mixed: 256,
            controls: artifacts.controls.controls.length
        },
        assumptions,
        limitations,
        metrics: {
            commands: commands(fiftSha256),
            wallMs: measurement.wallMs,
            peakKiB: measurement.peakKiB,
            fuel: 512,
            maxSteps: 129,
            checkerTimeoutMs,
            referenceTimeoutMs
        },
        status: 'accepted'
    }
}
const valid = new Ajv2020().compile<ReturnType<typeof manifest>>(
    read<object>(join(model, 'schemas/acceptance.schema.json'))
)

// GNU time reports the maximum resident size of the worker and its
// descendants, including the two kernels and the reference processes.
function measure({ tools, sources, fift }: Options) {
    const scratch = mkdtempSync(join(tmpdir(), 'tvm-measure-'))
    try {
        const stats = join(scratch, 'peak')
        const start = performance.now()
        const result = spawnSync(
            '/usr/bin/time',
            [
                '-f',
                '%M',
                '-o',
                stats,
                '--',
                process.execPath,
                join(root, 'tools/tvm/lib/qualification.ts'),
                resolve(tools.checker),
                resolve(tools.core),
                resolve(sources),
                fift ?? ''
            ],
            { cwd: root, maxBuffer: 32 << 20 }
        )
        const wallMs = Math.ceil(performance.now() - start)
        if (result.error) throw result.error
        if (!result.stdout.length)
            throw new Failure(
                5,
                'WORKER_FAILED',
                result.stderr.toString().slice(0, 800) || 'No qualification report'
            )
        const data = parse(result.stdout)
        requireEvidence(data && typeof data === 'object', 'Invalid qualification output')
        if (result.status !== 0) {
            requireEvidence(
                'status' in data && data.status === result.status && 'message' in data,
                'Unexpected qualification failure'
            )
            if (result.status === 3) throw new CheckFailure('consumer', 3, String(data.message))
            if (result.status === 4) {
                if ('input' in data && 'prefix' in data && 'firstDifference' in data)
                    throw new Divergence(
                        data.input as Divergence['input'],
                        data.prefix as Divergence['prefix'],
                        data.firstDifference
                    )
                throw new Failure(4, 'QUALIFICATION_MISMATCH', String(data.message))
            }
            throw new Failure(5, 'INCOMPLETE_EVIDENCE', String(data.message))
        }
        const peakKiB = Number(readFileSync(stats, 'utf8').trim())
        requireEvidence(Number.isSafeInteger(peakKiB) && peakKiB > 0, 'Missing peak memory')
        requireEvidence(
            'proof' in data && 'controls' in data && 'references' in data,
            'Missing qualification stage'
        )
        const { cases, resultsSha256 } = suite()
        const artifacts = readArtifacts(data.proof, data.references, data.controls, cases, fift)
        requireEvidence(
            identity(artifacts.proof.cases) ===
                identity(inspectRuns(cases, artifacts.references, resultsSha256, fift)),
            'Reference replay failed in the publishing process'
        )
        return { artifacts, measurement: { wallMs, peakKiB } }
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
}

function checkDirectory(dir: string) {
    mkdirSync(dir, { mode: 0o700, recursive: true })
    requireEvidence(lstatSync(dir).isDirectory(), 'Expected a regular directory ' + dir)
}

// The output slot is owned by this profile. Invalidate its receipt
// before attempting any work. Never follow links or remove other files.
export function clearSlot(parent: string, kind: 'published' | 'staging' = 'published') {
    const target = join(parent, kind === 'published' ? profile : '.' + profile + '.working')
    const stat = lstatSync(target, { throwIfNoEntry: false })
    if (stat) {
        requireEvidence(stat.isDirectory(), 'Unexpected receipt destination')
        if (kind === 'published') {
            const receipt = join(target, 'receipt.json')
            if (lstatSync(receipt, { throwIfNoEntry: false })?.isFile()) unlinkSync(receipt)
        }
        const present = readdirSync(target)
        for (const file of present)
            requireEvidence(
                names.includes(file) && lstatSync(join(target, file)).isFile(),
                'Unexpected file in receipt directory'
            )
        for (const name of present) unlinkSync(join(target, name))
        rmdirSync(target)
    }
    return target
}

// Linux flock belongs to the open file description shared with the helper.
// The issuer keeps it until close, including across publication by rename.
// On SIGKILL the kernel closes the descriptor and the next issuer can clean up.
export function withQualificationSlot<T>(
    parent: string,
    preflight: boolean,
    work: (slot: string, target: string | undefined) => T
) {
    const fd = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    try {
        const lock = spawnSync('/usr/bin/flock', ['--nonblock', '--conflict-exit-code', '75', '3'], {
            stdio: ['ignore', 'ignore', 'pipe', fd]
        })
        if (lock.status === 75) throw new Failure(5, 'QUALIFICATION_BUSY', 'Another qualification is running')
        requireEvidence(lock.status === 0, 'Cannot lock the acceptance directory')
        const target = preflight ? undefined : clearSlot(parent)
        const slot = clearSlot(parent, 'staging')
        mkdirSync(slot, { mode: 0o700 })
        try {
            return work(slot, target)
        } finally {
            clearSlot(parent, 'staging')
        }
    } finally {
        closeSync(fd)
    }
}

export function accept(tools: Checkers, sources?: string, fift?: string, preflight = false) {
    const home = join(root, '.rattle-tvm')
    const parent = join(home, 'acceptance')
    checkDirectory(home)
    checkDirectory(parent)
    return withQualificationSlot(parent, preflight, (slot, target) => {
        const revision = reviewedRevision(undefined, preflight)
        if (!sources) throw new Failure(5, 'MISSING_SOURCES', 'Set TVM_SOURCES or use --sources DIR')
        const inputs = closure(tools)
        const { artifacts, measurement } = measure({ tools, sources, fift })
        requireEvidence(
            reviewedRevision(undefined, preflight) === revision &&
                identity(closure(tools).fields) === identity(inputs.fields),
            'Qualification inputs changed'
        )
        const record = manifest(revision, inputs, artifacts, measurement)
        requireEvidence(valid(record), 'Invalid receipt contract')
        const result = {
            status: 0,
            profile,
            revision,
            counts: record.counts,
            metrics: record.metrics,
            fiftSha256: artifacts.references.binaries.fift,
            proof: 'checked',
            coreRecheck: 'checked',
            comparison: 'matched'
        }
        if (!target) return { ...result, acceptance: 'pending', preflight: true }
        const bytes = encode(record)
        for (const [key, data] of Object.entries(documents(artifacts)))
            writeFileSync(join(slot, key + '.json'), data, { flag: 'wx' })
        writeFileSync(join(slot, 'receipt.json'), bytes, { flag: 'wx' })
        renameSync(slot, target)
        return {
            ...result,
            acceptance: 'accepted',
            receipt: join(target, 'receipt.json'),
            receiptSha256: hash(bytes)
        }
    })
}

export function openReceipt(receipt: string, pin: string, inputs: Closure, fift?: string) {
    const dir = dirname(receipt)
    requireEvidence(
        basename(receipt) === 'receipt.json' &&
            lstatSync(dir).isDirectory() &&
            canonical(readdirSync(dir).sort()) === canonical(names),
        'Receipt directory membership'
    )
    const file = (name: string) => {
        const path = join(dir, name)
        requireEvidence(lstatSync(path).isFile(), 'Invalid receipt member ' + name)
        return readFileSync(path)
    }
    const raw = file('receipt.json')
    requireEvidence(hash(raw) === pin, 'Wrong external receipt digest')
    const record = parse(raw)
    requireEvidence(valid(record), 'Malformed acceptance receipt')
    requireEvidence(!fift || fift === record.fiftSha256, 'Different requested Fift binary')
    const proof = file('proof.json'),
        references = file('references.json'),
        controls = file('controls.json')
    const indices = inputs.indices(proof, references, controls)
    for (const [key, value] of Object.entries({ ...inputs.fields, ...indices }))
        requireEvidence(record[key as keyof typeof record] === value, 'Stale receipt field ' + key)
    const { cases, resultsSha256 } = suite()
    const saved = readArtifacts(parse(proof), parse(references), parse(controls), cases, record.fiftSha256)
    const expected = manifest(record.revision, inputs, saved, record.metrics)
    requireEvidence(raw.equals(encode(expected)), 'Changed claims, counts, dependencies or limits')
    requireEvidence(
        saved.proof.resultsSha256 === resultsSha256 &&
            identity(saved.proof.cases) ===
                identity(inspectRuns(cases, saved.references, resultsSha256, record.fiftSha256)),
        'Inconsistent saved runs'
    )
    return { record, saved }
}

export function verifyReceipt(receipt: string, pin: string, tools: Checkers, fift?: string) {
    const inputs = closure(tools)
    const { record, saved } = openReceipt(receipt, pin, inputs, fift)
    const head = reviewedRevision(record.revision)
    const fresh = qualify({ tools, saved: saved.references, fift: record.fiftSha256 })
    requireEvidence(canonical(fresh) === canonical(saved), 'Proof or negative controls failed to reproduce')
    requireEvidence(
        head === reviewedRevision(record.revision),
        'Checkout changed during receipt verification'
    )
    openReceipt(receipt, pin, closure(tools), fift)
    return {
        status: 0,
        acceptance: 'accepted',
        verified: true,
        profile,
        revision: record.revision,
        receiptSha256: pin,
        counts: record.counts,
        proof: 'checked',
        coreRecheck: 'checked',
        comparison: 'matched'
    }
}
