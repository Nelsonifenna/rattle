import { Ajv2020 } from 'ajv/dist/2020.js'
import { randomUUID } from 'node:crypto'
import {
    lstatSync,
    mkdtempSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { digest, hash, identity, model, parse, read, requireEvidence } from './data.ts'
import { checkEvidence } from './sources.ts'

const ajv = new Ajv2020()
const schema = (name: string) => read<object>(join(model, 'schemas', name + '.schema.json'))
type Index = { schema: string; files: { path: string; bytes: number; sha256: string }[] }
const validIndex = ajv.compile<Index>(schema('reference-index'))
const validRunIndex = ajv.compile<Index>(schema('run-index'))
const names = ['build.json', 'capture.json', 'lock.json', 'profile.json', 'report.json', 'request.json']
const validProofIndex = ajv.compile<Index>(schema('index'))

export function publish(parent: string, schema: string, files: Record<string, unknown>) {
    mkdirSync(parent, { recursive: true })
    const temp = mkdtempSync(join(parent, '.pending-'))
    const bundle = join(parent, randomUUID())
    try {
        const index = {
            schema,
            files: Object.keys(files)
                .sort()
                .map((path) => {
                    const bytes = Buffer.from(JSON.stringify(files[path], null, 2) + '\n')
                    writeFileSync(join(temp, path), bytes)
                    return { path, bytes: bytes.length, sha256: hash(bytes) }
                })
        }
        requireEvidence(
            validIndex(index) || validRunIndex(index) || validProofIndex(index),
            'Bundle index schema'
        )
        writeFileSync(join(temp, 'index.json'), JSON.stringify(index, null, 2) + '\n')
        const indexSha256 = digest(join(temp, 'index.json'))
        renameSync(temp, bundle)
        return { bundle, indexSha256 }
    } catch (error) {
        rmSync(temp, { recursive: true, force: true })
        throw error
    }
}

export function openBundle(bundle: string, pin: string) {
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
    const isRun = validRunIndex(index)
    const isProof = validProofIndex(index)
    requireEvidence(isRun || isProof || validIndex(index), 'Bundle index schema')
    const expected =
        isRun || isProof
            ? [
                  'environment.json',
                  'lock.json',
                  'profile.json',
                  ...(isProof ? ['proof.json'] : []),
                  ...(isProof && index.files.some((e) => e.path === 'references.json')
                      ? ['references.json']
                      : []),
                  'report.json',
                  'request.json',
                  'trace.json',
                  index.files.some((e) => e.path === 'stop.json') ? 'stop.json' : 'observation.json'
              ].sort()
            : names
    requireEvidence(
        identity(readdirSync(bundle).sort()) === identity([...expected, 'index.json'].sort()),
        'Bundle membership'
    )
    requireEvidence(index.files.length === expected.length, 'Bundle index membership')
    const records = index.files.map((entry, i) => {
        requireEvidence(entry.path === expected[i], 'Unexpected bundle path or order')
        const bytes = file(entry.path)
        requireEvidence(bytes.length === entry.bytes && hash(bytes) === entry.sha256, entry.path)
        return bytes
    })
    return { index, expected, records }
}
