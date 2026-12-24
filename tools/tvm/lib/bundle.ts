import { Ajv2020 } from 'ajv/dist/2020.js'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
    lstatSync,
    mkdtempSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { digest, hash, identity, model, parse, read, requireEvidence, root } from './data.ts'
import { request, profile, type Request } from './profile.ts'
import { compare, type Capture } from './references.ts'
import { checkEvidence, lock, type referenceTools } from './sources.ts'

type Build = {
    revision: string
    node: string
    platform: string
    lean: string
    lake: string
    fift: string
    adapter: string
    driver: string
}
type Index = { schema: string; files: { path: string; bytes: number; sha256: string }[] }
const ajv = new Ajv2020()
const schema = (name: string) => read<object>(join(model, 'schemas', name + '.schema.json'))
const validIndex = ajv.compile<Index>(schema('reference-index'))
const validBuild = ajv.compile<Build>(schema('reference-build'))
const validCapture = ajv.compile<Capture>(schema('capture'))
ajv.addSchema(schema('observation'), 'observation.schema.json')
const validReport = ajv.compile(schema('reference-report'))
const names = ['build.json', 'capture.json', 'lock.json', 'profile.json', 'report.json', 'request.json']

function driver() {
    const paths = [
        'tools/tvm/cli.ts',
        'tools/tvm/package-lock.json',
        'tools/tolk/src/json.ts',
        'tvm-model/reference/fift/read.ts',
        ...readdirSync(join(root, 'tools/tvm/lib'))
            .filter((p) => p.endsWith('.ts'))
            .map((p) => 'tools/tvm/lib/' + p)
    ]
    return identity(paths.sort().map((p) => [p, digest(join(root, p))]))
}
export function build(tools: Pick<ReturnType<typeof referenceTools>, 'adapter' | 'paths'>): Build {
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
    return {
        revision,
        node: process.version,
        platform: lock.platform,
        ...tools.paths,
        adapter: digest(tools.adapter),
        driver: driver()
    }
}

function report(input: Request, capture: Capture, info: Build) {
    const common = {
        schema: 'tvm.reference-report.v1',
        profile: input.profile,
        profileSha256: identity(profile),
        sourceLockSha256: identity(lock),
        requestSha256: identity(input),
        buildSha256: identity(info),
        scope: 'reference comparison only',
        proof: 'not-run',
        coreRecheck: 'not-run',
        traceVerification: 'not-run',
        proofRoots: [],
        acceptance: 'pending'
    }
    try {
        requireEvidence(validCapture(capture), 'Invalid reference capture')
        const comparison = compare(input, capture)
        return { ...common, ...comparison, status: comparison.comparison === 'matched' ? 0 : 4 }
    } catch (error) {
        return { ...common, status: 5, comparison: 'incomplete', reason: String(error) }
    }
}

export function saveBundle(parent: string, input: Request, capture: Capture, info: Build) {
    requireEvidence(validBuild(info), 'Invalid build identity')
    const result = report(input, capture, info)
    requireEvidence(validReport(result), 'Invalid reference report')
    const files = [info, capture, lock, profile, result, input]
    mkdirSync(parent, { recursive: true })
    const temp = mkdtempSync(join(parent, '.pending-'))
    const bundle = join(parent, randomUUID())
    const index = {
        schema: 'tvm.reference-index.v1',
        files: names.map((path, i) => {
            const bytes = Buffer.from(JSON.stringify(files[i], null, 2) + '\n')
            writeFileSync(join(temp, path), bytes)
            return { path, bytes: bytes.length, sha256: hash(bytes) }
        })
    }
    writeFileSync(join(temp, 'index.json'), JSON.stringify(index, null, 2) + '\n')
    const indexSha256 = digest(join(temp, 'index.json'))
    renameSync(temp, bundle)
    return { ...result, bundle, indexSha256 }
}

export function replay(bundle: string, pin: string, fiftPin?: string) {
    checkEvidence()
    requireEvidence(lstatSync(bundle).isDirectory(), 'Expected a bundle directory')
    const file = (path: string) => {
        const name = join(bundle, path)
        requireEvidence(lstatSync(name).isFile(), 'Invalid bundle file ' + path)
        return readFileSync(name)
    }
    const raw = file('index.json')
    requireEvidence(hash(raw) === pin, 'Bundle index digest')
    const index = parse(raw)
    requireEvidence(validIndex(index), 'Bundle index schema')
    requireEvidence(
        identity(readdirSync(bundle).sort()) === identity([...names, 'index.json'].sort()),
        'Bundle membership'
    )
    const records = index.files.map((entry, i) => {
        requireEvidence(entry.path === names[i], 'Unexpected bundle path or order')
        const bytes = file(entry.path)
        requireEvidence(bytes.length === entry.bytes && hash(bytes) === entry.sha256, entry.path)
        return bytes
    })
    const [buildBytes, captureBytes, lockBytes, profileBytes, reportBytes, requestBytes] = records
    const info = parse(buildBytes),
        capture = parse(captureBytes)
    requireEvidence(validBuild(info) && validCapture(capture), 'Invalid build or capture')
    requireEvidence(info.fift === (fiftPin ?? lock.fift.referenceBuildSha256), 'Unexpected Fift binary')
    requireEvidence(
        info.lean === lock.lean.leanSha256 &&
            info.lake === lock.lean.lakeSha256 &&
            info.adapter === digest(join(model, 'reference/lean/Runner.lean')) &&
            info.driver === driver(),
        'Changed runner or driver'
    )
    requireEvidence(
        identity(parse(lockBytes)) === identity(lock) && identity(parse(profileBytes)) === identity(profile),
        'Changed source lock or profile'
    )
    const { input } = request(requestBytes)
    const result = report(input, capture, info)
    const saved = parse(reportBytes)
    requireEvidence(
        validReport(saved) && identity(result) === identity(saved),
        'Report does not follow from the captures'
    )
    return { ...result, bundle, indexSha256: pin, replayed: true }
}
